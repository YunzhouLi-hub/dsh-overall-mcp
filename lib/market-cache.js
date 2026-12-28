import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

export const CATALOG_TTL = 6 * 60 * 60_000;
const SNAPSHOT_VERSION = 2;
const MAX_BYTES = 32 * 1024 * 1024;

export function githubAccountScope({ inUse, login, scopes }) {
  if (!inUse) return 'anonymous';
  if (typeof login !== 'string' || !login.trim()) return null;
  const permissions = Array.isArray(scopes) ? [...scopes].sort() : [];
  return createHash('sha256').update(JSON.stringify([login.trim().toLowerCase(), permissions])).digest('hex');
}

function validRows(items) {
  return Array.isArray(items) && items.every(item => typeof item?.id === 'string' && typeof item.source === 'string');
}

function validate(kind, snapshot) {
  if (snapshot?.version !== SNAPSHOT_VERSION || snapshot.kind !== kind || !Number.isSafeInteger(snapshot.at)
    || snapshot.at <= 0 || snapshot.at > Date.now() || !Array.isArray(snapshot.entries)
    || !snapshot.entries.every(([key, row]) => typeof key === 'string' && Number.isSafeInteger(row?.at)
      && row.at > 0 && row.at <= snapshot.at && validRows(row.items))) throw new Error('市场缓存格式或时间无效');
  if (kind === 'skill') {
    const { page } = snapshot;
    if (!validRows(page?.items) || !validRows(page.recommendationCandidates) || !Array.isArray(page.sources)
      || !page.paging || typeof snapshot.stamp !== 'string') throw new Error('技能首页缓存无效');
  }
  return snapshot;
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
    read() {
      return enqueue(async () => {
        try {
          if ((await info()).bytes > MAX_BYTES) throw new Error('市场缓存超过 32 MiB');
          const parsed = JSON.parse(await fs.readFile(file, 'utf8'));
          if (parsed?.version === 1 && parsed.kind === kind) {
            emit({ kind: 'market-cache', market: kind, action: 'invalidate', reason: '旧版快照未区分仓库可见性' });
            if (kind === 'skill') return null;
            const old = validate(kind, { ...parsed, version: SNAPSHOT_VERSION });
            return { ...old, total: undefined, githubStamp: undefined,
              entries: old.entries.filter(([source]) => source !== 'github-mcp') };
          }
          const snapshot = validate(kind, parsed);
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
        const tmp = file + '.' + randomUUID() + '.tmp';
        try {
          const snapshot = validate(kind, { ...data, version: SNAPSHOT_VERSION, kind, at: Date.now() });
          const text = JSON.stringify(snapshot);
          const bytes = Buffer.byteLength(text);
          if (bytes > MAX_BYTES) throw new Error('市场缓存超过 32 MiB');
          await fs.mkdir(dir, { recursive: true, mode: 0o700 });
          await fs.writeFile(tmp, text, { mode: 0o600, flag: 'wx' });
          await fs.rename(tmp, file);
          error = '';
          emit({ kind: 'market-cache', market: kind, action: 'write', bytes });
          return snapshot;
        } catch (cause) {
          failure('写入', cause);
          await fs.rm(tmp, { force: true });
        }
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
