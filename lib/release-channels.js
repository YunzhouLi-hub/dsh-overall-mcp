import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { PACKAGE, REPOSITORY, stableVersion, verifiedManifest } from './release-manifest.js';
import { compareVersions } from './updates.js';

const github = 'https://github.com/' + REPOSITORY + '/releases';
const api = 'https://api.github.com/repos/' + REPOSITORY + '/releases/latest';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const issue = err => String(err.cause?.code || err.message || err).slice(0, 240);

export function releaseChannels(cdn = process.env.DSH_OVERALL_MCP_UPDATE_CDN) {
  const channels = [];
  if (cdn) {
    const url = new URL(cdn);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new Error('更新 CDN 需要不含凭据和参数的 HTTPS 地址');
    const base = url.href.replace(/\/$/, '');
    channels.push({ label:'CDN', url:base + '/latest.json', archive:m => base + '/' + m.filename });
  }
  const registries = [['npm','https://registry.npmjs.org'],['国内 npm 镜像','https://registry.npmmirror.com']];
  if (Intl.DateTimeFormat().resolvedOptions().timeZone === 'Asia/Shanghai') registries.reverse();
  for (const [label, base] of registries) channels.push({
    label, url:base + '/' + PACKAGE + '-updates/latest', registry:true,
    archive:m => base + '/' + PACKAGE + '/-/' + m.filename,
  });
  channels.push({ label:'GitHub Release', github:true, url:github + '/latest/download/latest.json',
    archive:m => github + '/download/v' + m.version + '/' + m.filename });
  return channels;
}

async function readBounded(response, limit, onChunk) {
  if (!response.ok || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel();
    throw new Error(!response.ok ? 'HTTP ' + response.status : '响应超过大小限制');
  }
  const chunks = [];
  let count = 0;
  for await (const chunk of response.body) {
    count += chunk.length;
    if (count > limit) throw new Error('响应超过大小限制');
    chunks.push(chunk);
    onChunk?.(count);
  }
  return Buffer.concat(chunks, count);
}

async function readMetadata(url, signal, request, limit = 65536) {
  const res = await request(url, { signal:AbortSignal.any([signal, AbortSignal.timeout(8000)]),
    headers:{'user-agent':PACKAGE,accept:'application/json','cache-control':'no-cache'} });
  const bytes = await readBounded(res, limit);
  try { return JSON.parse(bytes.toString('utf8')); }
  catch (cause) { throw new Error('版本数据不是有效的 JSON', {cause}); }
}

async function githubRelease(githubApi, route, signal, request, publicKey, failed) {
  const release = await readMetadata(githubApi, signal, request, 512 * 1024);
  const latest = release.tag_name?.replace(/^v/,'');
  if (!stableVersion(latest) || release.draft || release.prerelease) throw new Error('正式发布版本无效');
  const source = 'GitHub API';
  const asset = release.assets?.find(row=>row.name === 'latest.json' && row.state === 'uploaded');
  if (asset) {
    try {
      const url = new URL('../../download/' + release.tag_name + '/latest.json',route?.url ?? github + '/latest/download/latest.json');
      const manifest = verifiedManifest(await readMetadata(url.href,signal,request),publicKey);
      if (manifest.version !== latest) throw new Error('版本标签和清单不一致');
      return {latest,manifest,source};
    } catch (error) { failed(source,error); }
  }
  return {latest,source,manifest:null};
}

export async function discoverRelease({ channels, signal, request, publicKey, log, githubApi = api }) {
  const failures = new Set();
  const failed = (label,error) => {
    signal.throwIfAborted();
    const message = label + ' · ' + issue(error);
    failures.add(message);
    log('warn', message);
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await delay(900, undefined, {signal});
    const answers = await Promise.all(channels.map(async route => {
      const started = Date.now();
      try {
        const body = await readMetadata(route.url, signal, request);
        const manifest = verifiedManifest(route.registry ? body.releaseManifest : body, publicKey);
        if (route.registry && (body.name !== PACKAGE + '-updates' || body.version !== manifest.version)) throw new Error('npm 清单版本不一致');
        log('info',route.label + ' v' + manifest.version + ' · ' + (Date.now()-started) + ' ms');
        return { latest:manifest.version, source:route.label, manifest };
      } catch (error) { failed(route.label, error); return null; }
    }));
    const valid = answers.filter(Boolean);
    const githubMissing = channels.find((route,i)=>route.github && !answers[i]);
    if (!valid.length || githubMissing) {
      try {
        valid.push(await githubRelease(githubApi,githubMissing,signal,request,publicKey,failed));
      } catch (error) { failed('GitHub API',error); }
    }
    signal.throwIfAborted();
    if (!valid.length) continue;
    valid.sort((a,b)=>compareVersions(b.latest,a.latest) || Number(Boolean(b.manifest))-Number(Boolean(a.manifest)));
    const best = valid[0];
    const available = [];
    for (const row of valid) {
      if (row.latest !== best.latest) {
        log('warn',row.source + ' 尚未同步，当前为 ' + row.latest);
        continue;
      }
      if (!row.manifest) continue;
      if (row.manifest.sha256 !== best.manifest.sha256 || row.manifest.size !== best.manifest.size) {
        throw new Error('同一版本的签名清单摘要或大小不一致，已停止更新');
      }
      available.push(row.source === 'GitHub API' ? 'GitHub Release' : row.source);
    }
    return { ...best, available };
  }
  throw new Error('更新线路均不可用。' + [...failures].join('；'));
}

async function saveArchive(dest,bytes,record,signal) {
  const tmp = dest + '.' + randomUUID() + '.tmp';
  signal.throwIfAborted();
  try {
    await writeFile(tmp,bytes,{flag:'wx',mode:0o600,signal});
    if (digest(await readFile(tmp,{signal})) !== record.sha256) throw new Error('落盘后的安装包校验失败');
    signal.throwIfAborted();
    await rename(tmp,dest);
  } catch (error) {
    if (error.code !== 'EEXIST') {
      try { await unlink(tmp); }
      catch (cleanup) {
        if (cleanup.code !== 'ENOENT') throw new AggregateError([error,cleanup],error.message+'，临时文件清理失败：'+cleanup.message);
      }
    }
    throw error;
  }
}

export async function stageRelease({ manifest, channels, directory, request, signal, progress, log, publicKey }) {
  const record = verifiedManifest(manifest, publicKey);
  const { filename, size, sha256 } = record;
  const dest = path.resolve(directory, sha256, filename);
  await mkdir(path.dirname(dest), {recursive:true,mode:0o700});
  const errors = [];
  for (const channel of channels) {
    signal.throwIfAborted();
    const start = Date.now();
    const report = received => progress({stage:'download',source:channel.label,received,size,
      speed:Math.round(received * 1000 / Math.max(250,Date.now()-start))});
    report(0);
    let bytes;
    try {
      const connect = new AbortController();
      const timeout = setTimeout(()=>connect.abort(new Error('连接安装包超时')),8000);
      let response;
      try {
        response = await request(channel.archive(record), {
          signal:AbortSignal.any([signal,connect.signal,AbortSignal.timeout(60000)]),headers:{'user-agent':PACKAGE},
        });
      } finally { clearTimeout(timeout); }
      bytes = await readBounded(response,size,report);
      if (bytes.length !== size) throw new Error('安装包大小不一致');
      if (digest(bytes) !== sha256) throw new Error('安装包 SHA-256 校验失败');
    } catch (error) {
      signal.throwIfAborted();
      const message = channel.label + ' · ' + issue(error);
      errors.push(message);
      log('warn',message);
      continue;
    }
    signal.throwIfAborted();
    progress({stage:'verify',source:channel.label,received:size,size});
    await saveArchive(dest,bytes,record,signal);
    log('info',channel.label + ' 校验通过 ' + sha256);
    return dest;
  }
  throw new Error('安装包下载失败。' + errors.join('；'));
}
