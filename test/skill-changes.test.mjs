import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { activateSkill, moveSkillDirectory, restoreSkill, skillSnapshot } from '../lib/skill-changes.js';
import { readSkills, SKILL_ICON_METADATA } from '../lib/skills.js';
import { skillUpdateItem } from '../lib/skill-market.js';

async function installation(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-skill-change-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const roots = [{ id: 'plugin', label: 'DSH', dir: root }];
  const marketId = 'github:example/project:skills/editor';
  const dir = path.join(root, 'editor');
  const staged = path.join(root, '.staged');
  for (const [target, rev] of [[dir, 'a'], [staged, 'b']]) {
    await fs.mkdir(target);
    await fs.writeFile(path.join(target, 'SKILL.md'), '---\nname: editor\n---\n' + rev);
    await fs.writeFile(path.join(target, SKILL_ICON_METADATA), JSON.stringify({ marketId, marketCommit: rev.repeat(40) }));
  }
  await fs.mkdir(path.join(dir, 'notes'));
  await fs.writeFile(path.join(dir, 'notes', 'local.txt'), '本地内容');
  const scan = async () => (await readSkills({ roots, includeMarketInstallations: true })).marketInstallations;
  const [skill] = await scan();
  return { skill, staged, expected: (await skillSnapshot(dir)).digest, scan };
}

test('update and rollback preserve the exact directory, local files and install identity across scans', async t => {
  const plan = await installation(t);
  const { backup, snapshot, rollbackId } = await activateSkill(plan);
  assert.equal(await fs.readFile(path.join(backup, 'notes', 'local.txt'), 'utf8'), '本地内容');
  const rows = await plan.scan();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].rollbackId, rollbackId);
  assert.equal(rows[0].marketCommit, 'b'.repeat(40));
  const restored = await restoreSkill({ skill: rows[0], expected: snapshot.digest, rollbackId });
  assert.equal(restored.snapshot.digest, plan.expected);
  assert.equal((await skillSnapshot(restored.backup)).digest, snapshot.digest);
  assert.equal((await plan.scan())[0].marketCommit, 'a'.repeat(40));
  await assert.rejects(restoreSkill({ skill: rows[0], expected: snapshot.digest, rollbackId }), /本地文件已变化/);
});

test('a local edit after inspection prevents replacement', async t => {
  const plan = await installation(t);
  await fs.writeFile(path.join(plan.skill.dir, 'notes', 'local.txt'), '已修改');
  await assert.rejects(activateSkill(plan), /本地文件已变化/);
  assert.equal(await fs.readFile(path.join(plan.skill.dir, 'notes', 'local.txt'), 'utf8'), '已修改');
});

test('a changed backup or stale rollback choice preserves the active installation', async t => {
  const plan = await installation(t);
  const { backup, snapshot, rollbackId } = await activateSkill(plan);
  const current = { skill: (await plan.scan())[0], expected: snapshot.digest, rollbackId };
  await assert.rejects(restoreSkill({ ...current, rollbackId: 'stale' }), /备份已变化/);
  await fs.writeFile(path.join(backup, 'SKILL.md'), '已修改');
  await assert.rejects(restoreSkill(current), /备份内容已变化/);
  assert.equal((await skillSnapshot(current.skill.dir)).digest, snapshot.digest);
});

test('a different marketplace identity cannot replace the selected skill', async t => {
  const plan = await installation(t);
  await fs.writeFile(path.join(plan.staged, SKILL_ICON_METADATA), JSON.stringify({ marketId: 'official:editor' }));
  await assert.rejects(activateSkill(plan), /来源已变化/);
  assert.equal((await skillSnapshot(plan.skill.dir)).digest, plan.expected);
});

test('the GitHub update recipe comes from the saved installation and reviewed tree', async t => {
  const { skill } = await installation(t);
  const row = { id: skill.id, source: 'github', status: 'changed', revision: 'b'.repeat(40) };
  assert.deepEqual(skillUpdateItem(skill, row).install, {
    kind: 'github-dir', repo: 'example/project', dir: 'skills/editor', ref: 'HEAD', expectedRevision: row.revision,
  });
  assert.throws(() => skillUpdateItem(skill, { ...row, id: 'plugin:other' }), /安装信息已变化/);
});


test('publishing a prepared directory refuses even an empty destination', async t => {
  const plan = await installation(t);
  const target = path.join(path.dirname(plan.staged), 'occupied');
  await fs.mkdir(target);
  await assert.rejects(moveSkillDirectory(fs, plan.staged, target), error => error.status === 409);
  assert.deepEqual(await fs.readdir(target), []);
  assert.ok((await fs.readdir(plan.staged)).includes('SKILL.md'));
});

test('安装清单与完整扫描的来源、顺序和跨目录去重一致，清单不统计文件大小', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'skill-inventory-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const roots = ['plugin', 'codex'].map(id => ({ id, dir: path.join(base, id) }));
  for (const root of roots) {
    for (let i = 0; i < 12; i++) {
      const dir = path.join(root.dir, 'entry-' + i);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, 'SKILL.md'), '---\nname: item-' + i + '\n---\n');
      await fs.writeFile(path.join(dir, SKILL_ICON_METADATA), JSON.stringify({
        marketId: 'github:example/project:item-' + i, marketCommit: 'c'.repeat(40),
      }));
    }
  }
  const all = await readSkills({ roots, includeMarketInstallations: true });
  const inventory = await readSkills({ roots, includeMarketInstallations: true, inventoryOnly: true });
  assert.equal(all.totals.files, 12);
  assert.equal(inventory.skills.length, 12);
  assert.equal(inventory.marketInstallations.length, 24);
  assert.equal(inventory.duplicates, 12);
  assert.deepEqual(inventory.installedByRoot, all.installedByRoot);
  const ids = list => list.map(({ id, marketId, marketCommit }) => [id, marketId, marketCommit]);
  assert.deepEqual(ids(inventory.skills), ids(all.skills));
  assert.deepEqual(ids(inventory.marketInstallations), ids(all.marketInstallations));
  assert.equal('files' in inventory.totals, false);
  assert.equal('bytes' in inventory.skills[0], false);
  await assert.rejects(readSkills({ roots, inventoryOnly: true, signal: AbortSignal.abort() }), { name: 'AbortError' });
});

test('安装清单保留损坏的安装凭据诊断', async t => {
  const { skill } = await installation(t);
  await fs.writeFile(path.join(skill.dir, SKILL_ICON_METADATA), '{');
  const { roots } = await readSkills({ roots: [{ id: 'plugin', dir: path.dirname(skill.dir) }], inventoryOnly: true });
  assert.match(roots[0].error, /editor/);
});
