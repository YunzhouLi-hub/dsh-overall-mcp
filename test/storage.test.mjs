import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createStorage, rotateSkillBackup } from '../lib/storage.js';
import { createCatalogCache } from '../lib/catalog-cache.js';
import { createSkillMarket } from '../lib/skill-market.js';

const index = 'skills-index.json';
const old = year => index + '.bak-' + year + '-01-01T00-00-00-000Z';
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'overall-storage-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = name => path.join(dir, name);
  const add = async name => {
    await fs.writeFile(file(name), name);
    await fs.utimes(file(name), 1600000000, 1600000000);
  };
  for (const name of [index, old(2020), old(2021), old(2022)]) await add(name);
  const roots = [{ label: '插件', dir: file('skills') }];
  const storage = createStorage({ dir, roots, trashRoot: file('trash') });
  const plan = async () => {
    const report = await storage.inspect();
    return { confirm: true, plan: report.plan, ids: report.items.filter(row => row.id).map(row => row.id) };
  };
  return { ...storage, file, plan, add };
}

test('手动清理只处理勾选的过期备份，保护最近副本、回收站、回滚链与非索引文件', async t => {
  const { inspect, file, clean, plan, add } = await fixture(t);
  for (const name of ['registry.json.bak-20261015-1611', index + '.bak', index + '.corrupt-test', old(2019) + '.tmp']) await add(name);
  await fs.writeFile(file(old(2018)), 'recent');
  for (const name of ['skills/.overall-mcp-backup-test', 'trash/nested', 'skills/active']) {
    await fs.mkdir(file(name), { recursive: true });
    await fs.writeFile(file(name + '/file'), '123');
  }
  const report = await inspect();
  assert.deepEqual(report.protectedRows.map(row => row.bytes), [3, 3]);
  assert.deepEqual(report.items.filter(row => row.id).map(row => row.name), [old(2021), old(2020)]);
  const request = await plan();
  request.ids.pop();
  const before = await fs.readdir(file('.'));
  assert.deepEqual((await clean(request)).items, [{ name: old(2021), bytes: old(2021).length }]);
  assert.deepEqual(await fs.readdir(file('.')), before.filter(name => name !== old(2021)));
  await assert.rejects(clean(request), { status: 409 });
});

test('拒绝未确认操作、路径、重复选择、无效计划和并发请求', async t => {
  const { clean, plan } = await fixture(t);
  const request = await plan();
  for (const patch of [{ confirm: false }, { ids: [] }, { ids: ['../config'] }, { path: index }, { ids: request.ids.concat(request.ids) }]) {
    await assert.rejects(clean({ ...request, ...patch }), { status: 400 });
  }
  await assert.rejects(clean({ ...request, plan: 'expired' }), { status: 409 });
  const other = await plan();
  const running = clean(request);
  await assert.rejects(clean(other), { status: 409 });
  assert.equal((await running).items.length, 2);
});

test('预览后任一文件发生变化，整批停止且不删除其他备份', async t => {
  const { file, clean, plan } = await fixture(t);
  const request = await plan();
  await fs.appendFile(file(old(2020)), 'edited');
  await assert.rejects(clean(request), { status: 409 });
  assert.equal(await fs.readFile(file(old(2021)), 'utf8'), old(2021));
});

test('最新备份消失后重新判断保留范围，当前索引缺失时禁止清理', async t => {
  const { file, clean, plan } = await fixture(t);
  const request = await plan();
  await fs.unlink(file(old(2022)));
  await assert.rejects(clean(request), { status: 409 });
  await fs.unlink(file(index));
  assert.deepEqual((await plan()).ids, []);
});

test('不跟随目录链接，不清理硬链接或日期无效的备份', async t => {
  const { file, inspect, add } = await fixture(t);
  await fs.link(file(old(2020)), file('extra'));
  await fs.symlink(file('.'), file(old(2019)), 'junction');
  await fs.symlink(file('.'), file('trash'), 'junction');
  await add(old(2018).replace('01-01', '02-31'));
  const report = await inspect();
  assert.deepEqual(report.items.filter(row => row.id).map(row => row.name), [old(2021)]);
  assert.equal(report.items.filter(row => row.issue).length, 3);
  assert.match(report.protectedRows[0].issue, /链接/);
});

test('轮换仅保留单个固定备份，中断后继续收录保留已有备份并拒绝异常目标', async t => {
  const { file } = await fixture(t);
  const live = file(index);
  const backup = live + '.bak';
  assert.equal(await rotateSkillBackup(live, false), true);
  await fs.writeFile(live, 'partial');
  assert.equal(await rotateSkillBackup(live, true), false);
  assert.equal(await fs.readFile(backup, 'utf8'), index);
  await fs.writeFile(live, 'complete');
  assert.equal(await rotateSkillBackup(live, false), true);
  assert.equal(await fs.readFile(backup, 'utf8'), 'complete');
  await fs.link(backup, file('held'));
  await assert.rejects(rotateSkillBackup(live, false), { status: 409 });
  assert.equal((await fs.readdir(file('.'))).length, 6);
});

test('市场缓存有数量上限，释放后重新计算 Skill 排序', () => {
  const cache = createCatalogCache();
  for (let i = 0; i < 120; i++) cache.storeSourceResult('q' + i, { items: [i] });
  assert.equal(cache.stats().sources, 64);
  assert.equal(cache.sourceResult('q0', { fresh: false }), undefined);
  assert.deepEqual(cache.sourceResult('q119').items, [119]);
  const market = createSkillMarket();
  const revision = market.metricsRevision;
  market.clearCache();
  assert.equal(market.cacheSize(), 0);
  assert.ok(market.metricsRevision > revision);
});
