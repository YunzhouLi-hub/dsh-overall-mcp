import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createSkillTrash } from '../lib/skill-trash.js';
import { readSkills, moveToTrash, SKILL_ICON_METADATA } from '../lib/skills.js';

async function fixture(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'skill-recovery-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const roots = ['plugin', 'codex'].map(id => ({ id, label: id, dir: path.join(base, id) }));
  const trashRoot = path.join(base, 'trash');
  const marketId = 'github:example/demo:tools/design';
  for (const root of roots) {
    const dir = path.join(root.dir, 'design');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, 'SKILL.md'), '---\nname: design\n---\n');
    await fs.writeFile(path.join(dir, SKILL_ICON_METADATA), JSON.stringify({ marketId }));
    await fs.writeFile(path.join(dir, 'custom.txt'), root.id);
  }
  const scan = await readSkills({ roots });
  const copy = scan.copies[0];
  const remove = () => moveToTrash({ skill: copy, trashRoot, stamp: '2026-12-22-10-11-12' });
  return { roots, scan, copy, remove, trashRoot, marketId, trash: createSkillTrash({ roots, trashRoot }) };
}

test('来源筛选可定位折叠副本，单项扫描与完整扫描的标识一致', async t => {
  const { roots, scan, copy } = await fixture(t);
  assert.equal(scan.skills.length, 1);
  assert.equal(copy.copyOf, scan.skills[0].id);
  assert.equal(copy.id, 'codex:design');
  assert.equal(scan.roots[1].found, 1);
  const readOne = () => readSkills({ roots, selectedId: copy.id, inventoryOnly: true });
  const item = (await readOne()).skills[0];
  assert.equal(item.registrationId, copy.registrationId);
  await fs.appendFile(path.join(item.dir, 'SKILL.md'), 'changed');
  assert.notEqual((await readOne()).skills[0].registrationId, copy.registrationId);
});

test('移除副本并重启后从旧格式的回收目录恢复，保留两个目录的不同文件', async t => {
  const { roots, scan, copy, remove, trashRoot, trash } = await fixture(t);
  assert.deepEqual(await trash.list(), []);
  const moved = await remove();
  assert.ok(moved.ok);
  const reopened = createSkillTrash({ roots, trashRoot });
  const [row] = await reopened.list();
  assert.equal(row.dir, copy.dir);
  assert.equal(row.removedAt, '2026-12-22T10:11:12.000Z');
  assert.equal(row.files, 3);
  const result = await reopened.restore(row.id, async (plan, operation) => {
    assert.equal(plan.skillId, copy.id);
    return operation();
  });
  assert.equal(result.dir, copy.dir);
  assert.deepEqual(await reopened.list(), []);
  assert.equal(await fs.readFile(path.join(copy.dir, 'custom.txt'), 'utf8'), 'codex');
  assert.equal(await fs.readFile(path.join(scan.skills[0].dir, 'custom.txt'), 'utf8'), 'plugin');
  assert.equal((await readSkills({ roots })).copies[0].registrationId, copy.registrationId);
  await assert.rejects(reopened.restore(row.id), { status: 409 });
});

test('目标路径在确认前被占用时拒绝覆盖，保留回收项与现有文件', async t => {
  const { copy, remove, trash } = await fixture(t);
  const { dest } = await remove();
  const [row] = await trash.list();
  await fs.mkdir(copy.dir);
  await fs.writeFile(path.join(copy.dir, 'new.txt'), 'keep');
  await assert.rejects(trash.restore(row.id, (_, move) => move()), /占用/);
  assert.match((await trash.list())[0].reason, /占用/);
  assert.equal(await fs.readFile(path.join(copy.dir, 'new.txt'), 'utf8'), 'keep');
  assert.equal(await fs.readFile(path.join(dest, 'custom.txt'), 'utf8'), 'codex');
});

test('恢复前重新检查回收内容与标识，拒绝未列出的记录', async t => {
  const { trash, remove } = await fixture(t);
  const { dest } = await remove();
  const [row] = await trash.list();
  await fs.writeFile(path.join(dest, 'custom.txt'), 'edited');
  await assert.rejects(trash.restore(row.id, (_, move) => move()), /内容已变化/);
  await assert.rejects(trash.restore('../another'), { status: 409 });
  assert.notEqual((await trash.list())[0].id, row.id);
});

test('相同市场标识已重新安装到别名路径时拒绝重复恢复', async t => {
  const { roots, trash, remove, marketId } = await fixture(t);
  await remove();
  const [row] = await trash.list();
  const dir = path.join(roots[1].dir, 'another');
  await fs.mkdir(dir);
  await fs.writeFile(path.join(dir, 'SKILL.md'), '---\nname: changed\n---\n');
  await fs.writeFile(path.join(dir, SKILL_ICON_METADATA), JSON.stringify({ marketId }));
  await assert.rejects(trash.restore(row.id, (_, move) => move()), /已安装/);
});

test('回收站单独标记来源未知、缺少清单或包含链接的条目', async t => {
  const { trash, remove, roots } = await fixture(t);
  const { dest } = await remove();
  const parent = path.dirname(dest);
  await fs.mkdir(path.join(parent, 'unknown-demo'));
  await fs.mkdir(path.join(parent, 'codex-empty'));
  await fs.symlink(roots[0].dir, path.join(parent, 'codex-link'), process.platform === 'win32' ? 'junction' : 'dir');
  const rows = await trash.list();
  assert.equal(rows.filter(row => row.reason).length, 3);
  assert.equal(rows.filter(row => !row.reason).length, 1);
  for (const row of rows.filter(row => row.reason)) await assert.rejects(trash.restore(row.id), { status: 409 });
});
