import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const [app, archive, expectedVersion, output, browserExecutable] = process.argv.slice(2);
assert.ok(app && archive && expectedVersion && output && browserExecutable, 'Usage: node tools/dsh-self-update-smoke.mjs <DSH.exe> <old.tgz> <latest-version> <output-dir> <agent-browser.exe>');
await mkdir(output, { recursive: true });
const home = await mkdtemp(path.join(path.resolve(output), 'profile-'));
const cli = path.join(path.dirname(app), 'resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js');
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/KEY|SECRET|TOKEN|PASSWORD|^NODE_OPTIONS$|^NODE_PATH$/i.test(key)));
Object.assign(env, { ELECTRON_RUN_AS_NODE: '1', DSH_HOME: home, USERPROFILE: home, HOME: home, APPDATA: home, LOCALAPPDATA: home, npm_config_store_dir: path.join(home, 'pnpm-store') });
const sessionName = path.basename(home) + '-self-update';
const redact = text => text.replace(/([?&]token=)[^\s&]+/g, '$1[redacted]');
function run(args) {
  const child = spawn(app, ['--expose-internals', cli, ...args], { cwd: home, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', chunk => { output += chunk; });
  const done = new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
  return { child, done, raw: () => output, output: () => redact(output) };
}
function browser(...args) {
  const result = spawnSync(browserExecutable, ['--session', sessionName, ...args], { encoding: 'utf8', windowsHide: true, timeout: 30_000 });
  assert.equal(result.status, 0, redact(result.stderr || String(result.error || 'Agent Browser failed')));
  return redact(result.stdout);
}
async function waitFor(get, predicate, label, timeout = 40_000) {
  const limit = Date.now() + timeout;
  let value;
  while (Date.now() < limit) {
    value = await get();
    if (predicate(value)) return value;
    await delay(400);
  }
  throw new Error(label + ': ' + String(value).slice(0, 4000));
}
async function start() {
  const job = run(['--profile', 'web', '--no-open', '--port', '0']);
  try {
    const url = await waitFor(() => job.raw().match(/dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=[^\s]+)/)?.[1], Boolean, 'Host did not start');
    const entry = await fetch(url, { redirect: 'manual' });
    assert.equal(entry.status, 303);
    const cookie = entry.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ');
    const get = async (resource, body) => {
      const response = await fetch(new URL('/api/overall-mcp/' + resource, new URL(url).origin), {
        headers: { Cookie: cookie, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(30_000),
      });
      assert.equal(response.status, 200, resource);
      return response.json();
    };
    return { ...job, url, get, stop: async () => {
      job.child.kill();
      await job.done;
      await writeFile(path.join(home, `host-${job.child.pid}.log`), job.output());
    } };
  } catch (error) {
    job.child.kill();
    await job.done;
    throw new Error(`${error.message}\n${job.output().slice(-6000)}`, { cause: error });
  }
}
const skill = path.join(home, 'skills/update-fixture/SKILL.md');
await mkdir(path.dirname(skill), { recursive: true });
await writeFile(skill, '---\nname: update-fixture\ndescription: Local update verification\n---\n');
const originalSkill = await readFile(skill);
const installedManifest = path.join(home, 'profiles/web/node_modules/dsh-overall-mcp/package.json');
const install = run(['plugin', '--profile', 'web', 'add', path.resolve(archive)]);
const timer = setTimeout(() => install.child.kill(), 120_000);
try { assert.equal(await install.done, 0, install.output()); } finally { clearTimeout(timer); }
const previous = JSON.parse(await readFile(installedManifest, 'utf8')).version;
console.log('安装验收起始版本', previous);
let host = await start();
try {
  assert.equal((await host.get('status')).plugin.version, previous);
  const check = await host.get('self?refresh=1');
  console.log('更新检查', JSON.stringify({ latest: check.latest, reason: check.reason, manual: check.manual, archiveUrl: check.archiveUrl, hint: check.hint }));
  assert.equal(check.latest, expectedVersion);
  assert.equal(check.manual, false);
  assert.equal(check.updateAvailable, true);
  const stale = await host.get('self-update', { version: previous.split('-')[0] === expectedVersion ? '0.0.0' : previous.split('-')[0] });
  assert.equal(stale.reason, 'version-changed');
  assert.equal(JSON.parse(await readFile(installedManifest, 'utf8')).version, previous);
  browser('open', host.url);
  const snapshot = () => browser('snapshot');
  const first = await waitFor(snapshot, s => /button "(?:全局 MCP & Skill|继续)"/.test(s), 'DSH 页面未加载');
  const proceed = first.match(/button "继续" \[ref=(e\d+)\]/);
  if (proceed) browser('click', '@' + proceed[1]);
  const welcome = await waitFor(snapshot, s => /button "全局 MCP & Skill"/.test(s), '插件侧栏未显示');
  const close = welcome.match(/button "关闭" \[ref=(e\d+)\]/);
  if (close) browser('click', '@' + close[1]);
  const panel = snapshot().match(/button "全局 MCP & Skill" \[ref=(e\d+)\]/);
  assert.ok(panel);
  browser('click', '@' + panel[1]);
  const opened = await waitFor(snapshot, s => s.includes('宿主已连接') && s.includes('插件操作'), '插件面板未连接');
  const menu = opened.match(/"插件操作"[^\n]*ref=(e\d+)/);
  assert.ok(menu);
  browser('click', '@' + menu[1]);
  const actions = await waitFor(snapshot, s => /button "检查插件更新"/.test(s), '缺少检查插件更新按钮');
  browser('click', '@' + actions.match(/button "检查插件更新"[^\n]*ref=(e\d+)/)[1]);
  const updateButton = new RegExp('button "更新到 v' + expectedVersion.replaceAll('.', '\\.') + '"[^\\n]*ref=(e\\d+)');
  const checked = await waitFor(snapshot, s => updateButton.test(s), '未显示应用内更新按钮');
  browser('screenshot', path.join(home, 'update-before.png'));
  browser('click', '@' + checked.match(updateButton)[1]);
  const updated = await waitFor(() => {
    const page = snapshot();
    if (!page.includes('宿主已连接') && !page.includes('正在安装插件更新')) {
      const reopened = page.match(/button "全局 MCP & Skill" \[ref=(e\d+)\]/);
      if (reopened) browser('click', '@' + reopened[1]);
    }
    return page;
  }, s => /重启 DSH 后生效|已将 dsh-overall-mcp 更新到/.test(s)
    || (s.includes(`StaticText "v${expectedVersion}"`) && s.includes('宿主已连接')), '未加载新版本或显示重启提示', 240_000);
  console.log(updated.split('\n').filter(row => /重启 DSH|更新到|宿主已连接/.test(row)).slice(0, 6).join('\n'));
  assert.equal(new URL(browser('get', 'url').trim()).origin, new URL(host.url).origin);
  browser('screenshot', path.join(home, 'update-after.png'));
  assert.equal(JSON.parse(await readFile(installedManifest, 'utf8')).version, expectedVersion);
  assert.deepEqual(await readFile(skill), originalSkill);
  console.log('通过页面点击更新，安装包版本已改变，Skill 文件一致');
  await host.stop();
  host = await start();
  assert.equal((await host.get('status')).plugin.version, expectedVersion);
  assert.ok((await host.get('skills')).skills.some(row => row.name === 'update-fixture'));
  assert.deepEqual(await readFile(skill), originalSkill);
  console.log('通过重启验证：', expectedVersion);
} finally {
  try { browser('close'); } finally { await host.stop(); }
}
