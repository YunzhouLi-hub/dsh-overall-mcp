// lib/self-update.js — does *this plugin* have a newer published version?
//
// The panel manages two different kinds of "update", and they must not be
// confused:
//   - lib/updates.js  → the MCP *servers* this plugin mounts (npx / uvx pins);
//   - this module     → the plugin itself (`dsh-overall-mcp` as a DSH plugin).
//
// The install shape decides whether a self-update is even meaningful:
//   - `node_modules/…` inside a profile  → check the owning npm registry or
//     the official GitHub Release for the declared dependency source;
//   - anywhere else (`link:` / a workspace checkout) → the loaded code *is* the
//     source tree the user edits. There is no published update to apply, and
//     pretending otherwise would offer a button that overwrites local work.
//
// Everything here is pure enough to unit-test: the network call and the child
// process are both injectable.

import { readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareVersions, latestPackageVersion, publishedVersion } from './updates.js';

const PACKAGE_NAME = 'dsh-overall-mcp';
const PUBLIC_REPOSITORY = 'YunzhouLi-hub/dsh-overall-mcp';
const GITHUB_API = `https://api.github.com/repos/${PUBLIC_REPOSITORY}`;
const DEFAULT_CACHE_MS = 10 * 60 * 1000;

/** Read `{ name, version }` from the package.json that owns `moduleUrl`. */
export async function readSelfPackage(moduleUrl) {
  const dir = path.dirname(fileURLToPath(moduleUrl));
  const raw = await readFile(path.join(dir, 'package.json'), 'utf8');
  const pkg = JSON.parse(raw);
  const repository = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url;
  return {
    name: typeof pkg.name === 'string' && pkg.name ? pkg.name : PACKAGE_NAME,
    version: String(pkg.version ?? ''),
    ...(typeof repository === 'string' ? { repository } : {}),
  };
}

/**
 * Where is this plugin's code loaded from, and who owns its version?
 * @returns {{mode:'registry'|'link', packageDir:string, profileDir:string|null,
 *            profileName:string|null, spec:string|null}}
 */
export function resolveInstall(modulePath) {
  const packageDir = path.dirname(modulePath);
  const marker = `${path.sep}node_modules${path.sep}`;
  let at = modulePath.indexOf(marker);
  if (at === -1) {
    return { mode: 'link', packageDir, profileDir: null, profileName: null, spec: null };
  }
  // pnpm's real path contains a second node_modules inside its store. The
  // owning profile is above the store; prefer the explicit profiles/<name>.
  for (let cursor = at; cursor !== -1; cursor = modulePath.indexOf(marker, cursor + marker.length)) {
    const candidate = modulePath.slice(0, cursor);
    if (path.basename(path.dirname(candidate)) === 'profiles') { at = cursor; break; }
  }
  const profileDir = modulePath.slice(0, at);
  const profileName = path.basename(profileDir);
  return { mode: 'registry', packageDir, profileDir, profileName, spec: null };
}

/** Read the profile's declared spec for this package (`^1.2.3`, `link:…`, …). */
export async function readInstalledSpec(profileDir, name = PACKAGE_NAME) {
  if (!profileDir) return null;
  try {
    const raw = await readFile(path.join(profileDir, 'package.json'), 'utf8');
    const pkg = JSON.parse(raw);
    const spec = pkg?.dependencies?.[name] ?? pkg?.devDependencies?.[name];
    return typeof spec === 'string' ? spec : null;
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw new Error(`无法读取更新所属 profile 的 package.json：${error.message}`, { cause: error });
  }
}

/**
 * Is this dependency spec a Git source rather than a published version?
 *
 * pnpm accepts several spellings — `github:owner/repo`, `git+https://…`,
 * `git://…#tag`, a bare `https://…/repo.git` — and none of them names a
 * version on a package registry. The official upstream uses GitHub Releases.
 */
export function isGitSpec(spec) {
  if (typeof spec !== 'string') return false;
  const value = spec.trim();
  return /^github:/i.test(value)
    || /^git\+/i.test(value)
    || /^git:/i.test(value)
    || /^(?:ssh:\/\/git@|git@)[^/:]+[:/]/i.test(value)
    || /^https?:\/\/\S+\.git(#.*)?$/i.test(value);
}

function isPublicGitInstall(spec) {
  return /^(?:github:|(?:git\+)?(?:https?|git):\/\/github\.com\/|(?:git\+)?ssh:\/\/git@github\.com\/|git@github\.com:)yunzhouli-hub\/dsh-overall-mcp(?:\.git)?(?:#[\w./-]+)?$/i.test(spec.trim());
}

function isPublicReleaseArchive(spec, self) {
  if (self.name !== PACKAGE_NAME || !isPublicGitInstall(self.repository ?? '')) return false;
  return /^file:.+\.tgz$/i.test(spec)
    || /^https:\/\/github\.com\/yunzhouli-hub\/dsh-overall-mcp\/releases\/download\/[^/\s?#]+\/[^/\s?#]+\.tgz$/i.test(spec);
}

async function latestGitHubRelease(fetchImpl) {
  const res = await fetchImpl(`${GITHUB_API}/releases/latest`, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': PACKAGE_NAME },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`GitHub HTTP ${res.status}`);
  const body = await res.json();
  const latest = publishedVersion(body?.tag_name);
  if (!latest || body.draft === true || body.prerelease === true) throw new Error('GitHub 未返回有效的正式版本');
  const assetName = `${PACKAGE_NAME}-${latest}.tgz`;
  const assetUrl = `https://github.com/${PUBLIC_REPOSITORY}/releases/download/${encodeURIComponent(body.tag_name)}/${assetName}`;
  const assets = Array.isArray(body.assets) ? body.assets : [];
  const asset = assets.find(row => row.name === assetName && row.state === 'uploaded' && row.browser_download_url === assetUrl);
  return { latest, tag: body.tag_name, archiveUrl: asset ? assetUrl : null };
}

async function releaseCommit(tag, fetchImpl) {
  const response = await fetchImpl(`${GITHUB_API}/commits/${encodeURIComponent(tag)}`, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': PACKAGE_NAME },
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error(`无法读取 GitHub 发布标签 ${tag}（HTTP ${response.status}）`);
  const { sha } = await response.json();
  if (typeof sha !== 'string' || !/^[a-f0-9]{40}$/i.test(sha)) throw new Error(`GitHub 发布标签 ${tag} 未返回完整提交`);
  return sha;
}

export async function resolveSelfSource(moduleUrl) {
  const self = await readSelfPackage(moduleUrl);
  const install = resolveInstall(fileURLToPath(moduleUrl));
  const base = {
    name: self.name,
    version: self.version,
    install: install.mode,
    packageDir: install.packageDir,
    profileDir: install.profileDir,
    profileName: install.profileName,
  };

  if (install.mode === 'link') {
    return {
      ...base,
      checked: false,
      latest: null,
      updateAvailable: false,
      reason: 'linked',
      hint: '当前 profile 以 link: 指向本地目录，直接改本地代码即可；不提供从 npm 更新',
    };
  }

  const spec = await readInstalledSpec(install.profileDir, self.name);
  if (!spec) {
    return { ...base, checked: false, latest: null, updateAvailable: false, reason: 'unknown-profile',
      hint: '所属 profile 未声明本插件依赖，无法安全确定更新目标' };
  }
  const archive = isPublicReleaseArchive(spec, self);
  if (!archive && /^(?:file:|https?:\/\/).+\.tgz$/i.test(spec)) {
    return { ...base, checked: false, latest: null, updateAvailable: false, reason: 'archive-source-unverified',
      hint: '安装包未声明可核对的官方发布来源' };
  }
  if (!archive && /^(link|file|workspace|portal):/.test(spec)) {
    return {
      ...base,
      spec,
      checked: false,
      latest: null,
      updateAvailable: false,
      reason: 'linked',
      hint: `profile 里声明为 ${spec}，本地目录就是版本来源`,
    };
  }

  const git = isPublicGitInstall(spec);
  if (!git && isGitSpec(spec)) {
    return {
      ...base,
      spec,
      checked: false,
      latest: null,
      updateAvailable: false,
      reason: 'git',
      hint: '此 Git 来源没有配置可核对的正式发布渠道',
    };
  }

  return { base, spec, git, archive };
}

/**
 * Check whether a newer published version of this plugin exists.
 *
 * @param {object} options
 * @param {string} options.moduleUrl      `import.meta.url` of the caller
 * @param {Function} [options.fetchImpl]  fetch replacement (tests)
 * @param {number} [options.cacheMs]      memo window; 0 disables the cache
 * @param {boolean} [options.force]       bypass the memo
 * @param {object|null} [options.cache]   caller-owned memo holder
 */
export async function checkSelfUpdate({
  moduleUrl,
  fetchImpl = fetch,
  cacheMs = DEFAULT_CACHE_MS,
  force = false,
  cache = null,
  pluginManager,
} = {}) {
  const target = await resolveSelfSource(moduleUrl);
  if (!target.base) return target;
  const { base, spec, git, archive } = target;
  const self = base;

  // DSH's manager updates Git bundles only when the installed spec pins a commit.
  const managedGit = git && /#[a-f0-9]{40}$/i.test(spec.trim()) && typeof pluginManager?.updateBundle === 'function';
  const managedArchive = (git || archive) && typeof pluginManager?.installBundle === 'function';
  const key = `${self.name}@${self.version}:${spec}:${managedGit}:${managedArchive}`;
  if (!force && cache && cacheMs > 0 && cache.key === key && Date.now() - cache.at < cacheMs) {
    return { ...cache.value, cached: true };
  }

  let latest;
  let tag;
  let archiveUrl;
  const githubRelease = git || archive;
  try {
    if (githubRelease) ({ latest, tag, archiveUrl } = await latestGitHubRelease(fetchImpl));
    else latest = await latestPackageVersion('npm', self.name, { fetchImpl });
  } catch (err) {
    const value = {
      ...base,
      spec,
      checked: true,
      latest: null,
      updateAvailable: false,
      reason: 'lookup-failed',
      hint: `${githubRelease ? 'GitHub' : 'npm'} 上查不到 ${self.name} 的发布版本：${String(err?.cause?.message ?? err?.message ?? err)}`,
    };
    if (cache) Object.assign(cache, { key, at: Date.now(), value });
    return value;
  }

  const updateAvailable = compareVersions(latest, publishedVersion(self.version) ?? self.version) > 0;
  const canInstallArchive = managedArchive && Boolean(archiveUrl);
  const value = {
    ...base,
    spec,
    checked: true,
    latest,
    updateAvailable,
    reason: updateAvailable ? 'newer-published' : 'up-to-date',
    ...(githubRelease ? {
      manual: !managedGit && !canInstallArchive,
      ...(managedGit ? { releaseTag: tag } : {}),
      ...(!managedGit && canInstallArchive ? { archiveUrl } : {}),
      ...(updateAvailable && !managedGit && !canInstallArchive ? {
        hint: !managedArchive ? '当前 DSH 未提供应用内安装接口，请在发布页获取安装包'
          : '此正式版本没有可核对的插件安装包，请查看发布说明',
      } : {}),
      releaseUrl: `https://github.com/${PUBLIC_REPOSITORY}/releases/tag/${encodeURIComponent(tag)}`,
    } : {}),
  };
  if (cache) Object.assign(cache, { key, at: Date.now(), value });
  return value;
}

/** Locate the `dsh` launcher without assuming the app's PATH is the user's. */
export function resolveLauncher() {
  if (process.env.DSH_BIN && existsSync(process.env.DSH_BIN)) return process.env.DSH_BIN;
  const appData = process.env.APPDATA;
  if (appData) {
    for (const candidate of ['dsh.cmd', 'dsh.exe', 'dsh']) {
      const full = path.join(appData, 'npm', candidate);
      if (existsSync(full)) return full;
    }
  }
  return 'dsh';
}

/** Default runner: one child process, bounded output, no shell interpolation of args. */
export async function runSelfUpdateCommand(file, args, { cwd, timeoutMs = 180000 } = {}) {
  let executable = file;
  let argv = args;
  let env = process.env;
  const extension = path.extname(file).toLowerCase();
  if (extension === '.cmd' || extension === '.bat') {
    // npm's Windows shim cannot be passed to execFile. Read the installed
    // DSH package's bin entry instead; never interpret a command shell string.
    const packageDir = path.join(path.dirname(file), 'node_modules', '@deepseek-ai', 'dsh');
    const pkg = JSON.parse(await readFile(path.join(packageDir, 'package.json'), 'utf8'));
    const bin = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.dsh;
    if (pkg.name !== '@deepseek-ai/dsh' || typeof bin !== 'string' || !bin) {
      throw new Error(`无法解析 DSH 启动入口：${file}`);
    }
    const entry = path.resolve(packageDir, bin);
    const relative = path.relative(packageDir, entry);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || !existsSync(entry)) {
      throw new Error(`DSH 启动入口不在已安装包中：${file}`);
    }
    executable = process.execPath;
    argv = [entry, ...args];
    env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  } else if (['.js', '.mjs', '.cjs'].includes(extension)) {
    executable = process.execPath;
    argv = [file, ...args];
    env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  }
  return new Promise((resolve) => {
    execFile(executable, argv, { cwd, env, timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        resolve({
          code: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? '') || (error ? String(error.message ?? '') : ''),
        });
      });
  });
}

/**
 * Install the newer published version into the profile that loads this plugin.
 * Returns the exact command it ran, so the panel can show it either way.
 */
export async function updateSelf({ moduleUrl, expectedVersion, pluginManager, fetchImpl = fetch, run = runSelfUpdateCommand, launcher = resolveLauncher() } = {}) {
  const check = await checkSelfUpdate({ moduleUrl, fetchImpl, pluginManager, force: true });
  if (!check.checked) {
    return { ok: false, updated: false, reason: check.reason, hint: check.hint, command: null };
  }
  if (!check.updateAvailable) {
    return { ok: false, updated: false, reason: check.reason, version: check.version, latest: check.latest, hint: check.hint, command: null };
  }
  if (expectedVersion !== undefined && expectedVersion !== check.latest) {
    return { ok: false, updated: false, reason: 'version-changed', latest: check.latest, hint: '最新发布版本已变化，请重新检查后再更新', command: null };
  }
  if (check.manual) {
    return { ok: false, updated: false, reason: 'manual', command: null, hint: check.hint };
  }
  if (check.archiveUrl) throw new Error('安装包须经过签名和摘要校验后由更新服务安装');
  if (check.releaseTag) {
    const sha = await releaseCommit(check.releaseTag, fetchImpl);
    const spec = `github:${PUBLIC_REPOSITORY}#${sha}`;
    const response = await pluginManager.updateBundle(check.name, check.latest, { spec });
    const application = response?.result?.application;
    const updated = response?.to === check.latest && response.result?.changed === true
      && (application === 'applied' || application === 'restart-required');
    const restartRequired = updated && application === 'restart-required';
    const error = response?.result?.error;
    const restoreError = response?.restore?.error;
    return {
      ok: updated, updated, restartRequired, from: check.version, to: check.latest,
      ...(updated ? {} : { reason: error?.code ?? application ?? 'invalid-manager-response' }),
      hint: updated
        ? (restartRequired ? `已安装 v${check.latest}，重启 DSH 后生效` : `已更新到 v${check.latest}`)
        : [error?.diagnostic || error?.code || (application === 'cancelled' ? '更新已取消' : 'DSH 未确认插件更新成功'),
          restoreError && `恢复原版本失败：${restoreError.diagnostic || restoreError.code}`].filter(Boolean).join('；'),
    };
  }
  if (!check.profileName) {
    return { ok: false, updated: false, reason: 'unknown-profile', hint: '无法确定当前 profile 名称', command: null };
  }
  const args = ['plugin', '--profile', check.profileName, 'add', `${check.name}@${check.latest}`];
  const command = `dsh ${args.join(' ')}`;
  const result = await run(launcher, args, { cwd: check.profileDir });
  return {
    ok: result.code === 0,
    updated: result.code === 0,
    command,
    from: check.version,
    to: check.latest,
    code: result.code,
    stdout: result.stdout.trim().slice(-4000),
    stderr: result.stderr.trim().slice(-4000),
    restartRequired: result.code === 0,
    hint: result.code === 0
      ? `已安装 ${check.name}@${check.latest}；重启 DSH 后生效`
      : '自动更新失败，可在终端手动执行上面这条命令',
  };
}

export async function installVerifiedArchive(pluginManager, archivePath, check) {
  const result = await pluginManager.installBundle(archivePath, {
    enabled: true,
    expected: { name: check.name, version: check.latest },
  });
  const updated = result?.bundle === check.name && result.version === check.latest && result.changed === true
    && (result.application === 'applied' || result.application === 'restart-required');
  const restartRequired = updated && result.application === 'restart-required';
  const error = result?.error;
  const packageFailure = result?.packageResult;
  const diagnostics = [
    error?.diagnostic || error?.code,
    result?.stage ? `安装阶段：${result.stage}` : null,
    Array.isArray(error?.incompatible) && error.incompatible.length
      ? `版本兼容性：${JSON.stringify(error.incompatible)}` : null,
    packageFailure && (packageFailure.exitCode !== 0 || packageFailure.timedOut || packageFailure.unmet)
      ? packageFailure.output : null,
  ].filter(Boolean);
  return {
    ok: updated, updated, restartRequired, from: check.version, to: check.latest,
    ...(updated ? {} : { reason: error?.code ?? result?.application ?? 'invalid-manager-response' }),
    hint: updated
      ? (restartRequired ? `已安装 v${check.latest}，重启 DSH 后生效` : `已更新到 v${check.latest}`)
      : (diagnostics.length ? diagnostics.join('；') : 'DSH 未确认插件安装成功'),
  };
}
