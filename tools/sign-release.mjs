import { createHash, createPrivateKey, sign } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PACKAGE, PUBLIC_KEY, releasePayload, verifiedManifest } from '../lib/release-manifest.js';

const [dir,mode,...extra] = process.argv.slice(2);
if (!dir || extra.length || (mode !== undefined && mode !== '--verify')) throw new Error('需要传入包含安装包的发布目录');
const root = fileURLToPath(new URL('..',import.meta.url));
const {name,version} = JSON.parse(await readFile(join(root,'package.json'),'utf8'));
if (name !== PACKAGE) throw new Error('项目名称不匹配');
const filename = name + '-' + version + '.tgz';
const bytes = await readFile(join(dir,filename));
const {OVERALL_SIGNING_KEY:secret,...env} = process.env;
const win = process.platform === 'win32';
const cli = win ? [join(dirname(process.execPath),'node_modules/npm/bin/npm-cli.js')] : [];
const [pack] = JSON.parse(execFileSync(win ? process.execPath : 'npm',
  [...cli,'pack','--dry-run','--json','--offline','--ignore-scripts'],
  {cwd:root,env,encoding:'utf8',windowsHide:true,maxBuffer:4*1024*1024}));
if (pack.filename !== filename || pack.integrity !== 'sha512-' + createHash('sha512').update(bytes).digest('base64')) {
  throw new Error('安装包与当前发布目录的 npm pack 结果不一致：' + filename);
}
const sha256 = createHash('sha256').update(bytes).digest('hex');
const changes = (await readFile(join(root,'CHANGELOG.md'),'utf8')).split(/^## /m)[1];
if (!changes?.startsWith(version + ' ')) throw new Error('更新日志版本与安装包不匹配');
const notes = changes.split(/\r?\n/).filter(line=>line.startsWith('- ')).map(s=>s.slice(2)).slice(0,12);
const fields = {name,version,channel:'stable',filename,size:bytes.length,sha256,notes};
const manifestFile = join(dir,'latest.json');
const sumsFile = join(dir,'SHA256SUMS.txt');
const sums = sha256+'  '+filename+'\n';
let manifest;
if (mode === '--verify') {
  manifest = verifiedManifest(JSON.parse(await readFile(manifestFile,'utf8')),PUBLIC_KEY);
  const expected = releasePayload({...fields,publishedAt:manifest.publishedAt});
  if (JSON.stringify(releasePayload(manifest)) !== JSON.stringify(expected) || await readFile(sumsFile,'utf8') !== sums) {
    throw new Error('已发布清单或摘要与当前构建不一致');
  }
} else {
  if (!secret) throw new Error('未配置发布签名密钥 OVERALL_SIGNING_KEY');
  const payload = releasePayload({...fields,publishedAt:new Date().toISOString()});
  const key = createPrivateKey({key:Buffer.from(secret,'base64'),type:'pkcs8',format:'der'});
  const signature = sign(null,Buffer.from(JSON.stringify(payload)),key).toString('base64');
  manifest = verifiedManifest({...payload,signature},PUBLIC_KEY);
}
const json = data => JSON.stringify(data,null,2)+'\n';
await mkdir(join(dir,'metadata'),{recursive:true});
if (mode !== '--verify') {
  await writeFile(sumsFile,sums);
  await writeFile(manifestFile,json(manifest));
}
await writeFile(join(dir,'metadata','package.json'),json({name:name+'-updates',version,license:'MIT',
  description:'Signed stable release metadata for '+name, releaseManifest:manifest}));
console.log('签名及公钥核验通过',filename,sha256);
