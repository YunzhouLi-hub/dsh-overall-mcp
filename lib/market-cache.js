import fs from 'node:fs/promises';
import path from 'node:path';
import { createHmac, randomUUID } from 'node:crypto';
import { SKILL_MARKET_LABELS } from './skill-sources.js';
import { retiredSmitheryItem } from './server-config.js';

export const CATALOG_TTL = 6 * 60 * 60_000;
const SNAPSHOT_VERSION = 2;
const MAX_BYTES = 32 * 1024 * 1024;

export function githubAccountScope({ inUse, login, scopes }, authorization) {
  if (!inUse) return 'anonymous';
  if (typeof authorization !== 'string' || !authorization.trim()) throw new Error('已登录的 GitHub 账号缺少有效凭据');
  if (typeof login !== 'string' || !login.trim()) return null;
  const permissions = Array.isArray(scopes) ? [...scopes].sort() : [];
  // 同一账号的细粒度令牌可能拥有不同仓库权限，且 scopes 都为空。
  return createHmac('sha256', authorization)
    .update(JSON.stringify(['overall-mcp:market', login.trim().toLowerCase(), permissions])).digest('hex');
}

function validRows(items) {
  return Array.isArray(items) && items.every(item => typeof item?.id === 'string' && typeof item.source === 'string');
}

function validate(kind, snapshot) {
  const validEntry = ([key, row]) => {
    if (typeof key !== 'string' || !row) return false;
    if (kind === 'skill' && row.error) {
      if (typeof row.error !== 'string' || !Number.isSafeInteger(row.failedAt)
        || row.failedAt <= 0 || row.failedAt > snapshot.at) return false;
      if (row.at === undefined && row.items === undefined) return true;
    }
    return Number.isSafeInteger(row.at) && row.at > 0 && row.at <= snapshot.at && validRows(row.items);
  };
  if (snapshot?.version !== SNAPSHOT_VERSION || snapshot.kind !== kind || !Number.isSafeInteger(snapshot.at)
    || snapshot.at <= 0 || snapshot.at > Date.now() || !Array.isArray(snapshot.entries)
    || !snapshot.entries.every(validEntry)) throw new Error('市场缓存格式或时间无效');
  if (kind === 'skill') {
    const { page } = snapshot;
    if (page === null && snapshot.rebuild === true && typeof snapshot.stamp === 'string') return snapshot;
    if (!validRows(page?.items) || !validRows(page.recommendationCandidates) || !Array.isArray(page.sources)
      || !page.paging || typeof snapshot.stamp !== 'string') throw new Error('技能首页缓存无效');
  }
  return snapshot;
}

function migrateSkillSnapshot(old, account) {
  const { at, stamp, page } = old;
  const samples = new Map(old.entries);
  const entries = [];
  const sources = [];
  // 旧版 GitHub 搜索没有记录仓库可见性，仅恢复来源固定的公开目录。
  const publicSources = ['clawhub', 'official', 'skillhub'];
  const valid = item => publicSources.includes(item.source) && item.id.startsWith(item.source + ':')
    && item.id.length > item.source.length + 1;
  const byId = items => new Map(items.filter(valid).map(item => [item.id, item]));
  const rows = byId(page.items);
  const candidates = byId(page.recommendationCandidates);
  const displayed = [...rows.values(), ...candidates.values()];
  for (const id of publicSources) {
    const sample = samples.get(id);
    const items = byId((sample?.items ?? []).filter(item => item.source === id));
    for (const item of displayed) {
      if (item.source === id && !items.has(item.id)) items.set(item.id, item);
    }
    if (!items.size) continue;
    const cachedAt = page.sources.find(source => source?.id === id)?.cachedAt;
    const time = sample?.at ?? (Number.isSafeInteger(cachedAt) && cachedAt > 0 && cachedAt <= at ? cachedAt : at);
    const total = Math.max(items.size, Number.isSafeInteger(sample?.total) ? sample.total : 0);
    entries.push([id, { items: [...items.values()], at: time, limit: sample?.limit, total }]);
    sources.push({ id, label: SKILL_MARKET_LABELS[id], count: items.size, total, cachedAt: time });
    for (const [key, item] of items) if (!rows.has(key)) rows.set(key, item);
  }
  if (!entries.length) return null;
  const paging = { mode: 'live', offset: 0, limit: 20, matched: rows.size, rows: rows.size };
  return { version: SNAPSHOT_VERSION, kind: 'skill', at, stamp, entries,
    account: Object.hasOwn(old, 'account') ? old.account : account, revalidate: true,
    page: { items: [...rows.values()].slice(0, paging.limit), recommendationCandidates: [...candidates.values()],
      recommendationsSupported: true, sources, index: null, paging } };
}

export function createMarketCache(dir, kind, emit) {
  const file = path.join(dir, 'market-' + kind + '.json');
  let generation = 0;
  let queue = Promise.resolve();
  let pending = new Map();
  let error = '';
  function failure(action, cause) {
    error = kind + ' 市场缓存' + action + '失败，' + (cause.code || cause.name);
    emit({ kind: 'market-cache', market: kind, action, error, reason: cause instanceof SyntaxError ? 'JSON 无效' : cause.message });
  }
  function enqueue(work) {
    const result = queue.then(work);
    queue = result.catch(cause => failure('操作', cause));
    return result;
  }
  async function persist(data, at, action) {
    const tmp = file + '.' + randomUUID() + '.tmp';
    try {
      const snapshot = validate(kind, { ...data, version: SNAPSHOT_VERSION, kind, at });
      const text = JSON.stringify(snapshot);
      const bytes = Buffer.byteLength(text);
      if (bytes > MAX_BYTES) throw new Error('市场缓存超过 32 MiB');
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      await fs.writeFile(tmp, text, { mode: 0o600, flag: 'wx' });
      await fs.rename(tmp, file);
      error = '';
      emit({ kind: 'market-cache', market: kind, action, bytes, sources: snapshot.entries.length });
      return snapshot;
    } catch (cause) {
      failure(action === 'migrate' ? '迁移' : '写入', cause);
      await fs.rm(tmp, { force: true });
      if (action === 'retire-smithery') throw cause;
    }
  }
  async function migrateMcp(snapshot) {
    const entries = [];
    let removed = 0;
    for (const [source, row] of snapshot.entries) {
      if (source === 'smithery') {
        removed += row.items.length;
        continue;
      }
      const items = row.items.filter(item => !retiredSmitheryItem(item));
      removed += row.items.length - items.length;
      entries.push([source, { ...row, items }]);
    }
    if (!removed && entries.length === snapshot.entries.length) return snapshot;
    const migrated = await persist({ ...snapshot, entries, total: undefined }, snapshot.at, 'retire-smithery');
    emit({ kind: 'market-cache', market: 'mcp', action: 'retired-source', source: 'smithery', removed });
    return migrated;
  }
  async function info() {
    try {
      const { size, mtime } = await fs.stat(file);
      return { bytes: size, updatedAt: mtime.toISOString(), error };
    } catch (cause) {
      if (cause.code !== 'ENOENT') throw cause;
      return { bytes: 0, updatedAt: null, error };
    }
  }
  return {
    info,
    get generation() { return generation; },
    get error() { return error; },
    once(key, work) {
      const requests = pending;
      if (!requests.has(key)) requests.set(key, work(generation).finally(() => requests.delete(key)));
      return requests.get(key);
    },
    read({ account = 'anonymous' } = {}) {
      return enqueue(async () => {
        try {
          if ((await info()).bytes > MAX_BYTES) throw new Error('市场缓存超过 32 MiB');
          const parsed = JSON.parse(await fs.readFile(file, 'utf8'));
          if (parsed?.version === 1 && parsed.kind === kind) {
            const old = validate(kind, { ...parsed, version: SNAPSHOT_VERSION });
            if (kind === 'skill') {
              const migrated = migrateSkillSnapshot(old, account);
              if (migrated) {
                await persist(migrated, old.at, 'migrate');
                return migrated;
              }
            }
            emit({ kind: 'market-cache', market: kind, action: 'invalidate', reason: '旧版快照未区分仓库可见性' });
            if (kind === 'skill') return null;
            return migrateMcp({ ...old, total: undefined, githubStamp: undefined,
              entries: old.entries.filter(([source]) => source !== 'github-mcp') });
          }
          const snapshot = validate(kind, parsed);
          if (kind === 'mcp') {
            emit({ kind: 'market-cache', market: kind, action: 'read', atMs: snapshot.at });
            return migrateMcp(snapshot);
          }
          if (kind === 'skill' && !snapshot.rebuild) {
            // 旧版仅在首页来源记录失败，恢复样本时也要沿用当时的重试时间。
            const samples = new Map(snapshot.entries);
            for (const source of snapshot.page.sources) {
              if (!source?.error || !Object.hasOwn(SKILL_MARKET_LABELS, source.id)) continue;
              const sample = samples.get(source?.id);
              if (!sample && !source.stale) {
                const failure = { error: source.error, failedAt: source.failedAt ?? snapshot.at };
                snapshot.entries.push([source.id, failure]);
                samples.set(source.id, failure);
                continue;
              }
              if (!sample || !source.stale || sample.error || source.cachedAt !== sample.at) continue;
              sample.error = source.error;
              sample.failedAt = source.failedAt ?? snapshot.at;
            }
            validate(kind, snapshot);
          }
          emit({ kind: 'market-cache', market: kind, action: 'read', atMs: snapshot.at });
          return snapshot;
        } catch (cause) {
          if (cause.code !== 'ENOENT') failure('读取', cause);
          return null;
        }
      });
    },
    write(revision, data) {
      return enqueue(async () => {
        if (generation !== revision) return;
        return persist(data, Date.now(), 'write');
      });
    },
    reset() {
      generation++;
      pending = new Map();
    },
    clear() {
      this.reset();
      return enqueue(async () => {
        await fs.rm(file, { force: true });
        error = '';
        emit({ kind: 'market-cache', market: kind, action: 'clear' });
      });
    },
  };
}
