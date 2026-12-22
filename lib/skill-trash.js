import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { mapLimited } from './concurrency.js';
import { skillSnapshot } from './skill-changes.js';
import { findSkillManifest, parseFrontmatter, readSkills, SKILL_ICON_METADATA, transferSkillFolder } from './skills.js';

const stampPattern = /^(\d{4}-\d\d-\d\d)-(\d\d)-(\d\d)-(\d\d)(?:-(\d{3})-[a-f0-9-]{36})?$/;

function conflict(message) {
  return Object.assign(new Error(message), { status: 409 });
}

async function stat(file) {
  try { return await fs.lstat(file); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function directory(folder) {
  const info = await stat(folder);
  if (!info?.isDirectory() || info.isSymbolicLink()) throw conflict('目录缺失或包含链接，请手动核对：' + folder);
  return info;
}

async function inspect(trashRoot, stamp, entry, roots) {
  const parent = path.join(trashRoot, stamp);
  const source = path.join(parent, entry);
  const root = roots.find(row => entry.startsWith(row.id + '-'));
  const dirName = root && entry.slice(root.id.length + 1);
  if (!root || !dirName || dirName.startsWith('.') || /[\\/:]/.test(dirName)) throw conflict('无法确定原始安装目录');
  const target = path.join(root.dir, dirName);
  if (path.dirname(target) !== path.resolve(root.dir)) throw conflict('恢复路径无效');
  await directory(trashRoot);
  await directory(parent);
  const info = await directory(source);
  const snapshot = await skillSnapshot(source);
  const files = await fs.readdir(source, { withFileTypes: true });
  const manifest = findSkillManifest(files.filter(file => file.isFile()).map(file => file.name));
  if (!manifest) throw conflict('回收目录缺少 SKILL.md');
  const meta = parseFrontmatter(await fs.readFile(path.join(source, manifest), 'utf8'));
  const name = typeof meta.name === 'string' && meta.name.trim() ? meta.name.trim() : dirName;
  let marketId;
  if (files.some(file => file.name === SKILL_ICON_METADATA)) {
    const receipt = JSON.parse(await fs.readFile(path.join(source, SKILL_ICON_METADATA), 'utf8'));
    marketId = receipt.marketId;
    if (marketId != null && (typeof marketId !== 'string' || !marketId.trim())) throw conflict('安装来源标识无效');
  }
  const [, date, hh, mm, ss, ms] = stampPattern.exec(stamp);
  const removedAt = new Date(`${date}T${hh}:${mm}:${ss}.${ms ?? '000'}Z`).toISOString();
  const id = createHash('sha256').update(JSON.stringify([stamp, entry, info.dev, info.ino, info.ctimeMs, snapshot.digest])).digest('hex');
  const rootInfo = await stat(root.dir);
  let reason;
  if (rootInfo && (!rootInfo.isDirectory() || rootInfo.isSymbolicLink())) reason = '原安装目录不是普通目录，请手动核对';
  else if (await stat(target)) reason = '原路径已被占用，无法覆盖。请先处理现有目录。';
  return { id, name, source, removedAt, root: root.id, rootLabel: root.label, dir: target, marketId,
    skillId: root.id + ':' + dirName, files: snapshot.files, bytes: snapshot.bytes, reason };
}

export function createSkillTrash({ trashRoot, roots }) {
  let plans = new Map();
  async function list() {
    if (!(await stat(trashRoot))) {
      plans.clear();
      return [];
    }
    await directory(trashRoot);
    const entries = [];
    for (const stamp of (await fs.readdir(trashRoot)).sort().reverse()) {
      if (!stampPattern.test(stamp)) {
        entries.push({ stamp, entry: '', error: conflict('不支持的回收目录格式') });
        continue;
      }
      const parent = path.join(trashRoot, stamp);
      try {
        await directory(parent);
        for (const entry of await fs.readdir(parent)) entries.push({ stamp, entry });
      } catch (error) {
        entries.push({ stamp, entry: '', error });
      }
    }
    const next = new Map();
    const items = await mapLimited(entries, 3, async ({ stamp, entry, error }) => {
      try {
        if (error) throw error;
        const row = await inspect(trashRoot, stamp, entry, roots);
        if (!row.reason) next.set(row.id, { stamp, entry, skillId: row.skillId, marketId: row.marketId, root: row.root });
        return row;
      } catch (issue) {
        return { id: stamp + '/' + entry, name: entry || stamp, source: path.join(trashRoot, stamp, entry),
          reason: '需手动核对：' + issue.message };
      }
    });
    plans = next;
    return items;
  }

  async function restore(id, exclusive) {
    const plan = plans.get(id);
    if (!plan) throw conflict('回收记录已失效或不可恢复，请重新打开回收站');
    const { stamp, entry, skillId, marketId } = plan;
    return exclusive(plan, async () => {
      const root = roots.find(row => row.id === plan.root);
      const currentRoot = await stat(root.dir);
      if (currentRoot) await directory(root.dir);
      if (marketId && currentRoot) {
        const scan = await readSkills({ roots: [root], inventoryOnly: true });
        const error = scan.roots[0].error;
        if (error && error !== 'missing') throw conflict('无法核对已安装的技能：' + error);
        if (scan.installedMarketIds.includes(marketId)) throw conflict('此来源的 Skill 已安装到该目录');
      }
      const row = await inspect(trashRoot, stamp, entry, roots);
      if (id !== row.id) throw conflict('回收内容已变化，请重新打开回收站');
      if (row.reason) throw conflict(row.reason);
      await fs.mkdir(root.dir, { recursive: true });
      await directory(root.dir);
      const out = await transferSkillFolder(fs, row.source, row.dir);
      if (!out.ok) throw new Error(out.error + (out.dest ? '。保留的副本：' + out.dest : ''));
      plans.delete(id);
      const warnings = out.warning ? [out.warning] : [];
      try { await fs.rmdir(path.dirname(row.source)); }
      catch (error) {
        if (!['ENOTEMPTY', 'EEXIST', 'ENOENT'].includes(error.code)) warnings.push('回收目录清理失败：' + error.message);
      }
      return { ok: true, id, skillId, dir: row.dir, warning: warnings.join('。') };
    });
  }
  return { list, restore };
}
