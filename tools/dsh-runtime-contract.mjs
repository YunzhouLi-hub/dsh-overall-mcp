// Inspect only vendor runtime files; never read a user's profile or credentials.
// Optionally extract the installed frontend for the existing browser fixture harness.
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';

const [app, output, ...extra] = process.argv.slice(2);
assert.ok(app && output && !extra.length, 'Usage: node tools/dsh-runtime-contract.mjs <DSH.exe> <empty-output-directory>');
const destination = path.resolve(output);
const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const code = `
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const root = path.join(path.dirname(process.execPath), 'resources/app.asar/dsh/node_modules/@deepseek-ai');
const out = ${JSON.stringify(destination)};
const names = ['dsh-desktop-host','dsh-client-ui-sidebar','dsh-client-ui-layout','dsh-llm','dsh-tools','dsh-mcp-client','dsh-session','dsh-web-frontend'];
const versions = Object.fromEntries(names.map(name => [name, JSON.parse(fs.readFileSync(path.join(root,name,'package.json'),'utf8')).version]));
assert.ok(names.every(name => versions[name] === versions['dsh-desktop-host']), 'vendor runtime versions differ');
const read = (name,file) => fs.readFileSync(path.join(root,name,file),'utf8');
const session = read('dsh-session','lib/index.js');
const manifest = ${JSON.stringify(manifest)};
const runtime = versions['dsh-desktop-host'];
const vendorRequire = require('node:module').createRequire(path.join(root, 'dsh-app-boot/lib/index.js'));
const semver = vendorRequire('semver');
for (const name of ['dsh-llm', 'dsh-tools', 'dsh-mcp-client']) {
  const range = manifest.peerDependencies['@deepseek-ai/' + name];
  assert.ok(semver.satisfies(versions[name], range, {includePrerelease:true}), name + ' ' + runtime + ' outside ' + range);
}
if (semver.gte(runtime, '0.3.0-rc.5')) {
  const boot = vendorRequire('./index.js');
  assert.equal(boot.evaluatePluginCompatibility(manifest), undefined, 'DSH rejected plugin manifest');
}
const publisher = semver.gte(runtime, '0.3.0-rc.5') ? 'dsh-session-store' : 'dsh-session';
const publisherSource = read(publisher,'lib/index.js');
assert.ok(publisherSource.includes('session/event'), 'missing session/event in ' + publisher);
for (const event of ['tool/call', 'tool/result', 'user/message']) {
  assert.ok(session.includes(event), 'missing session event: ' + event);
}
const frontend = path.join(root,'dsh-web-frontend/dist');
assert.ok(fs.existsSync(path.join(frontend,'index.html')), 'installed frontend not found');
fs.mkdirSync(out,{recursive:true});
assert.equal(fs.readdirSync(out).length,0,'inspection output must be empty');
function copy(from,to) { fs.mkdirSync(to,{recursive:true}); for(const item of fs.readdirSync(from,{withFileTypes:true})){ const src=path.join(from,item.name),dst=path.join(to,item.name); if(item.isDirectory())copy(src,dst);else fs.writeFileSync(dst,fs.readFileSync(src)); } }
copy(frontend,path.join(out,'frontend'));
const evidence = { versions, publisher, sessionEvent: true, frontend: path.join(out,'frontend'), checkedAt: new Date().toISOString() };
fs.writeFileSync(path.join(out,'runtime-contract.json'),JSON.stringify(evidence,null,2));
console.log(JSON.stringify(evidence));
`;
const child = spawn(path.resolve(app), ['--expose-internals', '-e', code], {
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
});
child.stdout.pipe(process.stdout); child.stderr.pipe(process.stderr);
const timeout = setTimeout(() => child.kill(), 30_000);
child.on('error', error => { clearTimeout(timeout); console.error(error.message); process.exitCode = 1; });
child.on('close', code => { clearTimeout(timeout); process.exitCode = code ?? 1; });
