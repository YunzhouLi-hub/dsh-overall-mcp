import { test } from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { generateKeyPairSync, sign, createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { PACKAGE, releasePayload, verifiedManifest } from '../lib/release-manifest.js';
import { discoverRelease, stageRelease, releaseChannels } from '../lib/release-channels.js';
import { createPluginUpdater } from '../lib/plugin-updater.js';

const {publicKey:pk,privateKey} = generateKeyPairSync('ed25519');
const publicKey = pk.export({format:'der',type:'spki'}).toString('base64');
const bytes = Buffer.from('integration-test: signed payload');
function signed(version, data = bytes) {
  const payload = releasePayload({name:PACKAGE,channel:'stable',version,filename:PACKAGE+'-'+version+'.tgz',
    size:data.length,sha256:createHash('sha256').update(data).digest('hex'),notes:['版本说明'],publishedAt:new Date().toISOString()});
  return {...payload,signature:sign(null,Buffer.from(JSON.stringify(payload)),privateKey).toString('base64')};
}

async function local(t) {
  const dir = await mkdtemp(path.join(tmpdir(),'overall-update-'));
  const http = createServer(async(req,res)=>{
    try {
      const name = path.basename(req.url);
      const body = await readFile(path.join(dir,name));
      res.end(body);
    } catch (err) { res.writeHead(err.code === 'ENOENT' ? 404 : 500); res.end(err.code); }
  });
  http.listen(0,'127.0.0.1');
  await once(http,'listening');
  t.after(async()=>{http.close();http.closeAllConnections();await rm(dir,{recursive:true,force:true});});
  const base = 'http://127.0.0.1:'+http.address().port+'/';
  const logs = [];
  const channels = ['mirror','origin'].map(label=>({label,url:base+label+'.json',archive:()=>base+label+'.tgz'}));
  return {dir,channels,publicKey,signal:new AbortController().signal,githubApi:base+'api.json',
    request:fetch,log:(...v)=>logs.push(v),logs,directory:path.join(dir,'staged')};
}

test('签名绑定版本、包名、说明和文件摘要，拒绝任意签名、路径与非 HTTPS CDN',()=>{
  const record = signed('1.7.0');
  assert.deepEqual(verifiedManifest(record,publicKey),record);
  for(const change of [{notes:[]},{version:'2.0.0'},{sha256:'a'.repeat(64)},{filename:'../test.tgz'},{signature:''},{name:'other'}]) {
    assert.throws(()=>verifiedManifest({...record,...change},publicKey));
  }
  assert.throws(()=>verifiedManifest(record));
  assert.throws(()=>releaseChannels('http://example.com'));
  assert.throws(()=>releaseChannels('https://x@example.com'));
});

test('选择最新签名版本，镜像摘要不一致时切换并核对实际保存的内容',async t=>{
  const options = await local(t);
  const record = signed('1.8.0');
  const {dir,channels} = options;
  channels[0].registry = true;
  await writeFile(path.join(dir,'mirror.json'),JSON.stringify({name:PACKAGE+'-updates',version:'1.7.0',releaseManifest:signed('1.7.0')}));
  await writeFile(path.join(dir,'origin.json'),JSON.stringify(record));
  const found = await discoverRelease(options);
  assert.equal(found.latest,'1.8.0');
  await writeFile(path.join(dir,'mirror.tgz'),Buffer.alloc(bytes.length));
  await writeFile(path.join(dir,'origin.tgz'),bytes);
  const progress = [];
  const file = await stageRelease({...options,manifest:found.manifest,progress:p=>progress.push(p)});
  assert.deepEqual(await readFile(file),bytes);
  assert.ok(options.logs.some(([,msg])=>msg.includes('SHA-256')));
  assert.equal(progress.at(-1).stage,'verify');
  assert.equal(progress.at(-1).source,'origin');
  await writeFile(path.join(dir,'mirror.json'),JSON.stringify({name:PACKAGE+'-updates',version:'1.8.0',releaseManifest:signed('1.8.0',Buffer.from('different'))}));
  await assert.rejects(discoverRelease(options),/不一致/);
});

test('所有下载线路异常或中途取消时禁止落盘',async t=>{
  const options = await local(t);
  const manifest = signed('1.8.0');
  await writeFile(path.join(options.dir,'origin.tgz'),Buffer.concat([bytes,bytes]));
  const states = [];
  await assert.rejects(stageRelease({...options,manifest,progress:p=>states.push(p)}),/HTTP 404.*超过大小限制/);
  const abort = new AbortController();
  await assert.rejects(stageRelease({...options,manifest,signal:abort.signal,progress:()=>abort.abort()}),/abort/i);
  assert.deepEqual(await readdir(path.join(options.directory,manifest.sha256)),[]);
});

test('后台检查跨进程读取签名缓存，手动检查绕过缓存，断线重试后保留已验证版本',async t=>{
  const options = await local(t);
  const {dir} = options;
  const profile = path.join(dir,'profiles','web');
  const plugin = path.join(profile,'node_modules',PACKAGE);
  await mkdir(plugin,{recursive:true});
  await mkdir(path.join(dir,'plugin-updates'));
  const save = (p,v)=>writeFile(p,JSON.stringify(v));
  await save(path.join(profile,'package.json'),{dependencies:{[PACKAGE]:'^1.6.0'}});
  await save(path.join(plugin,'package.json'),{name:PACKAGE,version:'1.6.0'});
  const events = [];
  const start = () => {
    const updater = createPluginUpdater({...options,moduleUrl:pathToFileURL(path.join(plugin,'index.js')).href,
      manager:()=>undefined,writeJson:save,emit:e=>events.push(e)});
    t.after(()=>updater.stop());
    return updater;
  };
  await save(path.join(dir,'origin.json'),signed('1.7.0'));
  const first = start();
  await first.start();
  const checked = await first.check();
  assert.equal(checked.latest,'1.7.0');
  first.stop();
  const second = start();
  await second.start();
  assert.equal(second.snapshot().result.cached,true);
  assert.equal((await second.check()).latest,'1.7.0');
  await save(path.join(dir,'origin.json'),signed('1.8.0'));
  const pair = await Promise.all([second.check(true),second.check(true)]);
  assert.equal(pair[0].latest,'1.8.0');
  assert.equal(events.length,2);
  await rm(path.join(dir,'origin.json'));
  const stale = await second.check(true);
  assert.ok(stale.stale && stale.updateAvailable);
  assert.equal(stale.latest,'1.8.0');
  assert.match(stale.hint,/HTTP 404/);
  assert.equal(events.at(-1).outcome,'lookup-failed');
});
