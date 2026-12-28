import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { browseCatalog, githubItemOf, searchGithubRepos } from '../lib/catalog.js';
import { createSkillMarket, featuredGithubSkill } from '../lib/skill-market.js';
import {
  createSkillQuery, walkSkillIndex, skillIndexDocumentOf, readSkillIndexDocument, mergeSkillRows,
  normalizeCursors, limitsForModes, completedSkillSources, cursorsForWalk, normalizeModes,
} from '../lib/skill-index.js';

async function repositoryService(t, stars) {
  const queries = [];
  const rows = stars.map((stargazers_count, i) => ({
    visibility: 'public', full_name: 'publisher/repo-' + i, stargazers_count,
    created_at: new Date(Date.UTC(2024, 5, 12, 0, 0, i)).toISOString(),
  }));
  const server = createServer((req, res) => {
    const params = new URL(req.url, 'http://localhost').searchParams;
    const query = params.get('q');
    queries.push(query);
    const n = Number(params.get('per_page'));
    const start = (Number(params.get('page')) - 1) * n;
    const bounds = query.match(/stars:(\S+)/)[1];
    const [min, max] = bounds.replace('>=', '').split('..').map(Number);
    const dates = query.match(/created:(\S+)/)?.[1].split('..').map(Date.parse);
    const ceiling = max ?? (bounds.startsWith('>=') ? Infinity : min);
    const matches = rows.filter(r => {
      const time = Date.parse(r.created_at);
      return r.stargazers_count >= min && r.stargazers_count <= ceiling && (!dates || (dates[0] <= time && time <= dates[1]));
    });
    res.end(JSON.stringify({ total_count: matches.length, items: matches.slice(start, start + n) }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const options = {
    fetch: (url, init) => fetch(base + new URL(url).search, init),
    slices: { github: { target: 200, minStars: 0, pageSize: 3, pagesPerWindow: 2, pacingMs: 0, maxWindows: 50 } },
    cursors: { skillhub: { done: true }, clawhub: { done: true } },
  };
  return { queries, options, rows };
}

test('同星仓库经时间分段、磁盘续传后覆盖全部时间边界及更低星数', async t => {
  const stars = [90, ...Array(21).fill(8), 7, 6, ...Array(15).fill(0)];
  const { options, queries, rows } = await repositoryService(t, stars);
  const dir = await mkdtemp(path.join(tmpdir(), 'coverage-'));
  t.after(() => rm(dir, { recursive: true }));
  const file = path.join(dir, 'skills-index.json');
  let doc = { cursors: options.cursors, rows: [] };
  let resumed = false;
  for (let i = 0; i < 20; i++) {
    const walk = await walkSkillIndex({ ...options, previous: doc.rows, cursors: doc.cursors, maxRequests: 5 });
    assert.deepEqual(walk.truncations, []);
    const merged = mergeSkillRows(doc.rows, walk.rows);
    await writeFile(file, JSON.stringify(skillIndexDocumentOf({ ...walk, rows: merged, minStars: 0 })));
    const saved = await readSkillIndexDocument(file, readFile);
    assert.equal(saved.damaged, null);
    doc = saved.doc;
    if (doc.complete) break;
    assert.match(doc.partial, /请求预算/);
    if (doc.cursors.github.ranges) resumed = true;
  }
  assert.ok(resumed && doc.complete);
  assert.ok(queries.every(q => q.includes('is:public')));
  assert.ok(doc.rows.every(row => row.visibility === 'public'));
  assert.ok(queries.some(q => q.includes('stars:8 created:')));
  assert.ok(queries.some(q => q.includes('stars:0 created:')));
  assert.deepEqual(doc.rows.map(r => r.id).sort(), rows.map(r => 'github:' + r.full_name).sort());
});

test('缓存命中整页时仍查询边界星数，重叠日期游标不能恢复', async t => {
  const { options, queries, rows } = await repositoryService(t, [90,70,50,40,30,20,20,10,0]);
  const previous = rows.slice(0,6).map(row => ({ source: 'github', id: 'github:' + row.full_name }));
  const walk = await walkSkillIndex({ ...options, previous });
  assert.ok(queries.some(q => q.endsWith('stars:0..20')));
  assert.equal(mergeSkillRows(previous, walk.rows).length, 9);
  assert.equal(walk.truncations.length, 0);
  assert.throws(() => normalizeCursors({ github: { hi: 8, ranges: [[1,3],[3,6]] } }), /重叠/);
  const reset = cursorsForWalk({ github: { hi: 8, ranges: [[1,3]], gaps: ['old'] } }, {}, normalizeModes({ github: 'full' }));
  assert.equal(reset.github.ranges, undefined);
  assert.equal(reset.github.gaps, undefined);
});

test('达到安全上限时禁止清除历史记录，大型索引允许加入新来源', async t => {
  const { options } = await repositoryService(t, [8,7,6,5,4,3,2]);
  options.slices.github.target = 3;
  const walk = await walkSkillIndex(options);
  assert.match(walk.truncations[0].reason, /上限/);
  assert.deepEqual(completedSkillSources(walk, { github:'full' }), []);
  assert.ok(limitsForModes({}, 214747).maxRows > 214747);
});

test('本地 MCP 列表支持第 800 项之后的仓库和仓库地址搜索', async () => {
  const rows = Array.from({ length: 915 }, (_, i) => githubItemOf({ full_name: 'publisher/tool-' + i }));
  const options = { source: 'census', limit: 10000, githubIndex: { rows } };
  assert.equal((await browseCatalog(options)).items.length, rows.length);
  for (const query of ['publisher/tool-914', 'https://github.com/Publisher/Tool-914.git', 'https://github.com/publisher/tool-914/tree/main']) {
    const { items } = await browseCatalog({ ...options, query });
    assert.deepEqual(items.map(row => row.id), ['github:publisher/tool-914']);
  }
});

test('精选目录按提交固定，仓库占位项与已收录的子目录不重复', async () => {
  const groups = JSON.parse(await readFile(new URL('../lib/featured-skills.json', import.meta.url)));
  for (const repo of ['cloudflare/skills','getsentry/skills','microsoft/skills','vercel-labs/skills','resend/resend-skills']) {
    const { root, ref, skills } = groups.find(g => g.repo === repo);
    assert.match(ref, /^[a-f0-9]{40}$/);
    assert.ok(skills.length);
    const query = createSkillQuery(['', root + '/' + skills[0].name].map(dir => ({
      source: 'github', id: 'github:' + repo + ':' + dir, install: { repo, dir },
    })), createSkillMarket({}));
    const result = query([], { query: 'https://github.com/' + repo, source: 'github', limit: 200 });
    assert.equal(result.matched, skills.length);
    for (const item of result.items) {
      const found = featuredGithubSkill(item.id);
      assert.equal(found.install.ref, ref);
      assert.equal(found.pageUrl, 'https://github.com/' + repo + '/tree/' + ref + '/' + found.install.dir);
    }
  }
});

test('精确名称搜索优先展示已核验目录，显式热门排序与来源筛选保持有效', () => {
  const mirrors = Array.from({ length: 27 }, (_, i) => ({
    source: 'skillhub', id: 'skillhub:mirror-' + i, name: 'find-skills-' + i, downloads: 10000 + i,
  }));
  const query = createSkillQuery(mirrors, createSkillMarket({}));
  const options = { query: 'FIND-SKILLS', limit: 1 };
  const first = query([], options);
  assert.equal(first.items[0].id, 'github:vercel-labs/skills:skills/find-skills');
  assert.equal(query([], { ...options, sort: 'popular' }).items[0].id, 'skillhub:mirror-26');
  assert.equal(query([], { ...options, source: 'skillhub' }).matched, 27);
});

test('共享索引遇到未公开的 GitHub 响应时拒绝整页并说明原因', async t => {
  const { rows, queries, options } = await repositoryService(t, [50, 40]);
  for (const visibility of ['private', 'internal', undefined]) {
    rows[1].visibility = visibility;
    const walk = await walkSkillIndex(options);
    assert.equal(walk.rows.length, 0);
    assert.match(walk.partial, /非公开仓库/);
    await assert.rejects(searchGithubRepos({ query: 'topic:mcp-server stars:>=0', fetchImpl: options.fetch }), /非公开仓库/);
  }
  assert.ok(queries.every(q => q.includes('is:public')));
});
