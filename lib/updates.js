// lib/updates.js — package-version awareness for registered MCP servers.
//
// A registry entry only has a checkable "version" when it is launched through a
// package runner:
//   npx -y <pkg>[@ver] …            (npm family)
//   cmd.exe /d /c npx -y <pkg> …    (Windows wrapper, as imported from clients)
//   uvx <pkg>…                      (PyPI)
// Direct binaries (`codegraph serve --mcp`, `python server.py`) are reported as
// not detectable instead of guessing.
//
// Pure logic + injectable fetch; no I/O beyond the two registry lookups.

const NPM_RUNNERS = new Set(['npx', 'npx.cmd', 'npm', 'npm.cmd', 'pnpm', 'pnpm.cmd', 'yarn', 'yarn.cmd', 'bunx']);
const PY_RUNNERS = new Set(['uvx', 'uvx.exe', 'uv', 'pipx']);
const SHELL_WRAPPERS = /(?:^|[\\/])(?:cmd|cmd\.exe|sh|bash|zsh)$/i;
const NPM_REGISTRY = 'https://registry.npmjs.org';
const PYPI_REGISTRY = 'https://pypi.org/pypi';

/** Split `@scope/name@1.2.3` / `name@1.2.3` / `name` into { pkg, version }. */
export function splitPackageSpec(token) {
  if (typeof token !== 'string' || token === '') return null;
  const at = token.startsWith('@') ? token.indexOf('@', 1) : token.indexOf('@');
  if (at > 0) {
    const version = token.slice(at + 1);
    return { pkg: token.slice(0, at), version: version === '' ? null : version };
  }
  return { pkg: token, version: null };
}

/** Render the argument token for one package at one exact version. */
export function packageSpec(pkg, version) {
  return version ? `${pkg}@${version}` : pkg;
}

/**
 * Locate the package invocation inside one registry entry's command/args.
 * @returns {{manager:'npm'|'pypi', pkg:string, version:string|null, argsIndex:number}|null}
 */
export function parsePackageInvocation(entry) {
  if (!entry || entry.transport !== 'stdio') return null;
  const command = typeof entry.command === 'string' ? entry.command : '';
  const original = Array.isArray(entry.args) ? entry.args.map(String) : [];
  let head = command.split(/[\\/]/).pop()?.toLowerCase() ?? '';

  let tokens = original;
  let offset = 0;
  if (SHELL_WRAPPERS.test(head)) {
    const index = tokens.findIndex((t) => t === '/c' || t === '-c');
    if (index < 0 || !tokens[index + 1] || tokens.some((token) => /[&|;<>]/.test(token))) return null;
    head = tokens[index + 1].split(/[\\/]/).pop().toLowerCase();
    offset = index + 2;
    tokens = tokens.slice(offset);
  }

  const manager = NPM_RUNNERS.has(head) ? 'npm' : PY_RUNNERS.has(head) ? 'pypi' : null;
  if (!manager) return null;
  const runner = head.replace(/\.(?:cmd|exe)$/, '');
  let index = 0;
  if (runner === 'npm') {
    if (!['exec', 'x'].includes(tokens[index])) return null;
    index += 1;
  } else if (runner === 'pnpm' || runner === 'yarn') {
    if (tokens[index] !== 'dlx') return null;
    index += 1;
  } else if (runner === 'uv') {
    if (tokens[index] !== 'tool' || tokens[index + 1] !== 'run') return null;
    index += 2;
  } else if (runner === 'pipx') {
    if (tokens[index] !== 'run') return null;
    index += 1;
  }
  const booleanFlags = new Set(['-y', '--yes', '--no', '--no-install', '--quiet', '-q', '--verbose', '--offline', '--no-cache', '--isolated']);
  const valueFlags = new Set(['--registry', '--cache', '--cwd', '--directory', '--python', '--index-url', '--index', '--extra-index-url']);
  const packageFlags = new Set(manager === 'npm' ? ['--package', '-p'] : ['--from', '--spec']);
  let selected = null;
  let positional = null;
  for (; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === '--') { index += 1; break; }
    if (!token.startsWith('-')) {
      positional ??= { token, at: index, prefix: '' };
      if (runner === 'npm') continue;
      break;
    }
    const equals = token.indexOf('=');
    const flag = equals < 0 ? token : token.slice(0, equals);
    if (packageFlags.has(flag)) {
      if (selected) return null;
      const at = equals < 0 ? ++index : index;
      const prefix = equals < 0 ? '' : `${flag}=`;
      selected = { token: equals < 0 ? tokens[at] : token.slice(equals + 1), at, prefix };
    } else if (valueFlags.has(flag)) {
      if (equals < 0 && !tokens[++index]) return null;
    } else if (!booleanFlags.has(token)) return null;
  }
  selected ??= positional ?? { token: tokens[index], at: index, prefix: '' };
  const exact = manager === 'pypi' && /^([a-z0-9][a-z0-9_.-]*)==([^\s=]+)$/i.exec(selected.token);
  const split = exact ? { pkg: exact[1], version: exact[2], separator: '==' } : splitPackageSpec(selected.token);
  if (!split || !/^(?:@[A-Za-z0-9_.-]+\/)?[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(split.pkg)) return null;
  return { manager, ...split, argsIndex: offset + selected.at, ...(selected.prefix ? { specPrefix: selected.prefix } : {}) };
}

export function publishedVersion(value) {
  const version = typeof value === 'string' ? value.trim().replace(/^v/i, '') : '';
  return /^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/u.test(version) ? version.split('+', 1)[0] : null;
}

/** Numeric, prerelease-aware version comparison (a > b → positive). */
export function compareVersions(a, b) {
  const parse = (value) => String(value ?? '').split('-')[0].split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pre = (value) => (String(value ?? '').includes('-') ? String(value).split('-').slice(1).join('-') : '');
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    const diff = (x[i] ?? 0) - (y[i] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  const pa = pre(a);
  const pb = pre(b);
  if (pa === pb) return 0;
  if (pa === '') return 1; // release outranks prerelease
  if (pb === '') return -1;
  const left = pa.split('.');
  const right = pb.split('.');
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const aNumeric = /^\d+$/.test(left[i]);
    const bNumeric = /^\d+$/.test(right[i]);
    if (left[i] === right[i]) continue;
    if (aNumeric && bNumeric) {
      const diff = Number(left[i]) - Number(right[i]);
      if (diff) return Math.sign(diff);
    } else if (aNumeric !== bNumeric) return aNumeric ? -1 : 1;
    else return left[i] > right[i] ? 1 : -1;
  }
  return Math.sign(left.length - right.length);
}

/** Rewrite an entry's args so the package is pinned to `version`. */
export function pinArgs(entry, version) {
  const args = Array.isArray(entry.args) ? entry.args.map(String) : [];
  const invocation = parsePackageInvocation(entry);
  if (!invocation) return args;
  const spec = invocation.separator === '==' ? invocation.pkg + '==' + version : packageSpec(invocation.pkg, version);
  args[invocation.argsIndex] = (invocation.specPrefix ?? '') + spec;
  return args;
}

async function fetchJson(url, { fetchImpl = fetch, timeoutMs = 10000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { signal: controller.signal, headers: { accept: 'application/json' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/** Look up the latest published version of one package. */
export async function latestPackageVersion(manager, pkg, opts = {}) {
  if (manager === 'npm') {
    const data = await fetchJson(`${NPM_REGISTRY}/${pkg}`, opts);
    const latest = data?.['dist-tags']?.latest ?? data?.version;
    if (!latest) throw new Error('no published version found');
    return String(latest);
  }
  const data = await fetchJson(`${PYPI_REGISTRY}/${pkg}/json`, opts);
  const latest = data?.info?.version;
  if (!latest) throw new Error('no published version found');
  return String(latest);
}

function comparable(manager, version) {
  if (manager === 'npm') return publishedVersion(version);
  return /^v?\d+(?:\.\d+)*$/i.test(version) ? version.replace(/^v/i, '') : null;
}

/**
 * Check one registry entry for an available update.
 * @returns {detectable, manager?, pkg?, current?, latest?, updateAvailable?, reason?}
 */
export async function checkEntryUpdate(entry, opts = {}) {
  const invocation = parsePackageInvocation(entry);
  if (!invocation) {
    return { detectable: false, reason: 'not launched through a package runner' };
  }
  const { manager, pkg, version } = invocation;
  const unpinned = version === null || version === 'latest';
  const current = comparable(manager, version);
  if (!unpinned && !current) {
    return { detectable: false, manager, pkg, current: version, updateAvailable: false,
      reason: '版本表达式 ' + version + ' 无法按固定版本比较，已保留启动配置' };
  }
  try {
    const latest = await latestPackageVersion(manager, pkg, opts);
    const upstream = comparable(manager, latest);
    if (!upstream) throw new Error('上游版本格式暂不支持自动比较：' + latest);
    return {
      detectable: true,
      manager,
      pkg,
      current: version ?? latest,
      latest,
      unpinned,
      // An unpinned runner already resolves to the newest release.
      updateAvailable: !unpinned && compareVersions(upstream, current) > 0,
    };
  } catch (err) {
    return {
      detectable: true,
      manager,
      pkg,
      current: version,
      latest: null,
      updateAvailable: false,
      error: String(err?.message ?? err),
    };
  }
}

/**
 * Does a stored check still describe this entry?
 *
 * A check is written for the entry as it was: its verdict names the `current`
 * version it saw. If the entry's own pinned version has moved since — a
 * re-import from the client's config, a hand edit — the stored verdict belongs
 * to a different launch, and showing it would advertise an update for a version
 * the entry already runs. 检查更新 writes a fresh verdict; until then the honest
 * answer is "no badge".
 */
export function checkDescribesEntry(entry, stored) {
  if (!stored) return false;
  // A note that this entry is not checkable carries no version to invalidate.
  if (stored.current === undefined) return true;
  const invocation = parsePackageInvocation(entry);
  const pinned = invocation?.version ?? null;
  if (stored.updateAvailable && (!pinned || !comparable(invocation.manager, pinned))) return false;
  // An unpinned runner resolves to the newest release on every launch, so there
  // is no pin for the verdict to have moved away from.
  if (pinned === null) return true;
  return String(stored.current) === String(pinned);
}

/**
 * Check every entry that has a package identity.
 *
 * `failed` counts the lookups that errored. A failed lookup is not a verdict of
 * "up to date" — `latest` is null and `error` says why — so a caller that only
 * looked at `updatable` reported an offline machine as 「均已是最新版本」.
 *
 * The lookups run with a small amount of concurrency, in input order. Doing them
 * one at a time made a twenty-row registry take twenty network timeouts to
 * answer, while the page's 检查更新 button (a single request) waited for all of
 * them.
 * @returns {{entries: object[], updatable: number, checked: number, failed: number}}
 */
export async function checkAllUpdates(entries, opts = {}) {
  const list = Array.isArray(entries) ? entries : [];
  const limit = Math.max(1, Math.min(8, Math.trunc(Number(opts.concurrency)) || 4));
  const results = new Array(list.length);
  let next = 0;
  async function worker() {
    for (;;) {
      const i = next;
      next += 1;
      if (i >= list.length) return;
      const entry = list[i];
      const check = await checkEntryUpdate(entry, opts);
      results[i] = { name: entry.name, source: entry.source, enabled: entry.enabled !== false, ...check };
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, worker));
  const checked = results.filter((r) => r.detectable).length;
  const failed = results.filter((r) => r.error).length;
  return { entries: results, checked, updatable: results.filter((r) => r.updateAvailable).length, failed };
}
