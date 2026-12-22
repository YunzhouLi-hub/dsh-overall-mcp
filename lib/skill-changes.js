import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import path from 'node:path';
import { emit } from './events.js';
import { SKILL_ICON_METADATA, SKILL_FILE } from './skills.js';

function conflict(message) {
  return Object.assign(new Error(message), { status: 409 });
}

export async function skillSnapshot(dir) {
  const hash = createHash('sha256');
  let bytes = 0;
  let files = 0;
  async function visit(folder) {
    const stat = await fs.lstat(folder);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw conflict('技能目录含有链接或不是普通目录');
    for (const name of (await fs.readdir(folder)).sort()) {
      const file = path.join(folder, name);
      const info = await fs.lstat(file);
      const relative = path.relative(dir, file).split(path.sep).join('/');
      hash.update(JSON.stringify([relative, info.mode]));
      if (info.isDirectory() && !info.isSymbolicLink()) {
        await visit(file);
        continue;
      }
      if (!info.isFile()) throw conflict('请先手动检查链接或特殊文件：' + relative);
      bytes += info.size;
      if (++files > 10000 || bytes > 128 * 1024 * 1024) throw conflict('本地技能目录超过 10000 个文件或 128 MiB，请手动核对');
      hash.update(createHash('sha256').update(await fs.readFile(file)).digest());
    }
  }
  await visit(dir);
  return { digest: hash.digest('hex'), files, bytes };
}

async function receiptAt(dir, marketId) {
  const receipt = JSON.parse(await fs.readFile(path.join(dir, SKILL_ICON_METADATA), 'utf8'));
  if (!marketId || receipt.marketId !== marketId) throw conflict('安装来源已变化，请重新检查');
  return receipt;
}

export async function assertUnchanged(skill, expected) {
  const snapshot = await skillSnapshot(skill.dir);
  if (snapshot.digest !== expected) throw conflict('本地文件已变化，已停止替换，请重新检查');
  return receiptAt(skill.dir, skill.marketId);
}

function backupPath(dir, id) {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) throw conflict('备份标识无效');
  return path.join(path.dirname(dir), '.overall-mcp-backup-' + id);
}

export async function moveSkillDirectory(io, source, target) {
  const delays = [100, 250, 600];
  for (let attempt = 0; ; attempt++) {
    // Windows can briefly hold a directory open after files have been closed.
    try {
      await io.lstat(target);
      throw conflict('目标目录已存在：' + target);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    try {
      await io.rename(source, target);
      return;
    } catch (error) {
      if (process.platform !== 'win32' || !['EPERM', 'EBUSY'].includes(error.code) || attempt >= delays.length) throw error;
      emit({ kind: 'skill-rename', action: 'retry', source, target, code: error.code, attempt: attempt + 1 });
      await wait(delays[attempt]);
    }
  }
}

// Keep both renames on the original volume. Never remove the displaced directory.
async function swap(skill, next, backup, expected) {
  await assertUnchanged(skill, expected);
  await moveSkillDirectory(fs, skill.dir, backup);
  try {
    if ((await skillSnapshot(backup)).digest !== expected) throw conflict('移动期间本地文件已变化');
    await moveSkillDirectory(fs, next, skill.dir);
  } catch (error) {
    try {
      await moveSkillDirectory(fs, backup, skill.dir);
    } catch (restore) {
      throw new Error('替换失败：' + error.message + '。恢复失败：' + restore.message + '。原目录保留在 ' + backup);
    }
    throw new Error('替换失败，已恢复原目录：' + error.message);
  }
}

export async function activateSkill({ skill, staged, expected }) {
  if (path.dirname(skill.dir) !== path.dirname(staged) || skill.dir === staged) throw conflict('暂存目录无效');
  await skillSnapshot(staged);
  const receipt = await receiptAt(staged, skill.marketId);
  if (!(await fs.lstat(path.join(staged, SKILL_FILE))).isFile()) throw conflict('安装包缺少 SKILL.md');
  const id = randomUUID();
  const backup = backupPath(skill.dir, id);
  receipt.previous = { id, digest: expected, skillId: skill.id };
  await fs.writeFile(path.join(staged, SKILL_ICON_METADATA), JSON.stringify(receipt));
  const snapshot = await skillSnapshot(staged);
  await swap(skill, staged, backup, expected);
  return { backup, snapshot, rollbackId: id, version: receipt.marketCommit ?? receipt.marketVersion };
}

export async function restoreSkill({ skill, expected, rollbackId }) {
  const receipt = await assertUnchanged(skill, expected);
  const previous = receipt.previous;
  if (!previous || previous.id !== rollbackId || previous.skillId !== skill.id) throw conflict('备份已变化，请重新检查');
  const next = backupPath(skill.dir, rollbackId);
  const snapshot = await skillSnapshot(next);
  if (snapshot.digest !== previous.digest) throw conflict('备份内容已变化，已停止回滚');
  const old = await receiptAt(next, skill.marketId);
  const backup = backupPath(skill.dir, randomUUID());
  await swap(skill, next, backup, expected);
  return { backup, snapshot, rollbackId: old.previous?.id, version: old.marketCommit ?? old.marketVersion };
}
