import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { resolveSelfSource, installVerifiedArchive } from './self-update.js';
import { compareVersions } from './updates.js';
import { PACKAGE, REPOSITORY, verifiedManifest, stableVersion } from './release-manifest.js';
import { discoverRelease, releaseChannels, stageRelease } from './release-channels.js';

const PERIOD = 30 * 60_000;
const RETRY = 5 * 60_000;

export function createPluginUpdater({ moduleUrl, dir, manager, request, writeJson, log, emit, channels, publicKey, githubApi, autoInstall }) {
  const lifetime = new AbortController();
  const signal = lifetime.signal;
  let source, file, record, result, pending, timer, download, progress, restart, installed;
  let failureAt = 0;
  let installError = null;
  let cancelledVersion = null;
  const options = () => ({ channels:channels ?? releaseChannels(), request, signal, log, publicKey, githubApi });
  const summary = (entry, extra) => {
    const { latest, manifest, source:line, at } = entry;
    const { version, name } = source.base;
    const newer = compareVersions(latest, version) > 0;
    const manual = !manifest || typeof manager()?.installBundle !== 'function';
    const hint = newer && manual ? (!manifest ? '缺少有效的签名清单，已暂停应用内安装，请查看发布说明。' : '当前宿主不支持应用内安装。') : undefined;
    return { name, version, latest, checked:true, at, source:line, updateAvailable:newer,
      reason:newer?'newer-published':'up-to-date', manual, hint,
      releaseUrl:'https://github.com/' + REPOSITORY + '/releases/tag/v' + latest,
      ...(manifest ? {size:manifest.size,notes:manifest.notes,publishedAt:manifest.publishedAt} : {}), ...extra };
  };
  const snapshot = () => ({ result, checking:Boolean(pending), progress, installError, restartRequired:Boolean(restart) });
  const schedule = ms => {
    clearTimeout(timer);
    if (signal.aborted || installed || !source?.base) return;
    timer = setTimeout(async () => {
      try {
        const next = await check(true);
        if (!signal.aborted && autoInstall && next.updateAvailable && !next.manual && !next.stale &&
            !download && !installed && next.latest !== cancelledVersion) {
          try {
            const out = await autoInstall(next.latest,next);
            if (!out.ok) throw new Error(out.hint || out.reason);
          } catch (error) {
            if (signal.aborted || cancelledVersion === next.latest) return;
            installError = '后台安装失败：' + error.message;
            log('warn',installError);
          }
        }
      } catch (err) { report(err); }
    },ms);
    timer.unref?.();
  };
  const report = err => {
    if (signal.aborted) return;
    log('warn',err.message);
    emit({kind:'update-check',target:'plugin',outcome:'service-error',error:err.message});
  };
  async function currentSource() {
    const active = await resolveSelfSource(moduleUrl);
    signal.throwIfAborted();
    if (!source?.base) return false;
    if (active.base && active.spec === source.spec && active.base.version === source.base.version &&
        active.base.name === source.base.name) return true;
    log('warn','安装来源或版本已变化，停止更新：' + (active.reason ?? 'source-changed'));
    installError = null;
    clearTimeout(timer);
    record = null;
    source = null;
    result = { checked:false,updateAvailable:false,reason:active.reason ?? 'source-changed',
      hint:active.hint ?? '插件安装来源或版本已变化，请重启 DSH' };
    return false;
  }
  async function initialize() {
    source = await resolveSelfSource(moduleUrl);
    if (!source.base) {
      const {version,reason,hint,checked,updateAvailable} = source;
      result = {version,reason,hint,checked,updateAvailable};
      return;
    }
    const { name, version, profileDir } = source.base;
    if (name !== PACKAGE || (!source.archive && !source.git && !/^(?:latest|[~^]?\d+\.\d+\.\d+)$/.test(source.spec))) {
      result = {name,version,reason:'unknown-profile',checked:false,updateAvailable:false,hint:'安装来源无法核对，请手动检查发布页'};
      source = null;
      return;
    }
    const id = createHash('sha256').update(JSON.stringify([profileDir,version,source.spec])).digest('hex');
    file = path.join(dir,'plugin-updates',id + '.json');
    try {
      const cached = JSON.parse(await readFile(file,'utf8'));
      if (!stableVersion(cached.latest) || !Number.isSafeInteger(cached.at) || cached.at > Date.now() ||
          typeof cached.source !== 'string' || cached.at <= 0) throw new Error('更新时间或版本无效');
      const manifest = cached.manifest ? verifiedManifest(cached.manifest,publicKey) : null;
      if (manifest ? manifest.version !== cached.latest : compareVersions(cached.latest,version)>0) throw new Error('缓存版本缺少匹配的签名');
      record = {latest:cached.latest,source:cached.source,at:cached.at,manifest,
        available:Array.isArray(cached.available) ? cached.available : [cached.source]};
      result = summary(record,{cached:true});
    } catch (err) {
      if (err.code !== 'ENOENT') report(new Error('插件更新缓存读取失败：' + err.message));
    }
    schedule(record && !autoInstall ? Math.max(0,record.at + PERIOD - Date.now()) : 0);
  }
  let ready;
  function start() {
    if (ready) return ready;
    clearTimeout(timer);
    return ready = initialize().catch(error=>{
      result = {checked:false,updateAvailable:false,reason:'lookup-failed',hint:'更新服务启动失败：'+error.message};
      ready = null;
      if (!signal.aborted) {
        timer = setTimeout(()=>{ void start().catch(report); }, RETRY);
        timer.unref?.();
      }
      throw error;
    });
  }
  async function refresh() {
    try {
      if (!await currentSource()) return result;
      const found = await discoverRelease({...options(),signal:AbortSignal.any([signal,AbortSignal.timeout(38000)])});
      signal.throwIfAborted();
      if (record?.manifest && (compareVersions(found.latest,record.latest) < 0 ||
          (found.latest === record.latest && (found.manifest?.sha256 !== record.manifest.sha256 ||
            found.manifest?.size !== record.manifest.size)))) {
        throw new Error('当前来源的版本较旧或摘要变化，保留已验证的版本');
      }
      const next = {...found, at:Date.now()};
      const status = summary(next);
      if (result?.latest !== status.latest || !status.updateAvailable || status.manual) installError = null;
      if (!next.manifest && status.updateAvailable) {
        result = status;
      } else {
        await writeJson(file,next);
        record = next;
        result = status;
      }
      failureAt = 0;
    } catch (err) {
      signal.throwIfAborted();
      failureAt = Date.now();
      const hint = '本次检查失败：' + err.message;
      result = record?.manifest && compareVersions(record.latest,source.base.version)>0
        ? summary(record,{cached:true,stale:true,blocked:true,hint})
        : {version:source.base.version,checked:true,latest:null,reason:'lookup-failed',hint,updateAvailable:false};
      log('warn',hint);
    }
    emit({kind:'update-check',target:'plugin',version:result.version,latest:result.latest,
      source:result.source,outcome:failureAt?'lookup-failed':result.reason,...(failureAt?{error:result.hint}:{})});
    schedule(failureAt ? RETRY : PERIOD);
    return result;
  }
  async function check(force = false) {
    await start();
    signal.throwIfAborted();
    if (!source?.base || installed || download) return result;
    if (pending) return pending;
    if (!force && result && Date.now() < (failureAt ? failureAt + RETRY : result.at + PERIOD)) return result;
    clearTimeout(timer);
    pending = refresh().finally(()=>{pending=null;});
    return pending;
  }
  async function install(expectedVersion, verified) {
    await start();
    signal.throwIfAborted();
    const prior = result;
    if (download || installed) throw Object.assign(new Error('已有插件安装任务或正在等待重启'),{status:409});
    if (prior?.blocked) return {ok:false,updated:false,reason:'verification-required',hint:prior.hint};
    if (prior && expectedVersion !== prior.latest) {
      return {ok:false,updated:false,reason:'version-changed',hint:'目标版本已变化，请重新检查'};
    }
    const current = verified && verified === prior ? verified : await check(true);
    if (current?.blocked) return {ok:false,updated:false,reason:'verification-required',hint:current.hint};
    if (current?.latest && expectedVersion !== current.latest) {
      return {ok:false,updated:false,reason:'version-changed',hint:'目标版本已变化，请重新检查'};
    }
    if (!current?.updateAvailable || current.manual || !record?.manifest) {
      return {ok:false,updated:false,reason:current?.reason,hint:current?.hint || '请重新检查插件更新'};
    }
    if (expectedVersion !== record.manifest.version) {
      return {ok:false,updated:false,reason:'version-changed',hint:'目标版本已变化，请重新检查'};
    }
    if (!await currentSource()) return {ok:false,updated:false,reason:result.reason,hint:result.hint};
    if (download || installed || pending || result !== current) throw new Error('更新状态已变化，请重新检查');
    clearTimeout(timer);
    installError = null;
    download = new AbortController();
    const taskSignal = AbortSignal.any([signal,download.signal]);
    try {
      const routes = options();
      const available = new Set(record.available ?? [record.source]);
      routes.channels = [...routes.channels].sort((a,b)=>Number(available.has(b.label))-Number(available.has(a.label)));
      const dest = await stageRelease({...routes,manifest:record.manifest,signal:taskSignal,
        directory:path.join(dir,'plugin-updates','packages'),progress:state=>{progress=state;}});
      taskSignal.throwIfAborted();
      if (!await currentSource()) return {ok:false,updated:false,reason:result.reason,hint:result.hint};
      taskSignal.throwIfAborted();
      progress = {...progress,stage:'install'};
      const out = await installVerifiedArchive(manager(),dest,current);
      if (out.updated) {
        restart = out.restartRequired;
        installed = true;
        result = {...current,updateAvailable:false,restartRequired:restart,reason:restart?'restart-required':'installed',hint:out.hint};
      }
      return out;
    } finally {
      progress = null;
      download = null;
      if (!installed) schedule(PERIOD);
    }
  }
  function cancel() {
    if (!download || progress?.stage === 'install') throw Object.assign(new Error('当前没有可以取消的下载'),{status:409});
    cancelledVersion = result.latest;
    download.abort(new Error('已取消插件下载'));
  }
  function stop() {
    clearTimeout(timer);
    lifetime.abort(new Error('插件已卸载'));
  }
  return {start,check,install,snapshot,cancel,stop};
}
