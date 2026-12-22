import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { mapLimited } from './concurrency.js';

const retentionDays = 30;
const history = /^skills-index\.json\.bak-(\d{4}-\d\d-\d\dT\d\d)-(\d\d)-(\d\d)-(\d{3})Z$/;
const conflict = message => Object.assign(new Error(message), { status: 409 });
const invalid = message => Object.assign(new Error(message), { status: 400 });

async function stat(file) {
  try { return await fs.lstat(file); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function regular(info) {
  return info?.isFile() && info.nlink === 1;
}

function stamp(info) {
  return [info.dev, info.ino, info.size, info.ctimeMs, info.mtimeMs].join(':');
}

async function directory(dir) {
  const info = await stat(dir);
  if (info && !info.isDirectory()) throw conflict('目录包含链接或类型异常：' + dir);
  return info;
}

export async function rotateSkillBackup(file, partial) {
  const backup = file + '.bak';
  const held = await stat(backup);
  if (held && !regular(held)) throw conflict('索引备份不是独立普通文件：' + backup);
  if (held && partial) return false;
  const source = await stat(file);
  if (!regular(source)) throw conflict('待备份的 Skill 索引缺失或类型异常');
  const stage = backup + '.' + randomUUID() + '.tmp';
  await fs.copyFile(file, stage, fs.constants.COPYFILE_EXCL);
  try {
    const current = await stat(file);
    if (!regular(current) || stamp(current) !== stamp(source)) throw conflict('备份期间 Skill 索引发生变化');
    await fs.rename(stage, backup);
  } catch (error) {
    try { await fs.unlink(stage); }
    catch (cleanup) { throw new AggregateError([error, cleanup], error.message + '，暂存文件清理失败：' + cleanup.message); }
    throw error;
  }
  return true;
}

async function protectedSize(root, prefix) {
  if (!(await directory(root))) return 0;
  const pending = [root];
  let bytes = 0;
  let count = 0;
  while (pending.length) {
    const dir = pending.pop();
    for (const name of await fs.readdir(dir)) {
      if (dir === root && !name.startsWith(prefix)) continue;
      if (++count > 50000) throw conflict('目录超过 50000 项，请手动核对：' + root);
      const file = path.join(dir, name);
      const info = await fs.lstat(file);
      if (info.isDirectory()) pending.push(file);
      else if (info.isFile()) bytes += info.size;
      else throw conflict('跳过链接或特殊文件：' + file);
    }
  }
  return bytes;
}

async function indexFiles(dir) {
  const parent = await directory(dir);
  if (!parent) return { rows: [], key: null };
  const key = [await fs.realpath(dir), parent.dev, parent.ino].join(':');
  const labels = { 'skills-index.json': 'Skill 索引', 'github-index.json': 'MCP 索引', 'skills-index.json.bak': '收录前备份' };
  const names = (await fs.readdir(dir)).filter(name => Object.hasOwn(labels, name) || history.test(name)).sort().reverse();
  const rows = await mapLimited(names, 4, async name => {
    const info = await fs.lstat(path.join(dir, name));
    const match = history.exec(name);
    const at = match && match[1] + ':' + match[2] + ':' + match[3] + '.' + match[4] + 'Z';
    const valid = at && Number.isFinite(Date.parse(at)) && new Date(at).toISOString() === at;
    const issue = !regular(info) ? '链接或文件类型异常' : match && !valid ? '备份日期异常' : null;
    return { name, label: labels[name] ?? '历史备份', bytes: info.size, issue, at: valid ? at : null, stamp: stamp(info), modified: info.mtimeMs };
  });
  const live = rows.find(row => row.name === 'skills-index.json');
  const latest = rows.find(row => row.at && !row.issue);
  const deadline = Date.now() - retentionDays * 86400000;
  for (const row of rows) {
    if (!row.at || row.issue) continue;
    if (row === latest) row.reason = '最新历史备份';
    else if (!live || live.issue || !live.bytes) row.reason = '当前索引异常或缺失';
    else if (Math.max(Date.parse(row.at), row.modified) >= deadline) row.reason = '保留期内';
    else row.eligible = true;
  }
  return { rows, key };
}

export function createStorage({ dir, roots, trashRoot }) {
  const plans = new Map();
  let cleaning = false;
  async function inspect() {
    const folders = [{ dir: trashRoot, prefix: '', label: 'Skill 回收站' },
      ...roots.map(root => ({ dir: root.dir, label: root.label + ' 回滚备份', prefix: '.overall-mcp-backup-' }))];
    const protectedRows = await mapLimited(folders, 2, async folder => {
      try { return { label: folder.label, bytes: await protectedSize(folder.dir, folder.prefix) }; }
      catch (error) { return { label: folder.label, issue: error.message }; }
    });
    const { rows, key } = await indexFiles(dir);
    const plan = randomUUID();
    const candidates = new Map();
    const items = rows.map(({ name, label, bytes, reason, issue, eligible, stamp }) => {
      const id = eligible ? randomUUID() : null;
      if (id) candidates.set(id, { name, stamp });
      return { name, label, bytes, reason, issue, id };
    });
    if (candidates.size) {
      plans.set(plan, { candidates, key, expires: Date.now() + 300000 });
      while (plans.size > 8) plans.delete(plans.keys().next().value);
    }
    return { plan, retentionDays, items, protectedRows };
  }

  async function clean(body) {
    const { confirm, plan, ids } = body ?? {};
    if (confirm !== true || typeof plan !== 'string' || !Array.isArray(ids) || !ids.length ||
        ids.some(id => typeof id !== 'string') || new Set(ids).size !== ids.length ||
        Object.keys(body).some(key => !['confirm', 'plan', 'ids'].includes(key))) throw invalid('请选择历史备份并确认清理');
    if (cleaning) throw conflict('正在清理，请稍后重新扫描');
    const saved = plans.get(plan);
    if (!saved || saved.expires <= Date.now()) throw conflict('清理预览已失效，请重新扫描');
    if (ids.some(id => !saved.candidates.has(id))) throw invalid('包含未预览的文件');
    plans.delete(plan);
    cleaning = true;
    try {
      const { rows, key } = await indexFiles(dir);
      const eligible = new Map(rows.filter(row => row.eligible).map(row => [row.name, row]));
      const selected = ids.map(id => saved.candidates.get(id));
      if (key !== saved.key || selected.some(row => eligible.get(row.name)?.stamp !== row.stamp)) {
        throw conflict('备份或目录发生变化，已停止清理，请重新扫描');
      }
      const items = [];
      for (const { name, stamp: expected } of selected) {
        try {
          const file = path.join(dir, name);
          const parent = await directory(dir);
          if (!parent || [await fs.realpath(dir), parent.dev, parent.ino].join(':') !== key) throw conflict('目录发生变化');
          const info = await fs.lstat(file);
          if (!regular(info) || stamp(info) !== expected) throw conflict('文件发生变化');
          await fs.unlink(file);
          items.push({ name, bytes: info.size });
        } catch (error) {
          items.push({ name, error: error.message });
        }
      }
      return { items };
    } finally { cleaning = false; }
  }
  return { inspect, clean, get cleaning() { return cleaning; } };
}
