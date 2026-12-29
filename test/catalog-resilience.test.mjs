import { test } from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readSkillIndexDocument } from '../lib/skill-index.js';
import { createSkillMarket } from '../lib/skill-market.js';
import { createMarketCache, CATALOG_TTL, githubAccountScope } from '../lib/market-cache.js';
import { createCatalogCache } from '../lib/catalog-cache.js';
import { browseCatalog, CATALOG_SOURCES, fetchJson } from '../lib/catalog.js';
import { crawlGithubRepos, indexDocumentOf, mergeIndexRows, needsGithubCrawl, readIndexDocument, resumeGithubWalk } from '../lib/github-index.js';

async function registry(t, count) {
  const rows = Array.from({ length: count }, (_, i) => ({ visibility: 'public', full_name: 'library/mcp-' + i, stargazers_count: 2000 - i }));
  const pages = [];
  const service = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const page = Number(url.searchParams.get('page'));
    pages.push(page);
    if (url.pathname === '/disconnect' && pages.length === 1) return req.socket.destroy();
    if (url.pathname === '/pause') return;
    if (url.pathname === '/denied') res.statusCode = 401;
    if (url.pathname === '/limit') res.statusCode = 429;
    if (url.pathname === '/unavailable') res.statusCode = 503;
    const hi = Number(url.searchParams.get('query')?.split('..')[1]) || Infinity;
    const matches = rows.filter(row => row.stargazers_count <= hi);
    const repos = matches.slice((page - 1) * 100, page * 100);
    if (url.pathname === '/short') repos.pop();
    res.end(JSON.stringify({ totalCount: matches.length, repos }));
  });
  service.listen(0, '127.0.0.1');
  await once(service, 'listening');
  t.after(() => { service.closeAllConnections(); service.close(); });
  const base = 'http://127.0.0.1:' + service.address().port;
  const search = route => ({ query, page, signal, fastRetry }) =>
    fetchJson(base + route + '?' + new URLSearchParams({ query, page }), { signal, fastRetry });
  return { base, pages, search };
}

test('transport retries a disconnected socket once and preserves the response body', async t => {
  const { pages, base } = await registry(t, 1);
  const response = await fetchJson(base + '/disconnect?page=1');
  assert.deepEqual(pages, [1, 1]);
  assert.equal(response.repos[0].full_name, 'library/mcp-0');
});

test('a persisted window resumes from the first unread page and keeps earlier rows', async t => {
  const { search, pages } = await registry(t, 1150);
  const dir = await mkdtemp(path.join(tmpdir(), 'census-'));
  t.after(() => rm(dir, { recursive: true }));
  const file = path.join(dir, 'github-index.json');
  const bases = ['mcp'];
  const options = { bases, search: search('/search'), minIntervalMs: 0 };
  const walk = await crawlGithubRepos({ ...options, maxRequests: 11 });
  assert.equal(walk.complete, false);
  assert.equal(walk.resume.cursor.window, 2);
  assert.equal(walk.resume.cursor.page, 2);
  await writeFile(file, JSON.stringify(indexDocumentOf({ ...walk, queries: bases })));
  const { doc } = await readIndexDocument(file, readFile);
  assert.equal(resumeGithubWalk(doc), null);
  assert.equal(resumeGithubWalk(doc, { bases, now: () => Date.now() + 86_401_000 }), null);
  assert.equal(resumeGithubWalk({ ...doc, resume: { ...doc.resume, cursor: {} } }, { bases }), null);
  const next = await crawlGithubRepos({ ...options, previous: doc });
  assert.equal(next.complete, true);
  assert.equal(next.resume, null);
  assert.deepEqual(pages, [1,2,3,4,5,6,7,8,9,10,1,2]);
  assert.equal(mergeIndexRows(doc.rows, next.rows).length, 1150);
});

test('budget exhaustion between queries retains the next query and old index until completion', async t => {
  const { search } = await registry(t, 3);
  const walk = await crawlGithubRepos({ search: search('/search'), maxRequests: 1 });
  assert.equal(walk.complete, false);
  assert.equal(walk.resume.cursor.base, 1);
  const old = [{ id: 'github:library/old', lastSeen: '2001-01-01T00:00:00Z' }];
  const rows = mergeIndexRows(old, walk.rows, { complete: walk.complete });
  assert.equal(rows.length, 4);
  const previous = indexDocumentOf({ ...walk, rows });
  const now = () => Date.parse(previous.at) + 61_000;
  assert.equal(needsGithubCrawl(previous, { now }), true);
  assert.equal(needsGithubCrawl({ ...previous, paused: true }, { now }), false);
  assert.equal(needsGithubCrawl({ ...previous, paused: true }, { force: true }), true);
  const next = await crawlGithubRepos({ previous, search: search('/search'), maxRequests: 1 });
  assert.equal(next.complete, true);
  assert.equal(mergeIndexRows(rows, next.rows, { complete: next.complete }).length, 3);
});

for (const [route, attempts] of [['/denied', 1], ['/limit', 1], ['/short', 3], ['/unavailable', 3], ['/disconnect', 2]]) {
  test('census request limits and checkpoint for ' + route, async t => {
    const { pages, search } = await registry(t, 2);
    const walk = await crawlGithubRepos({ search: search(route), minIntervalMs: 0, bases: ['mcp'] });
    assert.equal(pages.length, attempts);
    assert.equal(walk.requests, attempts);
    assert.equal(walk.complete, route === '/disconnect');
    if (!walk.complete) assert.equal(walk.resume.cursor.page, 1);
  });
}

test('stopping a census aborts an active HTTP request without another attempt', async t => {
  const { search, pages } = await registry(t, 1);
  const controller = new AbortController();
  const pending = crawlGithubRepos({ search: search('/pause'), signal: controller.signal });
  for (let i = 0; i < 100 && !pages.length; i++) await new Promise(resolve => setTimeout(resolve, 10));
  controller.abort();
  const result = await pending;
  assert.deepEqual(pages, [1]);
  assert.equal(result.partial, '已中止');
  assert.equal(result.resume.cursor.page, 1);
});

test('目录在重启后优先读盘，过期仍能浏览，强制刷新失败保留各源旧数据', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'market-directory-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const events = [];
  const store = () => createMarketCache(dir, 'mcp', event => events.push(event));
  const source = 'custom:sample';
  let requests = 0;
  const service = createServer((req, res) => {
    requests++;
    if (requests > 1) res.writeHead(403);
    res.end(JSON.stringify([{ name: 'Reading', repository: 'https://github.com/example/reading' }]));
  });
  service.listen(0, '127.0.0.1');
  await once(service, 'listening');
  t.after(() => { service.closeAllConnections(); service.close(); });
  const customSources = [{ id: source, url: 'http://127.0.0.1:' + service.address().port }];
  const cache = createCatalogCache({ directoryTtlMs: CATALOG_TTL });
  const first = await browseCatalog({ source, customSources, cache, preferCache: true });
  assert.equal(first.items[0].title, 'Reading');
  const key = source + '||100';
  const disk = store();
  await disk.write(disk.generation, { entries: [[source, cache.sourceResult(key)]] });
  const next = store();
  const restored = (await next.read()).entries[0][1];
  const second = createCatalogCache({ directoryTtlMs: CATALOG_TTL });
  const browse = opts => browseCatalog({ source, customSources, cache: second, ...opts });
  second.storeSourceResult(key, { ...restored, at: Date.now() - 5 * 3600_000 });
  assert.equal((await browse({ preferCache: true })).sources[source].cached, true);
  second.storeSourceResult(key, { ...restored, at: Date.now() - 6 * 3600_000 });
  const preview = await browse({ preferCache: true });
  assert.equal(preview.revalidate, true);
  assert.equal(preview.items[0].title, 'Reading');
  assert.equal(requests, 1);
  const forced = await browse({ preferCache: true, force: true });
  assert.equal(requests, 3, '强制刷新遇到 403 时重试一次');
  assert.equal(forced.items[0].title, 'Reading');
  assert.equal(forced.sources[source].stale, true);
  assert.match(forced.errors[0].message, /403/);
  assert.ok((await next.info()).bytes > 0);
  assert.deepEqual(events.map(row => row.action), ['write', 'read']);
});

test('清除后旧请求不能重新写入缓存，损坏的快照有明确诊断', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'market-clear-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const events = [];
  const disk = createMarketCache(dir, 'skill', event => events.push(event));
  const item = { id: 'official:a', source: 'official' };
  const data = { stamp: 'missing', entries: [], page: { items: [item], sources: [], recommendationCandidates: [item], paging: {} } };
  const revision = disk.generation;
  await disk.write(revision, data);
  const index = path.join(dir, 'skills-index.json');
  await writeFile(index, 'index');
  await disk.clear();
  await disk.write(revision, data);
  assert.equal(await disk.read(), null);
  assert.equal(await readFile(index, 'utf8'), 'index');
  await writeFile(path.join(dir, 'market-skill.json'), '{');
  assert.equal(await disk.read(), null);
  assert.match(disk.error, /读取失败/);
  assert.equal(events.at(-1).reason, 'JSON 无效');
  await disk.write(disk.generation, data);
  assert.equal(disk.error, '');
  assert.deepEqual((await disk.read()).page, data.page);
});

test('手动刷新完成后，先发后至的目录响应不能覆盖条目与 HTTP 验证器', async t => {
  const cache = createCatalogCache();
  const source = 'custom:ordering';
  let first;
  const service = createServer((req, res) => {
    const send = name => {
      res.setHeader('etag', '"' + name + '"');
      res.end(JSON.stringify([{ name }]));
    };
    if (!first) first = () => send('older');
    else send('newer');
  });
  service.listen(0, '127.0.0.1');
  await once(service, 'listening');
  t.after(() => { service.closeAllConnections(); service.close(); });
  const url = 'http://127.0.0.1:' + service.address().port + '/catalog';
  const options = { source, cache, customSources: [{ id: source, url }] };
  const arrived = once(service, 'request');
  const delayed = browseCatalog(options);
  await arrived;
  const fresh = await browseCatalog({ ...options, force: true });
  first();
  assert.equal(fresh.items[0].title, 'newer');
  assert.equal((await delayed).items[0].title, 'newer');
  const latest = await browseCatalog(options);
  assert.equal(latest.sources[source].cached, true);
  assert.equal(latest.items[0].title, 'newer');
  assert.equal(cache.etagFor(url), '"newer"');
  assert.equal(cache.rememberedBody(url)[0].name, 'newer');
});

test('同一账号权限顺序不影响缓存，更换凭据后拒绝在途的 Skill 响应', async t => {
  const credential = randomUUID();
  const identity = (login, scopes) => githubAccountScope({ inUse: true, login, scopes }, credential);
  let account = identity('Reader', ['repo', 'read:user']);
  assert.equal(account, identity('reader', ['read:user', 'repo']));
  assert.notEqual(account, identity('reader', ['read:user']));
  assert.equal(identity('', []), null);
  assert.equal(githubAccountScope({ inUse: false }), 'anonymous');

  const replies = [];
  const service = createServer((req, res) => {
    replies.push(name => res.end(JSON.stringify({ items: [{
      path: name + '/SKILL.md', repository: { full_name: 'catalog/' + name, name },
    }] })));
  });
  service.listen(0, '127.0.0.1');
  await once(service, 'listening');
  t.after(() => { service.closeAllConnections(); service.close(); });
  const base = 'http://127.0.0.1:' + service.address().port;
  const market = createSkillMarket({
    metricsAuthKey: () => account, isGithubAuthenticated: () => true,
    fetchImpl: (url, init) => fetch(base + new URL(url).pathname, init),
  });
  const read = refresh => market.list({ source: 'github', limit: 60, refresh });
  let arrived = once(service, 'request');
  const old = read(false);
  await arrived;
  account = githubAccountScope({ inUse: true, login: 'Reader', scopes: ['repo', 'read:user'] }, randomUUID());
  arrived = once(service, 'request');
  const active = read(false);
  await arrived;
  replies[1]('current');
  await active;
  replies[0]('previous');
  await assert.rejects(old, { status: 409 });
  assert.deepEqual(market.samples()[0][1].items.map(row => row.name), ['current']);

  arrived = once(service, 'request');
  const manual = read(true);
  await arrived;
  const concurrent = read(false);
  replies[2]('latest');
  for (const result of await Promise.all([manual, concurrent])) {
    assert.ok(result.items.some(item => item.name === 'latest'));
    assert.ok(!result.items.some(item => item.name === 'previous'));
  }
  assert.equal(replies.length, 3);
  account = identity('Reader', ['repo', 'read:user']);
  assert.deepEqual(market.samples(), []);
});

test('同一账号和权限下更换凭据时隔离快照，凭据相同时可跨重启复用', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'market-credential-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const status = { inUse: true, login: 'reader', scopes: [] };
  const first = 'Bearer prefix-' + randomUUID() + '-same';
  const second = 'Bearer prefix-' + randomUUID() + '-same';
  const account = githubAccountScope(status, first);
  const legacy = createHash('sha256').update(JSON.stringify(['reader', []])).digest('hex');
  assert.notEqual(account, legacy);
  assert.notEqual(account, githubAccountScope(status, second));
  assert.throws(() => githubAccountScope(status, undefined), /凭据/);
  const events = [];
  const open = () => createMarketCache(dir, 'mcp', event => events.push(event));
  await open().write(0, { account, entries: [] });
  const persisted = await readFile(path.join(dir, 'market-mcp.json'), 'utf8');
  assert.ok(!persisted.includes('prefix-') && !JSON.stringify(events).includes('prefix-'));
  assert.equal((await open().read()).account, githubAccountScope(status, first));
});

async function delayedCatalog(t, failRefresh = false) {
  let release;
  let calls = 0;
  const service = createServer((req, res) => {
    const reply = name => {
      res.setHeader('etag', '"' + name + '"');
      res.end(JSON.stringify([{ name }]));
    };
    if (++calls === 1) release = () => reply('first');
    else if (failRefresh && calls === 2) res.writeHead(404).end();
    else reply('second');
  });
  service.listen(0, '127.0.0.1');
  await once(service, 'listening');
  t.after(() => { service.closeAllConnections(); service.close(); });
  const url = 'http://127.0.0.1:' + service.address().port + '/catalog';
  const source = 'custom:race';
  const cache = createCatalogCache();
  const read = options => browseCatalog({ source, cache, customSources: [{ id: source, url }], ...options });
  return { cache, source, url, read, arrived: once(service, 'request'), release: () => release(), calls: () => calls };
}

test('不同目录容量共用 URL 时，迟到的响应不能覆盖正文和 ETag', async t => {
  const { cache, url, read, arrived, release } = await delayedCatalog(t);
  const older = read({ query: 'first', perSource: 50 });
  await arrived;
  assert.equal((await read({ force: true })).items[0].title, 'second');
  release();
  await older;
  assert.equal(cache.etagFor(url), '"second"');
  assert.equal(cache.rememberedBody(url)[0].name, 'second');
  assert.equal((await read()).items[0].title, 'second');
});

test('普通读取复用正在执行的手动刷新', async t => {
  const { read, arrived, release, calls } = await delayedCatalog(t);
  const manual = read({ force: true });
  await arrived;
  const ordinary = read();
  release();
  for (const result of await Promise.all([manual, ordinary])) assert.equal(result.items[0].title, 'first');
  assert.equal(calls(), 1);
});

test('刷新失败后，迟到的旧请求保留失效状态、原时间和错误原因，恢复后清除错误', async t => {
  const { source, cache, read, arrived, release } = await delayedCatalog(t, true);
  const key = source + '||100';
  cache.storeSourceResult(key, { at: 1, items: [{ id: 'known', title: 'known', source }] });
  const older = read();
  await arrived;
  const refresh = await read({ force: true });
  release();
  for (const result of [refresh, await older, await read({ preferCache: true })]) {
    assert.equal(result.items[0].title, 'known');
    assert.equal(result.sources[source].stale, true);
    assert.equal(result.sources[source].at, new Date(1).toISOString());
    assert.match(result.errors[0].message, /HTTP 404/);
  }
  assert.equal(cache.sourceResult(key), undefined);
  const recovered = await read();
  assert.equal(recovered.items[0].title, 'second');
  assert.equal(recovered.sources[source].stale, false);
  assert.equal(cache.sourceResult(key).error, undefined);
});

test('旧索引移除无法确认公开的 GitHub 条目并重置断点，保留其他来源与原始文件', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'public-index-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const kind of ['mcp','skill']) {
    const file = path.join(dir, kind + '.json');
    const source = kind === 'skill' ? 'github' : 'github-mcp';
    const rows = [undefined, 'private', 'internal', 'public'].map((visibility, i) =>
      ({ id: 'github:fixture/' + i, source, visibility }));
    if (kind === 'skill') rows.push({ id: 'skillhub:keep', source: 'skillhub' });
    const text = JSON.stringify({ rows, complete: false, resume: { cursor: {} }, cursors: { github: { done: true, page: 9 } } });
    await writeFile(file, text);
    const { doc, damaged, excluded } = await (kind === 'skill' ? readSkillIndexDocument : readIndexDocument)(file, readFile);
    assert.equal(damaged, null);
    assert.equal(excluded, 3);
    assert.deepEqual(doc.rows.map(row => row.id).sort(), rows.slice(3).map(row => row.id).sort());
    assert.match(doc.partial, /已排除 3/);
    assert.equal(doc.complete, false);
    assert.equal(doc.resume, undefined);
    if (kind === 'skill') assert.equal(doc.cursors.github.page, 0);
    assert.equal(await readFile(file, 'utf8'), text);
  }
});

for (const version of [1, 2]) {
  test('清理 Smithery 缓存并保留其他来源、时间和账号，快照版本 ' + version, async t => {
    const dir = await mkdtemp(path.join(tmpdir(), 'retired-source-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'market-mcp.json');
    const at = Date.now() - 3600000;
    const keep = { source: 'awesome-remote', id: 'keep', install: { url: 'https://vendor.example/mcp' } };
    const old = { source: 'awesome-remote', id: 'proxy', install: { url: 'https://vendor.run.tools' } };
    const entries = [['smithery', { at, items: [{ source: 'smithery', id: 'smithery:foo' }], error: 'ECONNRESET' }],
      ['awesome-remote', { at, items: [keep, old] }]];
    await writeFile(file, JSON.stringify({ kind: 'mcp', version, account: 'test', scope: 'scope', at, total: 3, entries }));
    const events = [];
    const open = () => createMarketCache(dir, 'mcp', event => events.push(event)).read();
    const saved = await open();
    assert.equal(saved.total, undefined);
    assert.equal(saved.at, at);
    assert.equal(saved.account, 'test');
    assert.equal(saved.scope, 'scope');
    assert.deepEqual(saved.entries, [['awesome-remote', { at, items: [keep] }]]);
    const onDisk = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(onDisk.version, 2);
    assert.deepEqual(onDisk.entries, saved.entries);
    assert.equal(onDisk.total, undefined);
    assert.deepEqual(await open(), onDisk);
    assert.deepEqual(events.filter(e => e.action === 'retired-source').map(e => e.removed), [2]);
  });
}

test('旧版目录快照迁移后保留独立来源，首次预览直接合并本地公开普查记录', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'public-migration-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const events = [];
  const at = Date.now();
  const registry = { id: 'official:keep', source: 'official-registry', title: 'keep' };
  const hidden = { id: 'github:old/hidden', source: 'github-mcp', title: 'hidden' };
  const visible = { id: 'github:new/visible', source: 'github-mcp', title: 'visible', visibility: 'public' };
  const entries = [registry, hidden].map(item => [item.source, { items: [item], at }]);
  await writeFile(path.join(dir, 'market-mcp.json'), JSON.stringify({ version: 1, kind: 'mcp', entries, at, total: 2 }));
  await writeFile(path.join(dir, 'market-skill.json'), JSON.stringify({ version: 1, kind: 'skill', entries: [], at,
    page: { items: [hidden], recommendationCandidates: [hidden], sources: [], paging: {} }, stamp: 'old' }));
  const read = kind => createMarketCache(dir, kind, event => events.push(event)).read();
  assert.equal(await read('skill'), null);
  const saved = await read('mcp');
  assert.equal(saved.total, undefined);
  assert.deepEqual(saved.entries, entries.slice(0, 1));
  assert.deepEqual(events.map(event => event.action), ['invalidate', 'invalidate']);
  const cache = createCatalogCache();
  for (const [source, row] of saved.entries) cache.storeSourceResult(source + '||100', row);
  const result = await browseCatalog({ cache, preferCache: true, githubIndex: { rows: [visible] } });
  assert.deepEqual(result.items.map(item => item.id).sort(), [visible.id, registry.id]);
  assert.equal(result.revalidate, true);
});

test('刷新失败后重启仍保留最近一次错误，不将未到期的旧条目标为最新', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'persist-failure-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { source, cache, read, arrived, release } = await delayedCatalog(t, true);
  const key = source + '||100';
  const first = read();
  await arrived;
  release();
  await first;
  const at = cache.sourceResult(key).at;
  const failed = await read({ force: true });
  assert.equal(failed.sources[source].stale, true);
  const disk = createMarketCache(dir, 'mcp', () => {});
  await disk.write(disk.generation, { entries: [[source, cache.sourceResult(key, { fresh: false })]] });
  const restored = createCatalogCache();
  restored.storeSourceResult(key, (await disk.read()).entries[0][1]);
  const result = await browseCatalog({ source, cache: restored, preferCache: true });
  assert.equal(result.sources[source].at, new Date(at).toISOString());
  assert.equal(result.sources[source].stale, true);
  assert.match(result.errors[0].message, /404/);
  assert.ok(result.revalidate);
});

test('后台刷新被阻塞时，预览先返回已有条目，后续读取复用刷新', async t => {
  for (const at of [1, Date.now()]) {
    const { source, cache, read, arrived, release, calls } = await delayedCatalog(t);
    cache.storeSourceResult(source + '||100', { at, items: [{ source, id: 'cached', title: 'cached' }] });
    const fresh = at !== 1;
    const background = read({ force: fresh });
    await arrived;
    const waiting = read();
    const preview = read({ preferCache: true });
    let timer;
    try {
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('预览在等待网络响应')), 750);
      });
      const result = await Promise.race([preview, deadline]);
      assert.equal(result.items[0].title, 'cached');
      assert.equal(result.sources[source].cached, true);
      assert.equal(result.sources[source].stale, !fresh);
      assert.equal(result.revalidate, true);
    } finally {
      clearTimeout(timer);
      release();
      await Promise.all([background, waiting, preview]);
    }
    assert.equal((await waiting).items[0].title, 'first');
    assert.equal((await read({ preferCache: true })).items[0].title, 'first');
    assert.equal(calls(), 1);
  }
});

test('目录刷新后迟到的搜索和重复搜索都使用新数据', async t => {
  const { read, arrived, release, calls } = await delayedCatalog(t);
  const search = read({ query: 'first' });
  await arrived;
  try {
    assert.equal((await read({ force: true })).items[0].title, 'second');
  } finally {
    release();
  }
  assert.deepEqual((await search).items, []);
  assert.deepEqual((await read({ query: 'first' })).items, []);
  assert.equal((await read({ query: 'second' })).items[0].title, 'second');
  assert.equal(calls(), 2);
});

test('已完成的本地搜索在目录更新后不再命中旧列表', async t => {
  const { read, arrived, release, calls } = await delayedCatalog(t);
  const initial = read({ query: 'first' });
  await arrived;
  release();
  assert.equal((await initial).items[0].title, 'first');
  assert.equal((await read({ force: true })).items[0].title, 'second');
  assert.deepEqual((await read({ query: 'first' })).items, []);
  assert.equal((await read({ query: 'second' })).items[0].title, 'second');
  assert.equal(calls(), 2);
});

test('首屏裁剪不改变完整目录的去重总数和各来源计数', async () => {
  const cache = createCatalogCache();
  const sampleSize = 220;
  for (const source of CATALOG_SOURCES) {
    if (source === 'github-mcp') continue;
    const items = Array.from({ length: sampleSize }, (_, i) => ({ id: source + ':' + i, title: source + i, source }));
    items[199].repository = 'https://github.com/Test/Common.git';
    items[198].repository = 'https://github.com/test/common';
    cache.storeSourceResult(source + '||100', { items });
  }
  const rows = Array.from({ length: 120 }, (_, i) => ({
    source: 'github-mcp', visibility: 'public', title: 'project-' + i, id: 'github:test/repo-' + i,
  }));
  rows[119].repository = 'https://github.com/test/common';
  const options = { cache, githubIndex: { rows }, preferCache: true, limit: 10000 };
  const preview = await browseCatalog({ ...options, previewIds: ['github:test/repo-105'] });
  const full = await browseCatalog(options);
  assert.ok(preview.firstScreen && preview.items.length < full.items.length);
  assert.ok(preview.items.some(item => item.id === 'github:test/repo-105'));
  assert.equal(full.total, (CATALOG_SOURCES.length - 1) * (sampleSize - 2) + rows.length);
  assert.equal(preview.total, full.total);
  assert.equal(preview.deduped, full.deduped);
  assert.deepEqual(preview.mergedCounts, full.mergedCounts);
  for (const id of CATALOG_SOURCES) assert.equal(preview.sources[id].merged, full.sources[id].merged);
});

test('旧 Skill 快照离线迁移保留独立来源，清除旧 GitHub 列表、推荐和统计', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'skill-migration-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const events = [];
  const at = Date.now() - 7200000;
  const file = path.join(dir, 'market-skill.json');
  const item = source => ({ source, id: source + ':demo', name: 'demo', title: 'demo' });
  const github = { ...item('github'), id: 'github:private/hidden' };
  const claw = item('clawhub'), hub = item('skillhub'), official = item('official');
  const entries = [['github', { at, items: [github] }], ['clawhub', { at, items: [claw, github], limit: 60 }]];
  const page = { items: [github, claw, official], recommendationCandidates: [github, claw, hub],
    sources: [{ id: 'github', count: 1, error: 'private/hidden' }], index: { rows: 50 }, paging: { matched: 50 } };
  const account = githubAccountScope({ inUse: true, login: 'review', scopes: [] }, randomUUID());
  await writeFile(file, JSON.stringify({ version: 1, kind: 'skill', entries, page, at, stamp: 'missing', authenticated: true }));
  const read = () => createMarketCache(dir, 'skill', e => events.push(e)).read({ account });
  const saved = await read();
  assert.ok(saved);
  assert.equal(saved.account, account);
  assert.equal(saved.at, at);
  assert.equal(saved.page.index, null);
  assert.equal(saved.page.paging.matched, 3);
  assert.ok(saved.revalidate);
  assert.deepEqual(new Set(saved.entries.map(([id]) => id)), new Set(['clawhub', 'official', 'skillhub']));
  const market = createSkillMarket();
  market.restoreSamples(saved.entries);
  const restored = new Map(market.samples());
  for (const row of [claw, hub, official]) {
    assert.deepEqual(restored.get(row.source).items, [row]);
    assert.equal(restored.get(row.source).at, at);
  }
  assert.ok(!restored.has('github'));
  const persisted = await readFile(file, 'utf8');
  assert.doesNotMatch(persisted, /private\/hidden/);
  assert.equal(JSON.parse(persisted).version, 2);
  assert.deepEqual(await read(), JSON.parse(persisted));
  assert.equal(events.filter(e => e.action === 'migrate').length, 1);
});

test('旧 Skill 快照保留原账号和样本时间，拒绝来源与 ID 不一致的条目', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'skill-scope-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const at = Date.now();
  const item = { source: 'clawhub', id: 'clawhub:one' };
  const items = [item, { source: 'clawhub', id: 'github:private/hidden' }, { source: 'unknown', id: 'unknown:one' }];
  const account = githubAccountScope({ inUse: true, login: 'previous', scopes: [] }, randomUUID());
  const page = { items, recommendationCandidates: items, sources: [], paging: {} };
  const entries = [['clawhub', { at: at - 90000, items: [...items, { source: 'official', id: 'official:stray' }] }]];
  await writeFile(path.join(dir, 'market-skill.json'), JSON.stringify({
    version: 1, kind: 'skill', account, at, stamp: 'missing', page, entries,
  }));
  const cache = createMarketCache(dir, 'skill', event => assert.ok(!event.error, event.error));
  const saved = await cache.read({ account: 'anonymous' });
  assert.equal(saved.account, account);
  assert.equal(saved.entries[0][1].at, at - 90000);
  assert.deepEqual(saved.entries[0][1].items, [item]);
  assert.deepEqual(saved.page.items, [item]);
  assert.deepEqual(saved.page.recommendationCandidates, [item]);
});

test('首次读取 Skill 失败也保留重试时间，按查询隔离，手动刷新和清除缓存允许重试', async t => {
  let requests = 0;
  let available = false;
  const service = createServer((req, res) => {
    requests++;
    if (!available) return res.writeHead(503).end('offline');
    res.end(JSON.stringify({ items: [] }));
  });
  service.listen(0, '127.0.0.1');
  await once(service, 'listening');
  t.after(() => { service.closeAllConnections(); service.close(); });
  const origin = 'http://127.0.0.1:' + service.address().port;
  const open = () => createSkillMarket({ fetchImpl: (url, init) => fetch(origin + new URL(url).pathname, init) });
  const source = 'clawhub';
  const market = open();
  const failed = (await market.list({ source })).sources[0];
  assert.match(failed.error, /503/);
  assert.equal(failed.stale, false);
  assert.equal(failed.cachedAt, undefined);
  assert.deepEqual((await market.list({ source })).sources[0], failed);
  assert.equal(requests, 1);
  for (const query of ['one', 'two', 'one']) await market.list({ source, query });
  assert.equal(requests, 3);
  const entries = JSON.parse(JSON.stringify(market.samples()));
  assert.equal(entries.length, 1);
  const restarted = open();
  restarted.restoreSamples(entries);
  assert.deepEqual((await restarted.list({ source })).sources[0], failed);
  assert.equal(requests, 3);
  restarted.clearCache();
  await restarted.list({ source });
  assert.equal(requests, 4);
  available = true;
  assert.equal((await restarted.list({ source, refresh: true })).sources[0].error, null);
  assert.equal((await restarted.list({ source })).sources[0].error, null);
  assert.equal(requests, 5);
  entries[0][1].failedAt = Date.now() - 61000;
  const expired = open();
  expired.restoreSamples(entries);
  assert.equal((await expired.list({ source })).sources[0].error, null);
  assert.equal(requests, 6);
});

test('Skill 刷新失败后保留样本和错误，重启及普通读取不推迟重试，成功后清除错误', async t => {
  let available = false;
  let requests = 0;
  const service = createServer((req, res) => {
    requests++;
    if (!available) return res.writeHead(503).end('offline');
    if (req.url.endsWith('SKILL.md')) return res.end('---\nname: recovered\n---\n');
    res.end(JSON.stringify([{ type: 'dir', name: 'recovered' }]));
  });
  service.listen(0, '127.0.0.1');
  await once(service, 'listening');
  t.after(() => { service.closeAllConnections(); service.close(); });
  const origin = 'http://127.0.0.1:' + service.address().port;
  const open = () => createSkillMarket({ fetchImpl: (url, init) => fetch(origin + new URL(url).pathname, init) });
  const source = 'official';
  const at = Date.now() - 5000;
  const market = open();
  const item = { id: 'official:old', source, name: 'old', title: 'old' };
  market.restoreSamples([[source, { at, items: [item] }]]);
  const failed = (await market.list({ source, refresh: true })).sources[0];
  assert.ok(failed.stale && /503/.test(failed.error));
  assert.equal(failed.cachedAt, at);
  const read = await market.list({ source, query: 'old' });
  assert.deepEqual(read.items, [item]);
  assert.deepEqual(read.sources[0], failed);
  assert.ok(Number.isSafeInteger(failed.failedAt));
  const restarted = open();
  restarted.restoreSamples(JSON.parse(JSON.stringify(market.samples())));
  assert.deepEqual((await restarted.list({ source })).sources[0], failed);
  assert.equal(requests, 1);
  available = true;
  const restored = await restarted.list({ source, refresh: true });
  assert.equal(restored.items[0].id, 'official:recovered');
  assert.equal(restored.sources[0].error, null);
  assert.equal(restarted.samples()[0][1].failedAt, undefined);
  const elapsed = open();
  const expired = market.samples();
  expired[0][1].at = Date.now() - 120000;
  expired[0][1].failedAt = Date.now() - 61000;
  elapsed.restoreSamples(expired);
  assert.equal((await elapsed.list({ source })).items[0].id, 'official:recovered');
  assert.equal(requests, 5);
});
