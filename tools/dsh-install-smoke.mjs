// Exercise the packaged artifact with the Windows DSH Desktop distribution's own host and pnpm.
import assert from 'node:assert/strict';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { CATALOG_SOURCES } from '../lib/catalog.js';
import { activateSkill, skillSnapshot } from '../lib/skill-changes.js';
import { GH_CACHE_TTL_MS, storeGhCache } from '../lib/github-auth.js';
import { readSkills, SKILL_ICON_METADATA } from '../lib/skills.js';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdir, mkdtemp, readFile, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const [app, oldPackage, newPackage, parent, ...extra] = process.argv.slice(2).map(arg => path.resolve(arg));
if (!app || !oldPackage || !newPackage || !parent || extra.length) {
  throw new Error('Usage: node tools/dsh-install-smoke.mjs <DeepSeek Harness.exe> <old.tgz> <new.tgz> <test-output-dir>');
}
await Promise.all([access(app), access(oldPackage), access(newPackage)]);
await mkdir(parent, { recursive: true });
const root = await mkdtemp(path.join(parent, 'dsh-install-'));
const cli = path.join(path.dirname(app), 'resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js');
const redact = value => value.replace(/([?&]token=)[^\s&]+/g, '$1[redacted]');
const run = (args, home, offline = false) => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/KEY|SECRET|TOKEN|PASSWORD|^NODE_OPTIONS$|^NODE_PATH$/i.test(key)));
  Object.assign(env, {
    ELECTRON_RUN_AS_NODE: '1', DSH_HOME: home, USERPROFILE: home, HOME: home,
    APPDATA: home, LOCALAPPDATA: home, npm_config_store_dir: path.join(root, 'pnpm-store'),
  });
  if (offline) Object.assign(env, { NODE_USE_ENV_PROXY: '1', HTTPS_PROXY: 'http://127.0.0.1:1', HTTP_PROXY: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1,localhost' });
  const child = spawn(app, ['--expose-internals', cli, ...args], { cwd: home, env, windowsHide: true, stdio: ['ignore','pipe','pipe'] });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', chunk => { output += chunk; });
  const closed = once(child, 'close');
  const timeout = setTimeout(() => child.kill(), 45_000);
  child.once('close', () => clearTimeout(timeout));
  return { child, closed, output: () => output };
};
async function command(args, home) {
  const job = run(args, home);
  const [code] = await job.closed;
  assert.equal(code, 0, redact(job.output()));
  return job.output();
}
const profileArgs = ['--profile', 'web'];
const pkgFile = home => path.join(home, 'profiles/web/node_modules/dsh-overall-mcp/package.json');
async function install(home, packagePath) {
  await command(['plugin', ...profileArgs, 'add', packagePath], home);
  const profile = JSON.parse(await readFile(path.join(home, 'profiles/web/package.json'), 'utf8'));
  assert.ok(profile.dsh.profile.bundles.includes('dsh-overall-mcp'));
  assert.match(profile.dependencies['dsh-overall-mcp'], new RegExp(path.basename(packagePath).replaceAll('.', '\\.')));
}
async function withWeb(home, verify, offline = false) {
  // 系统自动分配的低端口可能被 Fetch 禁止访问。
  const port = randomInt(20000, 49000);
  const job = run([...profileArgs, '--no-open', '--port', String(port)], home, offline);
  try {
    let url;
    for (let tries = 0; tries < 100; tries++) {
      url = job.output().match(/dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=[\w%-]+)/)?.[1];
      if (url || job.child.exitCode !== null) break;
      await delay(100);
    }
    assert.ok(url, 'Host did not start: ' + redact(job.output()));
    assert.equal(new URL(url).port, String(port));
    const entry = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
    assert.equal(entry.status, 303);
    const cookie = entry.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ');
    assert.ok(cookie, 'Host did not issue a login cookie');
    const address = new URL(url).origin;
    const get = async (resource, { method = 'GET', timeout = 5000, body } = {}) => {
      const start = Date.now();
      try {
        return await fetch(new URL('/api/overall-mcp/' + resource, address), {
          method, headers: { Cookie: cookie, 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeout),
        });
      } catch (error) {
        throw new Error(method + ' ' + resource + ' failed after ' + (Date.now() - start) + ' ms: ' + error.message, { cause: error });
      }
    };
    await verify(get, () => redact(job.output()));
  } finally {
    job.child.kill();
    await job.closed;
  }
}
async function json(get, resource, options) {
  const res = await get(resource, options);
  assert.equal(res.status, 200, 'Unexpected status for ' + resource);
  return res.json();
}
async function verifyPackage(home, version, { featuredMarket = false, scopedUpdates = false } = {}) {
  assert.equal(JSON.parse(await readFile(pkgFile(home), 'utf8')).version, version);
  await withWeb(home, async (get, output) => {
    if (featuredMarket) {
      const panel = await json(get, 'status?view=panel');
      assert.equal(panel.plugin.version, version);
      assert.equal(panel.skillIndex.loaded, false);
      assert.equal(panel.skillIndex.walking, false);
      assert.equal('rows' in panel.skillIndex, false);
    }
    const status = await json(get, 'status');
    if (featuredMarket) assert.equal(status.skillIndex.rows, 1);
    assert.equal(status.plugin.version, version, output());
    assert.ok(Array.isArray((await json(get, 'servers')).servers));
    const skills = await json(get, 'skills');
    assert.ok(skills.skills.some(row => row.name === 'smoke-fixture'));
    if (version !== '1.0.4') {
      const usage = await json(get, 'skills/usage');
      assert.ok(usage.usage.some(row => row.name === 'smoke-fixture' && row.count === 1));
    }
    if (featuredMarket) {
      const manifest = JSON.parse(await readFile(path.join(path.dirname(pkgFile(home)), 'lib/featured-skills.json'), 'utf8'));
      const collection = manifest.find(row => row.repo === 'obra/superpowers');
      assert.ok(collection?.skills.some(row => row.name === 'using-superpowers'));
      const market = await json(get, 'skills/market?source=github&query=obra%2Fsuperpowers&limit=100', { timeout: 30000 });
      assert.equal(market.paging.mode, 'index');
      assert.equal(market.paging.matched, collection.skills.length);
      assert.ok(market.items.every(row => row.collection === collection.repo && row.install.ref === collection.ref));
    }
    if (scopedUpdates) {
      const mcp = await json(get, 'mcp/updates', { method: 'POST' });
      assert.ok(Array.isArray(mcp.entries));
      assert.equal(mcp.self, undefined);
      const skill = await json(get, 'skills/updates', { method: 'POST', timeout: 45000 });
      assert.ok(skill.skipped['未记录市场来源'] >= 1);
      assert.equal(skill.self, undefined);
      const self = await json(get, 'self?refresh=1', { timeout: 45000 });
      assert.equal(self.version, version);
      assert.equal(self.checked, true);
      if (self.reason === 'lookup-failed') throw new Error(self.hint);
      assert.match(self.latest, /^\d+\.\d+\.\d+/);
      if (self.manual) assert.ok(!self.updateAvailable || self.hint);
      else assert.ok(self.size > 0 && Array.isArray(self.notes));
      console.log('PASS DSH 更新检查', self.latest, self.source, self.reason);
      assert.match(self.releaseUrl, /^https:\/\/github\.com\/YunzhouLi-hub\/dsh-overall-mcp\/releases\/tag\//);
    }
    assert.doesNotMatch(output(), /overall-mcp.*(?:failed to import|did not activate)/i);
  });
}
async function fixture(name) {
  const home = path.join(root, name);
  const skill = path.join(home, 'skills/smoke-fixture/SKILL.md');
  const calls = path.join(home, 'overall-mcp/calls.jsonl');
  const index = path.join(home, 'overall-mcp/skills-index.json');
  await mkdir(path.dirname(skill), { recursive: true });
  await mkdir(path.dirname(calls), { recursive: true });
  await writeFile(skill, '---\nname: smoke-fixture\ndescription: Local install smoke fixture\n---\n');
  await writeFile(calls, JSON.stringify({ id: 'smoke', skill: 'smoke-fixture', space: 'skill', status: 'ok', startedAt: new Date().toISOString() }) + '\n');
  await writeFile(index, JSON.stringify({
    version: 1, at: new Date().toISOString(), complete: true,
    rows: [{ id: 'github:fixture/smoke', source: 'github', visibility: 'public', name: 'fixture', title: 'fixture' }],
  }));
  const readFixture = () => Promise.all([skill, calls, index].map(file => readFile(file)));
  const snapshot = await readFixture();
  return { home, check: async () => assert.deepEqual(await readFixture(), snapshot) };
}
// Rename a newly written file over the installed entry: never mutate a pnpm hardlink in place.
async function replace(file, bytes) {
  const staged = file + '.smoke-new';
  await writeFile(staged, bytes, { flag: 'wx' });
  await rename(staged, file);
}

console.log('Testing DSH', (await command(['--version'], root)).trim());
const fresh = await fixture('fresh');
await install(fresh.home, newPackage);
const nextVersion = JSON.parse(await readFile(pkgFile(fresh.home), 'utf8')).version;
const sourceVersion = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version;
const marketChecks = { featuredMarket: nextVersion === sourceVersion, scopedUpdates: nextVersion === sourceVersion };
await verifyPackage(fresh.home, nextVersion, marketChecks);
await fresh.check();
console.log('PASS fresh install: MCP and Skill registries, usage' + (marketChecks.featuredMarket ? ', and bundled Skill market on an existing index' : ''));
if (marketChecks.scopedUpdates) console.log('PASS packaged MCP, Skill, and plugin update endpoints are independently callable');
const upgrade = await fixture('upgrade');
await install(upgrade.home, oldPackage);
const oldVersion = JSON.parse(await readFile(pkgFile(upgrade.home), 'utf8')).version;
await verifyPackage(upgrade.home, oldVersion);
const oldRoot = path.dirname(pkgFile(upgrade.home));
const newRoot = path.dirname(pkgFile(fresh.home));
const staleClient = await readFile(path.join(oldRoot, 'client/client.js'));
if (oldVersion === '1.0.4') {
await replace(path.join(oldRoot, 'lib/skill-market.js'), await readFile(path.join(newRoot, 'lib/skill-market.js')));
await withWeb(upgrade.home, async (get, output) => {
  assert.equal((await get('status')).status, 404);
  for (let tries = 0; tries < 40 && !output().includes("does not provide an export named 'skillSourcePage'"); tries++) await delay(50);
  assert.match(output(), /does not provide an export named 'skillSourcePage'/);
});
console.log('PASS reproduced the mixed 1.0.4 install failure');
}
await install(upgrade.home, newPackage);
await verifyPackage(upgrade.home, nextVersion, marketChecks);
await upgrade.check();
console.log(`PASS package upgrade: ${oldVersion} → ${nextVersion}, existing Skill, index, and call log preserved`);

const clientPath = path.join(newRoot, 'client/client.js');
const goodClient = await readFile(clientPath);
try {
  await replace(clientPath, staleClient);
  await withWeb(fresh.home, async (get, output) => {
    assert.equal((await get('status')).status, 404);
    for (let tries = 0; tries < 40 && !output().includes('client/client.js does not match the host'); tries++) await delay(50);
    assert.match(output(), /插件文件不完整或版本不一致.*client\/client\.js does not match the host/);
  });
} finally {
  await replace(clientPath, goodClient);
}
await verifyPackage(fresh.home, nextVersion, marketChecks);
console.log('PASS mixed client detected immediately with an actionable diagnostic');

if (nextVersion === sourceVersion) {
  const id = 'plugin:smoke-fixture';
  await withWeb(upgrade.home, async get => {
    const { registrationId } = (await json(get, 'skills')).skills.find(row => row.id === id);
    assert.match(registrationId, /^[0-9a-f]{64}$/);
    const moved = await json(get, 'skills/remove', { method: 'POST', body: { id, registrationId, confirm: true } });
    assert.equal(moved.ok, true);
    assert.ok(!(await json(get, 'skills')).skills.some(row => row.id === id));
  });
  await withWeb(upgrade.home, async get => {
    const { items } = await json(get, 'skills/trash');
    assert.equal(items.length, 1);
    assert.equal(items[0].skillId, id);
    const result = await json(get, 'skills/restore', { method: 'POST', body: { id: items[0].id, confirm: true } });
    assert.equal(result.dir, path.join(upgrade.home, 'skills', 'smoke-fixture'));
    assert.ok((await json(get, 'skills')).skills.some(row => row.id === id));
    assert.deepEqual((await json(get, 'skills/trash')).items, []);
  });
  await upgrade.check();
  console.log('PASS removal, host restart, recovery, and exact preservation of the Skill, index, and call log');
}

async function verifyMarketChanges(home) {
  const data = path.join(home, 'overall-mcp');
  const current = path.join(home, 'skills/revision');
  const staged = path.join(home, 'skills/.next');
  const marketId = 'clawhub:tests/revision';
  for (const [folder, revision] of [[current, 'one'], [staged, 'two']]) {
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, 'SKILL.md'), '---\nname: revision\n---\n' + revision);
    await writeFile(path.join(folder, SKILL_ICON_METADATA), JSON.stringify({ marketId }));
  }
  const { marketInstallations } = await readSkills({ roots: [{ id: 'plugin', label: 'DSH', dir: path.dirname(current) }], includeMarketInstallations: true });
  const skill = marketInstallations.find(row => row.marketId === marketId);
  const expected = (await skillSnapshot(current)).digest;
  await activateSkill({ skill, expected, staged });
  const census = size => writeFile(path.join(data, 'github-index.json'), JSON.stringify({
    at: new Date().toISOString(), complete: true, paused: true,
    rows: Array.from({ length: size }, (_, n) => ({ source: 'github-mcp', visibility: 'public', id: 'github:test/mcp-' + n, title: 'Project ' + n })),
  }));
  const list = (get, source = 'github-mcp') => json(get, 'catalog', { method: 'POST', body: { source, limit: 10000, preferCache: true } });
  const page = get => json(get, 'skills/market?preferCache=1', { timeout: 25000 });
  const readEntries = async () => new Map(JSON.parse(await readFile(path.join(data, 'market-mcp.json'), 'utf8')).entries);
  const account = async login => {
    const token = 'test-A' + randomUUID() + '-end';
    await storeGhCache(data, { token, status: { login, scopes: [] } });
    return token;
  };
  const offline = verify => withWeb(home, verify, true);
  const firstCredential = await account('review-one');
  const seedMixedIndex = async (file, source) => {
    const location = path.join(data, file);
    const doc = JSON.parse(await readFile(location, 'utf8'));
    doc.rows.push({ source, id: 'github:review-one/indexprobe', name: 'indexprobe', title: 'indexprobe' },
      { source, id: 'github:review-one/indexprobe-private', name: 'indexprobe-private', title: 'indexprobe-private', visibility: 'private' });
    await writeFile(location, JSON.stringify(doc));
  };
  const verifyPublicRows = async get => {
    const matching = await json(get, 'skills/market?source=github&query=indexprobe');
    assert.equal(matching.paging.mode, 'index');
    assert.equal(matching.items.length, 0);
    const publicSkills = await json(get, 'skills/market?source=github&query=fixture');
    assert.ok(publicSkills.items.some(row => row.id === 'github:fixture/smoke'));
    for (const source of ['github-mcp', 'census']) {
      const result = await list(get, source);
      assert.ok(result.items.some(row => row.id === 'github:test/mcp-0'));
      assert.ok(!result.items.some(row => row.id.includes('indexprobe')));
    }
  };
  await census(15);
  await seedMixedIndex('skills-index.json', 'github');
  await seedMixedIndex('github-index.json', 'github-mcp');
  await offline(async get => {
    const plan = async () => {
      const report = await json(get, 'skills/updates', { method: 'POST' });
      const action = report.actions.find(row => row.id === skill.id);
      assert.ok(action?.canRollback && action.token, action?.reason);
      return action;
    };
    await plan();
    await page(get);
    assert.equal((await page(get)).cached, true);
    const { id, token } = await plan();
    const restored = await json(get, 'skills/change', { method: 'POST', body: { id, token, action: 'rollback', confirm: true } });
    assert.ok(restored.ok);
    assert.equal((await skillSnapshot(current)).digest, expected);
    await verifyPublicRows(get);
    assert.equal((await list(get)).items.length, 15);
    assert.equal((await list(get)).cached, true);
  });
  console.log('PASS 打开市场前后均能生成回滚计划，回滚后完整目录与原版一致');
  await offline(async get => {
    assert.equal((await page(get)).cached, true);
    const added = await json(get, 'sources', { method: 'POST', body: { url: 'https://example.org/market-check.json' } });
    assert.equal((await readEntries()).get('github-mcp').items.length, 15);
    await json(get, 'sources/remove', { method: 'POST', body: { id: added.source.id } });
    assert.equal((await list(get)).cached, true);
    assert.equal((await readEntries()).get('github-mcp').items.length, 15);
  });
  console.log('PASS 重启后先修改自定义源仍保留原目录');
  await census(25);
  await offline(async get => {
    assert.equal((await list(get)).items.length, 25);
    assert.equal((await list(get, 'census')).items.length, 25);
    await census(35);
    assert.equal((await list(get)).items.length, 35);
    assert.equal((await list(get, 'census')).items.length, 35);
  });
  console.log('PASS 重启前后索引替换均同步到普通市场与普查视图');
  const snapshot = file => readFile(path.join(data, file), 'utf8');
  const old = JSON.parse(await snapshot('market-skill.json'));
  const previous = { source: 'github', id: 'github:review-one/old-scope:demo', name: 'previous', title: 'previous' };
  old.page.items.unshift(previous);
  old.page.recommendationCandidates.unshift(previous);
  old.entries.push(['github', { at: old.at, items: [previous] }]);
  await writeFile(path.join(data, 'market-skill.json'), JSON.stringify(old));
  const expires = Date.now() + 8000;
  await storeGhCache(data, {
    token: firstCredential, status: { login: 'review-one', scopes: [] }, at: expires - GH_CACHE_TTL_MS,
  });
  let initialEpoch;
  let nextCredential;
  await offline(async get => {
    const result = await page(get);
    assert.ok(result.cached && result.items.some(item => item.id === previous.id));
    initialEpoch = (await json(get, 'status?view=panel')).marketEpoch;
    assert.ok(initialEpoch && result.marketEpoch === initialEpoch);
    assert.equal((await list(get)).cached, true);
    const session = () => json(get, 'status?view=market');
    const before = await session();
    assert.equal(before.marketEpoch, initialEpoch);
    assert.equal(before.skillStamp, result.skillStamp);
    assert.equal(before.skillRevision, result.cacheRevision);
    assert.ok(Date.now() < expires, '测试宿主必须在首个凭据缓存过期前启动');
    nextCredential = await account('review-one');
    await delay(Math.max(0, expires - Date.now() + 50));
    const [current, concurrent] = await Promise.all([session(), session()]);
    assert.deepEqual(Object.keys(current).sort(), ['catalogRevision', 'marketEpoch', 'skillRevision', 'skillStamp']);
    assert.ok(current.marketEpoch && current.marketEpoch !== initialEpoch, '会话检查必须自动识别到期后更换的凭据');
    assert.deepEqual(concurrent, current);
    assert.deepEqual(await session(), current);
    assert.equal((await json(get, 'storage')).cache.marketItems, 0);
    assert.equal((await get('skills/market/metrics', { method: 'POST', body: { ids: [previous.id] } })).status, 404);
  });
  console.log('PASS 同一宿主凭据缓存到期后，仅检查市场会话即可隔离旧条目，并发检查返回同一会话');
  await offline(async get => {
    const auth = await json(get, 'auth');
    assert.equal(auth.login, 'review-one');
    assert.deepEqual(auth.scopes, []);
    const panel = await json(get, 'status?view=panel');
    assert.notEqual(panel.marketEpoch, initialEpoch);
    const result = await page(get);
    assert.equal(result.marketEpoch, panel.marketEpoch);
    assert.notEqual(result.cached, true);
    assert.ok(!JSON.stringify(result).includes('old-scope'));
    assert.equal((await page(get)).cached, true);
    const catalog = await list(get);
    assert.equal(catalog.marketEpoch, panel.marketEpoch);
    assert.equal(catalog.cached, false);
    const skillCache = await snapshot('market-skill.json');
    const mcpCache = await snapshot('market-mcp.json');
    const newScope = JSON.parse(skillCache).account;
    assert.notEqual(old.account, newScope);
    assert.equal(JSON.parse(mcpCache).account, newScope);
    assert.ok(!skillCache.includes('old-scope'));
    const responses = JSON.stringify([result, catalog, panel]);
    for (const key of [old.account, newScope]) assert.ok(!responses.includes(key));
    for (const token of [firstCredential, nextCredential]) assert.ok(!(responses + skillCache + mcpCache).includes(token));
  });
  console.log('PASS 同账号、同权限和相同脱敏前后缀的不同凭据隔离，重启后拒绝旧快照');
  await seedMixedIndex('github-index.json', 'github-mcp');
  await account('review-two');
  await offline(async get => {
    assert.equal((await json(get, 'auth')).login, 'review-two');
    assert.notEqual((await page(get)).cached, true);
    assert.equal((await page(get)).cached, true);
    assert.equal((await list(get)).cached, false);
    assert.equal((await list(get)).cached, true);
    await verifyPublicRows(get);
  });
  console.log('PASS 切换已登录账号后重建缓存，只展示共享索引中的公开仓库');
}

async function verifyLegacyMarketCache() {
  const home = path.join(root, 'cache-migration');
  const dir = path.join(home, 'overall-mcp');
  await mkdir(dir, { recursive: true });
  await install(home, newPackage);
  const at = Date.now();
  const write = (name, data) => writeFile(path.join(dir, name), JSON.stringify(data));
  const read = async name => JSON.parse(await readFile(path.join(dir, name), 'utf8'));
  const sampleSize = 220;
  const entries = CATALOG_SOURCES.filter(id => id !== 'github-mcp').map(source => [source, {
    at, items: Array.from({ length: sampleSize }, (_, i) => ({ id: source + ':row-' + i, title: 'row-' + i, source })),
  }]);
  const total = entries.length * sampleSize + 120;
  const legacy = { source: 'smithery', id: 'smithery:legacy', install: { deferred: true, transport: 'streamable-http' } };
  entries.push(['smithery', { at, items: [legacy], error: 'ECONNRESET' }]);
  const servers = [
    { name: 'old-cli', transport: 'stdio', command: 'npx', args: ['-y', '@smithery/cli@latest', 'run', 'demo'], env: { EXAMPLE: 'preserve' } },
    { name: 'old-remote', transport: 'streamable-http', url: 'https://server.smithery.ai/demo/mcp' },
    { name: 'old-proxy', transport: 'streamable-http', url: 'https://demo.run.tools/mcp' },
    { name: 'migrated', transport: 'streamable-http', url: 'https://vendor.example/mcp' },
  ].map(row => ({ ...row, source: 'catalog:smithery', enabled: false }));
  await write('registry.json', { version: 1, servers, favorites: ['smithery:legacy'] });
  const scope = createHash('sha256').update('[]').digest('hex');
  await write('market-mcp.json', { version: 1, kind: 'mcp', account: 'anonymous', at, entries, scope, total: total - 120 });
  await write('github-index.json', { at: new Date(at).toISOString(), complete: true, paused: true,
    rows: Array.from({ length: 120 }, (_, i) => ({
      source: 'github-mcp', id: 'github:review/example-' + i, title: 'example-' + i, visibility: 'public',
    })) });
  const item = { id: 'clawhub:review-offline', source: 'clawhub', title: 'review-offline', name: 'review-offline' };
  const hidden = { id: 'github:review/hidden', source: 'github', title: 'hidden' };
  await write('market-skill.json', { version: 1, kind: 'skill', at, authenticated: false, stamp: 'missing',
    entries: [['clawhub', { at, items: [item], limit: 60, total: 1 }], ['github', { at, items: [hidden] }]],
    page: { items: [hidden, item], sources: [{ id: 'clawhub', cachedAt: at }],
      recommendationCandidates: [hidden, item], paging: { offset: 0, limit: 20 } } });
  const checkDirectory = async get => {
    const catalog = options => json(get, 'catalog', { method: 'POST', body: { preferCache: true, limit: 10000, ...options } });
    const registered = (await json(get, 'servers')).servers;
    assert.deepEqual(registered.map(row => row.smitheryMigration), ['cli', 'proxy', 'proxy', undefined]);
    const hints = await json(get, 'config-hints', { method: 'POST', body: { name: 'old-cli', slot: 0 } });
    assert.equal(hints.healed, false);
    assert.equal(hints.server.smitheryMigration, 'cli');
    for (const item of [legacy, { source: 'awesome-remote', install: servers[2] }, { source: 'custom:test', install: servers[0] }]) {
      const response = await get('install', { method: 'POST', body: { item, overwrite: true } });
      assert.equal(response.status, 410);
      assert.match((await response.json()).error, /Smithery 旧服务已停用/);
    }
    const preview = await catalog({ previewIds: [] });
    assert.equal(Object.hasOwn(preview.sources, 'smithery'), false);
    assert.doesNotMatch(JSON.stringify((await read('market-mcp.json')).entries), /smithery|ECONNRESET/);
    const registry = await read('registry.json');
    assert.deepEqual(registry.servers, servers);
    assert.deepEqual(registry.favorites, ['smithery:legacy']);
    assert.ok(preview.firstScreen && preview.items.length < total);
    assert.equal(preview.total, total);
    const full = await catalog({});
    assert.equal(full.total, total);
    assert.equal((await read('market-mcp.json')).total, total);
  };
  await withWeb(home, async get => {
    await checkDirectory(get);
    const response = await json(get, 'skills/market?preferCache=1');
    assert.ok(response.cached && response.revalidate);
    assert.deepEqual(response.items, [item]);
    const saved = await read('market-skill.json');
    assert.equal(saved.version, 2);
    assert.equal(saved.at, at);
    assert.deepEqual(saved.entries[0][1].items, [item]);
    assert.doesNotMatch(JSON.stringify(saved), /review\/hidden/);
  }, true);
  const saved = await read('market-mcp.json');
  await write('market-mcp.json', { ...saved, entries: [...saved.entries, ['smithery', { at, items: [legacy] }]], total: 288 });
  await withWeb(home, checkDirectory, true);
  console.log('PASS 两版缓存均清除 Smithery，保留原配置与收藏，拒绝旧安装请求，直连地址无迁移提示');
  console.log('PASS 离线迁移保留 ClawHub，MCP 首屏、完整目录及重启后的磁盘总数均为 ' + total);
}

async function verifyMarketConsistency() {
  const home = path.join(root, 'market-consistency');
  const dir = path.join(home, 'overall-mcp');
  await mkdir(dir, { recursive: true });
  await install(home, newPackage);
  const save = (name, doc) => writeFile(path.join(dir, name), JSON.stringify(doc));
  const post = body => ({ method: 'POST', body, timeout: 40000 });
  const census = size => save('github-index.json', { at: new Date().toISOString(), complete: true, paused: true,
    rows: Array.from({ length: size }, (_, i) => ({
      id: 'github:test/repo-' + i, source: 'github-mcp', visibility: 'public', title: 'sample-' + i,
    })) });
  await census(12);
  await save('skills-index.json', { at: new Date().toISOString(), complete: true,
    rows: [{ id: 'clawhub:indexed', source: 'clawhub', name: 'indexed', title: 'indexed' }] });
  const info = await stat(path.join(dir, 'skills-index.json'));
  const stamp = [info.ino, info.ctimeMs, info.mtimeMs, info.size].join(':');
  const at = Date.now();
  const item = { id: 'official:offline', source: 'official', title: 'offline', name: 'offline' };
  await save('market-skill.json', { version: 2, kind: 'skill', account: 'anonymous', stamp, at,
    entries: [['official', { at, items: [item], total: 1 }]],
    page: { items: [item], recommendationCandidates: [], sources: [{ id: 'official', cachedAt: at }],
      index: null, paging: { offset: 0, limit: 20, matched: 1 } } });
  const check = async (get, body) => {
    const result = await json(get, 'skills/market', post(body));
    const row = result.sources.find(entry => entry.id === 'official');
    assert.ok(row.stale && row.error, JSON.stringify(row));
    assert.equal(row.cachedAt, at);
    assert.equal(result.expiresAt, row.failedAt + 60000);
    return result.expiresAt;
  };
  let retry;
  await withWeb(home, async get => {
    const status = async () => (await json(get, 'status?view=panel')).census;
    const initial = await status();
    assert.equal(initial.rows, 12);
    const reading = json(get, 'catalog', post({ limit: 10000 }));
    await delay(100);
    await census(35);
    const next = await status();
    const result = await reading;
    assert.notEqual(initial.stamp, next.stamp);
    assert.equal(result.sources['github-mcp'].items, 35);
    assert.equal(result.githubStamp, next.stamp);
    assert.equal((await json(get, 'catalog', post({ source: 'github-mcp' }))).items.length, 35);
    console.log('PASS MCP 目录读取期间替换索引，当前响应和下一次读取均为 35 条');
    retry = await check(get, { source: 'official', refresh: true });
  }, true);
  await withWeb(home, async get => {
    assert.equal(await check(get, { preferCache: true }), retry);
    retry = await check(get, { refresh: true });
    assert.equal(await check(get, { source: 'official', preferCache: true }), retry);
    assert.equal(await check(get, { preferCache: false }), retry);
  }, true);
  await withWeb(home, async get => {
    assert.equal(await check(get, { preferCache: true }), retry);
    assert.equal(await check(get, { source: 'official' }), retry);
    console.log('PASS 离线刷新失败后切换来源和重启保留原时间、失败原因及重试时间');
    const metrics = async () => (await get('skills/market/metrics', post({ ids: [item.id] }))).status;
    assert.equal(await metrics(), 200);
    const before = await json(get, 'storage');
    assert.ok(before.cache.marketItems > 0);
    const session = () => json(get, 'status?view=market');
    const initial = await session();
    const catalog = await json(get, 'catalog', post({ source: 'github-mcp' }));
    assert.equal(catalog.cacheRevision, initial.catalogRevision);
    const released = await json(get, 'storage/cache', post({ confirm: true }));
    const afterRelease = await session();
    assert.equal(initial.marketEpoch, afterRelease.marketEpoch);
    assert.ok(afterRelease.skillRevision > initial.skillRevision && afterRelease.catalogRevision > initial.catalogRevision);
    assert.equal(released.cache.marketItems, 0);
    assert.equal(await metrics(), 404);
    assert.equal(await check(get, { source: 'official' }), retry);
    assert.equal(await metrics(), 200);
    const cleared = await json(get, 'storage/market-cache', post({ confirm: true }));
    const afterClear = await session();
    assert.equal(initial.marketEpoch, afterClear.marketEpoch);
    assert.ok(afterClear.skillRevision > afterRelease.skillRevision && afterClear.catalogRevision > afterRelease.catalogRevision);
    assert.equal(cleared.cache.marketItems, 0);
    assert.equal(cleared.markets.skill.bytes + cleared.markets.mcp.bytes, 0);
    assert.equal(await metrics(), 404);
    assert.equal((await json(get, 'skills/market', post({ source: 'clawhub' }))).items[0].id, 'clawhub:indexed');
    console.log('PASS 清除缓存后拒绝旧条目，仍可从保留的本地索引重新读取');
    const started = Date.now();
    const reading = json(get, 'skills/market', post({ refresh: true }));
    const retrying = async () => (await json(get, 'events')).events.some(row =>
      row.kind === 'skill-download' && row.action === 'retry' && row.host === 'api.github.com' && Date.parse(row.at) >= started);
    for (let i = 0; i < 60 && !await retrying(); i++) await delay(20);
    assert.ok(await retrying(), '等待官方来源进入离线重试');
    await save('skills-index.json', { at: new Date().toISOString(), complete: true,
      rows: Array.from({ length: 111 }, (_, i) => ({
        id: 'clawhub:updated-' + i, source: 'clawhub', name: 'updated-' + i, title: 'updated-' + i,
      })) });
    const result = await reading;
    const latest = await session();
    assert.notEqual(latest.skillStamp, afterClear.skillStamp);
    assert.equal(result.skillStamp, latest.skillStamp);
    assert.equal(result.cacheRevision, latest.skillRevision);
    assert.equal(result.index.rows, 111);
    const next = await json(get, 'skills/market?preferCache=1');
    assert.equal(next.cached, true);
    assert.equal(next.index.rows, result.index.rows);
    assert.equal(next.paging.matched, result.paging.matched);
    assert.equal(next.skillStamp, result.skillStamp);
    const failed = result.sources.find(row => row.id === 'official');
    assert.ok(failed.error && !failed.stale && !failed.cachedAt);
    retry = failed.failedAt + 60000;
    assert.equal(result.expiresAt, retry);
    assert.equal((await json(get, 'skills/market?source=official')).expiresAt, retry);
    assert.ok((await json(get, 'events')).events.some(row =>
      row.kind === 'market-cache' && row.market === 'skill' && row.action === 'index-retry'));
    console.log('PASS 读取中替换 Skill 索引，当前响应和磁盘首页都使用新索引，首次失败保留重试时间');
  }, true);
  await withWeb(home, async get => {
    const result = await json(get, 'skills/market?source=official');
    assert.equal(result.expiresAt, retry);
    assert.equal(result.sources[0].stale, false);
    assert.equal(result.sources[0].cachedAt, undefined);
    assert.equal((await json(get, 'skills/market?preferCache=1')).index.rows, 111);
    console.log('PASS 首次无样本的 Skill 请求失败后重启仍沿用原重试时间');
  }, true);
}

if (nextVersion === sourceVersion) {
  await verifyMarketConsistency();
  await verifyMarketChanges(fresh.home);
  await verifyLegacyMarketCache();
}
