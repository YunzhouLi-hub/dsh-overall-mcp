// The skill market: several catalogues behind one list.
//
// Every provider below was checked against the live service before it was
// written down (see CHANGELOG 0.19.0 for the recorded responses):
//
//   clawhub  https://clawhub.ai/api/v1/{skills,search,download}  JSON + ZIP
//   official https://api.github.com/repos/anthropics/skills       19 skills
//   skillhub https://api.skillhub.cn (list + keyword search + zip download)
//   github   https://api.github.com/search/{repositories,code}
//
// Rules this file keeps:
//   * one dead provider must not blank the page — each returns its own error;
//   * nothing is invented: a field we did not receive stays undefined, and an
//     entry we cannot install says so instead of pretending;
//   * ClawHub asks third-party directories to cache, honour 429/Retry-After and
//     link back to the canonical listing, so every item carries `pageUrl`.

import nodeFs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { moveSkillDirectory } from './skill-changes.js';
import { readZipFiles } from './zip.js';
import { githubAvatar, githubOwnerIcon, publisherIcons, skillArtwork } from './item-icons.js';
import { findSkillManifest, parseFrontmatter, skillSourcePage, SKILL_FILE, SKILL_ICON_METADATA } from './skills.js';
import { compareVersions, publishedVersion } from './updates.js';
import featuredCollections from './featured-skills.json' with { type: 'json' };
import { SKILL_MARKET_LABELS, SKILL_MARKET_SOURCES } from './skill-sources.js';

export { SKILL_LIVE_REPO_SOURCES, SKILL_MARKET_LABELS, SKILL_MARKET_SOURCES } from './skill-sources.js';

// ClawHub publishes a 3000/min read budget and 1200/min for downloads. We ask
// for far less than that and keep a minute of cache, which is also what their
// reuse guidance asks for.
const CLAWHUB_BASE = 'https://clawhub.ai';
const CLAWHUB_TTL_MS = 60 * 1000;
const OFFICIAL_REPO = 'anthropics/skills';
export const OFFICIAL_TTL_MS = 10 * 60 * 1000;
const SKILLHUB_BASE = 'https://api.skillhub.cn';
const SKILLHUB_TTL_MS = 10 * 60 * 1000;
export const GITHUB_TTL_MS = 60 * 1000;
export const SKILL_RETRY_MS = 60_000;
const REQUEST_TIMEOUT_MS = 20000;
const MAX_INSTALL_BYTES = 64 * 1024 * 1024;
const installing = new Set();

async function readDownload(response, maxBytes = MAX_INSTALL_BYTES) {
	const length = Number(response.headers?.get?.('content-length'));
	if (Number.isFinite(length) && length > maxBytes) {
		await response.body?.cancel();
		throw new Error(`download exceeds ${maxBytes} bytes`);
	}
	if (!response.body) return Buffer.alloc(0);
	const reader = response.body.getReader();
	const chunks = [];
	let size = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > maxBytes) {
				await reader.cancel();
				throw new Error(`download exceeds ${maxBytes} bytes`);
			}
			chunks.push(Buffer.from(value));
		}
	} finally {
		reader.releaseLock();
	}
	return Buffer.concat(chunks, size);
}

function nowMs() {
	return Date.now();
}

function filterByQuery(items, query, collection) {
	const term = typeof query === 'string' ? query.trim().toLowerCase() : '';
	if (!term) return items;
	return items.filter((item) =>
		(collection && item.collection === collection) ||
		`${item.id} ${item.install?.slug ?? ''} ${item.install?.repo ?? ''} ${item.owner ?? ''} ${item.name} ${item.title} ${item.summary} ${item.category ?? ''}`.toLowerCase().includes(term),
	);
}

function clip(text, limit) {
	if (typeof text !== 'string') return '';
	const flat = text.replace(/\s+/g, ' ').trim();
	return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat;
}

const featuredRepos = new Map(featuredCollections.map(({ repo }) => [repo.toLowerCase(), repo]));
const featuredSearchAliases = new Map([['superpower', 'obra/superpowers']]);

export function skillMarketSearch(query) {
	const text = typeof query === 'string' ? query.trim() : '';
	const githubPath = /^https?:\/\/(?:www\.)?github\.com\/([\w.-]+\/[\w.-]+)(?=[/?#]|$)/i.exec(text)?.[1];
	const repo = parseRepoRef(githubPath ?? text);
	const normalized = repo?.repo ? `${repo.owner}/${repo.repo}` : text;
	const term = normalized.toLowerCase();
	const exact = featuredRepos.get(term) ?? featuredRepos.get(featuredSearchAliases.get(term));
	if (exact || term.includes('/') || term.length < 3) return { query: normalized, collection: exact };
	const names = [...featuredRepos].filter(([key]) => key.split('/')[1] === term);
	return { query: normalized, collection: names.length === 1 ? names[0][1] : undefined };
}

const featuredSkills = new Map(featuredCollections.flatMap(({ repo, root, ref, skills }) =>
	skills.map(({ name, title, description }) => {
		const dir = `${root}/${name}`;
		const id = `github:${repo}:${dir}`;
		const repository = `https://github.com/${repo}`;
		return [id, {
			id, source: 'github', name, title, summary: clip(description, 240),
			collection: repo, repository,
			icon: githubOwnerIcon(repo.split('/')[0]),
			pageUrl: `${repository}/tree/${ref}/${dir}`,
			installable: true,
			install: { kind: 'github-dir', repo, dir, ref },
		}];
	})));

export const FEATURED_GITHUB_SKILL_COUNT = featuredSkills.size;
export const featuredGithubSkill = id => featuredSkills.get(id);

export function withFeaturedGithubSkills(rows, query = '') {
	const discovered = rows.filter(row => {
		if (row.source !== 'github') return true;
		const repository = row.install?.repo;
		if (typeof repository !== 'string') return true;
		const repo = featuredRepos.get(repository.toLowerCase());
		if (!repo) return true;
		const dir = row.install.dir;
		// The repository row assumes a root SKILL.md, and code search can
		// return the same child as the verified collection.
		return dir !== '' && !featuredSkills.has(`github:${repo}:${dir}`);
	});
	const search = skillMarketSearch(query);
	return discovered.concat(filterByQuery([...featuredSkills.values()], search.query, search.collection));
}

async function fetchWithTimeout(url, { headers = {}, timeout = REQUEST_TIMEOUT_MS, fetchImpl = fetch } = {}) {
	const response = await fetchImpl(url, {
		headers: { 'user-agent': 'dsh-overall-mcp skill market', ...headers },
		signal: AbortSignal.timeout(timeout),
	});
	return response;
}

async function readJson(response, label) {
	const text = await response.text();
	if (!response.ok) {
		// ClawHub sends plain text errors; GitHub sends JSON. Either way the
		// first line is the only part worth putting in front of a person.
        const error = new Error(`${label} returned ${response.status}: ${clip(text, 200) || 'no body'}`);
        error.status = response.status;
        const remaining = response.headers?.get?.('x-ratelimit-remaining');
        error.rateLimited = response.status === 429 || (remaining != null && remaining !== '' && Number(remaining) === 0)
          || /API rate limit exceeded|secondary rate limit/i.test(text);
        const reset = Number(response.headers?.get?.('x-ratelimit-reset')) * 1000;
        const wait = Number(response.headers?.get?.('retry-after')) * 1000;
        if (reset > Date.now()) error.retryAt = reset;
        else if (wait > 0) error.retryAt = Date.now() + wait;
        throw error;
	}
	try {
		return JSON.parse(text);
	} catch {
		throw new Error(`${label} returned ${response.status} but not JSON: ${clip(text, 120)}`);
	}
}

/* ------------------------------------------------------------------ clawhub */

function clawhubItem(raw) {
	const owner = typeof raw.ownerHandle === 'string' ? raw.ownerHandle : '';
	const slug = typeof raw.slug === 'string' ? raw.slug : '';
	if (!slug) return null;
	const version = raw.latestVersion && typeof raw.latestVersion.version === 'string' ? raw.latestVersion.version : raw.version;
	const stats = raw.stats && typeof raw.stats === 'object' ? raw.stats : {};
	return {
		id: `clawhub:${owner ? `${owner}/` : ''}${slug}`,
		source: 'clawhub',
		name: slug,
		...skillArtwork(raw),
		title: typeof raw.displayName === 'string' && raw.displayName ? raw.displayName : slug,
		summary: clip(raw.summary ?? raw.description ?? '', 240),
		version: typeof version === 'string' ? version : undefined,
		updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : undefined,
		downloads: Number.isFinite(stats.downloads) ? stats.downloads : undefined,
		stars: Number.isFinite(stats.stars) ? stats.stars : undefined,
		topics: Array.isArray(raw.topics) ? raw.topics.filter((t) => typeof t === 'string').slice(0, 6) : [],
		pageUrl: owner ? `https://clawhub.ai/${owner}/skills/${slug}` : undefined,
		installable: true,
		install: { kind: 'clawhub-zip', owner: owner || undefined, slug, version: typeof version === 'string' ? version : undefined },
		installNote: '安装时从 ClawHub 取官方分发的 ZIP',
	};
}

async function clawHubSkill({ slug, owner }, fetchImpl) {
	if (typeof slug !== 'string' || !slug || slug.length > 200) throw new Error('技能来源缺少有效标识');
	const url = `${CLAWHUB_BASE}/api/v1/skills/${encodeURIComponent(slug)}${owner ? `?ownerHandle=${encodeURIComponent(owner)}` : ''}`;
	const body = await readJson(await fetchWithTimeout(url, { fetchImpl, timeout: 8000 }), 'ClawHub skill');
	if (body?.skill?.slug !== slug) throw new Error('来源返回的技能标识不匹配');
	if (owner && (typeof body?.owner?.handle !== 'string' || body.owner.handle.toLowerCase() !== owner.toLowerCase())) {
		throw new Error('来源返回的技能发布者不匹配');
	}
	return body;
}

export function clawHubArtwork(body, version) {
	const { skill, owner, latestVersion } = body;
	const avatar = githubAvatar(owner?.image);
	const text = typeof skill.description === 'string' && (!version || version === latestVersion?.version)
		? skill.description.slice(0, 32768) : '';
	return {
		...(avatar ? { ownerAvatar: avatar } : {}),
		...skillArtwork(parseFrontmatter(text), text),
		...skillArtwork(skill),
	};
}

async function loadClawhub({ refresh = false, query, limit, state }) {
	const cached = state.clawhub;
	if (!refresh && cached && cached.limit >= limit && nowMs() - cached.at < CLAWHUB_TTL_MS && !cached.query && !query) return cached;
	let url;
	if (query) {
		url = `${CLAWHUB_BASE}/api/v1/search?q=${encodeURIComponent(query)}&limit=${limit}`;
	} else {
		url = `${CLAWHUB_BASE}/api/v1/skills?limit=${limit}&sort=downloads&nonSuspiciousOnly=true`;
	}
	const body = await readJson(await fetchWithTimeout(url, { fetchImpl: state.fetch }), 'ClawHub');
	const raw = body?.items ?? body?.results;
	if (!Array.isArray(raw)) throw new Error('ClawHub 未返回有效的技能列表');
	const items = raw.map(clawhubItem).filter(Boolean);
	const next = { at: nowMs(), query: query || '', limit, items, total: Number.isFinite(body.total) ? body.total : undefined, nextCursor: body.nextCursor ?? null };
	if (!query) state.clawhub = next;
	return next;
}

async function clawhubFiles(item, state) {
	const target = item.install || {};
	const params = new URLSearchParams({ slug: target.slug });
	if (target.owner) params.set('ownerHandle', target.owner);
	if (target.version) params.set('version', target.version);
	const response = await fetchWithTimeout(`${CLAWHUB_BASE}/api/v1/download?${params}`, {
		timeout: 60000,
		fetchImpl: state.fetch,
	});
	const type = response.headers.get('content-type') || '';
	if (type.includes('application/json')) {
		// GitHub-backed ClawHub skills hand off instead of proxying bytes.
		const body = await readJson(response, 'ClawHub download');
		throw new Error(
			`这个技能托管在 GitHub，ClawHub 只给转交信息：${clip(body.repo || body.sourceRef || 'unknown', 80)}`,
		);
	}
	if (!response.ok) {
		throw new Error(`ClawHub download returned ${response.status}: ${clip(await response.text(), 200)}`);
	}
	const buffer = await readDownload(response);
	const { files, skipped, error } = readZipFiles(buffer);
	if (error) throw new Error(`archive unreadable: ${error}`);
	if (skipped.some((entry) => entry.reason !== 'filtered')) throw new Error(`archive contains refused entries: ${skipped.map((entry) => `${entry.name}: ${entry.reason}`).join('; ')}`);
	if (!files.some((file) => file.path === 'SKILL.md')) {
		throw new Error('archive has no SKILL.md at its root');
	}
	return { files, skipped };
}

/* ----------------------------------------------------------------- official */

async function githubJson(url, label, state) {
	const headers = { accept: 'application/vnd.github+json' };
	if (state.token) headers.authorization = `Bearer ${state.token}`;
	const response = await fetchWithTimeout(url, { headers, fetchImpl: state.fetch });
	return readJson(response, label);
}

async function loadOfficial({ refresh = false, state }) {
	const cached = state.official;
	if (!refresh && cached && nowMs() - cached.at < OFFICIAL_TTL_MS) {
		return { ...cached, total: cached.items.length };
	}
	const listing = await githubJson(
		`https://api.github.com/repos/${OFFICIAL_REPO}/contents/skills`,
		'Official skills listing',
		state,
	);
	if (!Array.isArray(listing)) throw new Error('Anthropic 目录响应格式无效');
	const dirs = listing.filter((entry) => entry.type === 'dir').map((entry) => entry.name);
	const items = new Array(dirs.length);
	let next = 0;
	async function describe(name) {
		let meta = {};
		let manifest;
		let descriptionError;
		try {
			const raw = await fetchWithTimeout(
				`https://raw.githubusercontent.com/${OFFICIAL_REPO}/main/skills/${name}/SKILL.md`,
				{ fetchImpl: state.fetch },
			);
			if (!raw.ok) throw new Error('HTTP ' + raw.status);
			manifest = await raw.text();
			meta = parseFrontmatter(manifest);
		} catch (error) {
			descriptionError = '读取 ' + name + '/SKILL.md 失败：' + clip(error.message, 160);
		}
		return {
			...(descriptionError ? { descriptionError } : {}),
			id: `official:${name}`,
			source: 'official',
			name,
			...skillArtwork(meta, manifest),
			title: typeof meta.name === 'string' && meta.name ? meta.name : name,
			summary: clip(meta.description ?? '', 240),
			pageUrl: `https://github.com/${OFFICIAL_REPO}/tree/main/skills/${name}`,
			installable: true,
			install: { kind: 'github-dir', repo: OFFICIAL_REPO, dir: `skills/${name}`, ref: 'main' },
			installNote: '安装时从 anthropics/skills 取这个目录的文件',
		};
	}
	await Promise.all(Array.from({ length: Math.min(4, dirs.length) }, async () => {
		while (next < dirs.length) {
			const slot = next++;
			items[slot] = await describe(dirs[slot]);
		}
	}));
	state.official = { at: nowMs(), items, total: items.length };
	return state.official;
}

/* ----------------------------------------------------------------- skillhub */

/**
 * One SkillHub row, as the API sends it.
 *
 * SkillHub keeps the Chinese description next to the English one; the panel is
 * Chinese, so prefer it and fall back only when it is empty.
 */
function skillhubItem(raw) {
	const slug = typeof raw?.slug === 'string' ? raw.slug : '';
	const name = typeof raw?.name === 'string' && raw.name ? raw.name : slug;
	const description = String(raw?.description_zh || raw?.description || '').trim();
	const updated = Number(raw?.updated_at);
	return {
		id: `skillhub:${slug}`,
		source: 'skillhub',
		name,
		...skillArtwork(raw),
		title: name,
		summary: clip(description, 240),
		version: typeof raw?.version === 'string' ? raw.version : undefined,
		owner: typeof raw?.ownerName === 'string' ? raw.ownerName : undefined,
		downloads: raw?.downloads != null && raw.downloads !== '' && Number.isFinite(Number(raw.downloads)) ? Number(raw.downloads) : undefined,
		stars: raw?.stars != null && raw.stars !== '' && Number.isFinite(Number(raw.stars)) ? Number(raw.stars) : undefined,
		category: typeof raw?.category === 'string' ? raw.category : undefined,
		verified: raw?.verified === true,
		updatedAt: Number.isFinite(updated) && updated > 0 ? updated : undefined,
		pageUrl: skillSourcePage({ source: 'skillhub', pageUrl: raw?.homepage }),
		installable: Boolean(slug),
		install: slug ? { kind: 'skillhub-zip', slug, version: typeof raw?.version === 'string' ? raw.version : undefined } : undefined,
	};
}

/**
 * List or search SkillHub.
 *
 * One endpoint does both: `keyword` turns the listing into a search. It pages
 * by number (`page`/`pageSize`, at most 100 per page) and reports a real
 * `total`, unlike ClawHub's cursor.
 */
async function loadSkillhub({ refresh = false, state, query, limit }) {
	const cached = state.skillhub;
	if (!refresh && !String(query ?? '').trim() && cached && cached.limit >= limit && nowMs() - cached.at < SKILLHUB_TTL_MS) {
		return { at: cached.at, items: cached.items.slice(0, limit), total: cached.total, nextCursor: null };
	}
	const params = new URLSearchParams({
		page: '1',
		pageSize: String(Math.min(Math.max(limit, 1), 100)),
		sortBy: 'downloads',
		order: 'desc',
	});
	const needle = String(query ?? '').trim();
	if (needle) params.set('keyword', needle);
	const response = await fetchWithTimeout(`${SKILLHUB_BASE}/api/skills?${params}`, { fetchImpl: state.fetch });
	const body = await readJson(response, 'SkillHub');
	if (!Array.isArray(body?.data?.skills)) throw new Error('SkillHub 未返回有效的技能列表');
	const rows = body.data.skills;
	const items = rows.map(skillhubItem).filter((item) => item.name);
	const total = Number(body?.data?.total);
	// Only the unfiltered listing is cached: a cached search answer would go
	// stale per keyword, and the keyword is what the user typed.
	if (!needle) state.skillhub = { at: nowMs(), items, total: Number.isFinite(total) ? total : items.length, limit };
	return { at: nowMs(), items: filterByQuery(items, needle), total: Number.isFinite(total) ? total : items.length, nextCursor: null };
}

/**
 * Drop the single wrapping folder some archives come with.
 *
 * `<slug>/SKILL.md` and `SKILL.md` both mean the same thing to us; installing
 * the first one verbatim would bury the skill one level too deep.
 */
function stripSingleRoot(files) {
	if (!files.length) return files;
	if (files.some((file) => file.path === 'SKILL.md')) return files;
	const tops = new Set(files.map((file) => file.path.split('/')[0]));
	if (tops.size !== 1) return files;
	const [top] = [...tops];
	if (!files.some((file) => file.path === `${top}/SKILL.md`)) return files;
	return files.map((file) => ({ ...file, path: file.path.slice(top.length + 1) }));
}

class SkillhubIdentityError extends Error {}

function skillhubPage(item) {
	const page = skillSourcePage({ source: 'skillhub', pageUrl: item.pageUrl });
	return /^https:\/\/(?:skillhub\.cn\/skills\/[\w.-]+|clawhub\.ai\/[\w.-]+\/skills)\/[\w.-]+\/?$/.test(page)
		? page.replace(/\/$/, '') : undefined;
}

function verifySkillhubPublisher(item, listing, download = false) {
	const slug = item.install?.slug ?? item.slug ?? item.name;
	const rows = listing.items.filter(row => row.install?.slug === slug);
	if (item.id && item.id !== 'skillhub:' + slug) throw new SkillhubIdentityError('SkillHub 技能标识与安装信息不一致，请重新收录');
	if (!rows.length) throw new SkillhubIdentityError('SkillHub 搜索未返回该标识，请核对来源页或重新收录');
	const page = skillhubPage(item);
	const matches = rows.filter(row => (!item.owner || row.owner === item.owner) && (!page || skillhubPage(row) === page));
	if (matches.length > 1 || (download && rows.length > 1)) {
		throw new SkillhubIdentityError('SkillHub 存在同名技能，无法唯一确认归属，请核对来源页');
	}
	const match = matches[0];
	const candidate = match ?? (rows.length === 1 ? rows[0] : undefined);
	if (/^deleted_user_/i.test(candidate?.owner)) {
		throw new SkillhubIdentityError('SkillHub 已将发布者账号标记为删除，请核对来源页');
	}
	if (!item.owner && !page) throw new SkillhubIdentityError('缺少可核对的 SkillHub 发布者信息，请重新收录');
	if (!match) throw new SkillhubIdentityError('SkillHub 发布者或来源页与本地记录不一致，请核对来源页后重新收录');
	return match;
}

async function skillhubFiles(item, state) {
	const install = item.install ?? {};
	const slug = install.slug || item.name;
	const listing = await loadSkillhub({ refresh: true, state, query: slug, limit: 100 });
	verifySkillhubPublisher(item, listing, true);
	const response = await fetchWithTimeout(`${SKILLHUB_BASE}/api/v1/download?slug=${encodeURIComponent(slug)}`, {
		timeout: 60000,
		fetchImpl: state.fetch,
	});
	if (!response.ok) {
		const text = clip(await response.text().catch(() => ''), 200);
		throw new Error(`SkillHub download returned ${response.status}: ${text}`);
	}
	const bytes = await readDownload(response);
	// A missing slug still answers 200 with a zip-shaped body on this host, so
	// the archive has to prove itself: a skill is a directory with SKILL.md.
	const unpacked = readZipFiles(bytes);
	if (unpacked.error) throw new Error(`SkillHub 包解不开：${unpacked.error}`);
	if (unpacked.skipped.some((entry) => entry.reason !== 'filtered')) throw new Error('SkillHub 包含不安全或不可读取的文件');
	const root = stripSingleRoot(unpacked.files);
	if (!root.some((file) => file.path === 'SKILL.md')) {
		throw new Error('SkillHub 下载回来的包里没有 SKILL.md，这个 slug 可能不存在');
	}
	return { files: root, skipped: unpacked.skipped };
}

/* ------------------------------------------------------------------- github */

function parseRepoRef(value) {
	if (typeof value !== 'string') return null;
	const match = /^(?:https?:\/\/github\.com\/)?([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/?$/.exec(value.trim());
	if (!match) return null;
	return { owner: match[1], repo: match[2].replace(/\.git$/, '') };
}

function rememberGithub(cache, key, items) {
	cache.delete(key);
	cache.set(key, { at: nowMs(), items });
	if (cache.size > 64) cache.delete(cache.keys().next().value);
}

function githubListKey(authenticated, term, limit) {
    return 'github:' + (authenticated ? 'code' : 'repositories') + ':' + term + ':' + limit;
}

async function loadGithub({ refresh = false, state, query, limit }) {
	const term = query && query.trim() ? query.trim() : 'agent-skills';
	const authenticated = state.isGithubAuthenticated();
	const key = githubListKey(authenticated, term, limit);
	const cached = state.github.get(key);
	if (!refresh && cached && nowMs() - cached.at < GITHUB_TTL_MS) {
		return { at: cached.at, items: cached.items, total: cached.items.length, nextCursor: null };
	}

	// A code search finds individual skills but needs a token; without one we
	// fall back to repositories and then look inside for SKILL.md.
	if (authenticated) {
		const url = `https://api.github.com/search/code?q=${encodeURIComponent(`filename:SKILL.md ${term}`)}&per_page=${limit}`;
		const body = await githubJson(url, 'GitHub code search', state);
		const items = (body.items || []).map((hit) => {
			const repo = hit.repository || {};
			const filePath = typeof hit.path === 'string' ? hit.path : '';
			const dir = filePath.replace(/\/?SKILL\.md$/i, '');
			return {
				id: `github:${repo.full_name}:${dir || '.'}`,
				source: 'github',
				name: dir ? path.posix.basename(dir) : repo.name,
				title: dir ? path.posix.basename(dir) : repo.name,
				summary: clip(path.posix.dirname(dir) === '.' ? repo.name : `${dir} · ${repo.full_name}`, 120),
				repo: repo.full_name,
				icon: githubOwnerIcon(repo.owner?.login ?? repo.full_name?.split('/')[0]),
				pageUrl: hit.html_url,
				installable: true,
				install: { kind: 'github-dir', repo: repo.full_name, dir, ref: repo.default_branch },
				installNote: '安装时从这个仓库取该目录的文件',
			};
		});
		rememberGithub(state.github, key, items);
		return { at: nowMs(), items, total: Number.isFinite(body.total_count) ? body.total_count : items.length, nextCursor: null };
	}

	const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(`topic:agent-skills ${term === 'agent-skills' ? '' : term}`.trim())}&sort=stars&per_page=${Math.min(limit, 20)}`;
	const body = await githubJson(url, 'GitHub repository search', state);
	const items = (body.items || []).map((repo) => ({
		id: `github:${repo.full_name}`,
		source: 'github',
		name: repo.name,
		title: repo.full_name,
		icon: githubOwnerIcon(repo.owner?.login ?? repo.full_name?.split('/')[0]),
		summary: clip(repo.description || '', 200),
		stars: Number.isFinite(repo.stargazers_count) ? repo.stargazers_count : undefined,
		updatedAt: repo.pushed_at ? Date.parse(repo.pushed_at) : undefined,
		pageUrl: repo.html_url,
		installable: true,
		install: { kind: 'github-dir', repo: repo.full_name, dir: '', ref: repo.default_branch },
		installNote: '选择仓库中的技能目录后安装',
	}));
	rememberGithub(state.github, key, items);
	return { at: nowMs(), items, total: Number.isFinite(body.total_count) ? body.total_count : items.length, nextCursor: null };
}

/* ---------------------------------------------------------------- github i/o */

function installedSkillTarget(skill) {
	const id = skill.marketId;
	if (!id) return { reason: '未记录市场来源' };
	if (id.startsWith('github:') || id.startsWith('official:')) {
		const github = /^github:([\w.-]+\/[\w.-]+)(?::(.*))?$/.exec(id);
		const official = /^official:([\w-]+)$/.exec(id);
		const repo = github?.[1] ?? (official ? OFFICIAL_REPO : null);
		const dir = official ? `skills/${official[1]}` : github?.[2] === '.' ? '' : github?.[2] ?? '';
		if (!repo || repo.split('/').some(part => part === '.' || part === '..')
			|| (dir && dir.split('/').some(part => !part || part === '.' || part === '..'))) {
			return { reason: '未记录有效的 GitHub 技能目录' };
		}
		if (skill.marketVersionIssue) return { source: 'github', receiptError: skill.marketVersionIssue };
		if (/^[a-f\d]{40}$/i.test(skill.marketCommit ?? '')) return { source: 'github', repo, dir, ref: skill.marketCommit };
		const page = URL.parse(skill.pageUrl ?? '');
		const pin = /^\/([\w.-]+\/[\w.-]+)\/(tree|blob)\/([a-f\d]{40})(?:\/(.*))?$/i.exec(page?.pathname ?? '');
		const expected = pin?.[2] === 'blob' ? [dir, 'SKILL.md'].filter(Boolean).join('/') : dir;
		if (page?.origin !== 'https://github.com' || !pin || pin[1].toLowerCase() !== repo.toLowerCase() || (pin[4] ?? '') !== expected) {
			return { reason: '未记录可验证的 GitHub 安装提交' };
		}
		return { source: 'github', repo, dir, ref: pin[3] };
	}
	const claw = /^clawhub:([\w.-]+)\/([\w.-]+)$/.exec(id);
	const hub = /^skillhub:([\w.-]+)$/.exec(id);
	const page = URL.parse(skill.pageUrl ?? '');
	if (!claw && !(hub && page?.origin === 'https://skillhub.cn' && /^\/skills\/[^/]+\/[^/]+$/.test(page.pathname))) {
		return { reason: '缺少可核对的发布者，或来源暂不支持版本检查' };
	}
	const current = publishedVersion(skill.marketVersion);
	const receiptError = skill.marketVersionIssue ?? (!current && skill.marketVersion != null ? '凭据中的市场版本格式无效' : null);
	if (!current && !receiptError) return { reason: '未记录可比较的已安装市场版本' };
	const source = claw
		? { source: 'clawhub', owner: claw[1], slug: claw[2], current }
		: { source: 'skillhub', slug: hub[1], pageUrl: page.href, current };
	return { ...source, receiptError };
}

export function skillUpdateItem(skill, row) {
	const target = installedSkillTarget(skill);
	if (target.reason || target.receiptError || target.source !== row.source || row.id !== skill.id) {
		throw new Error('技能安装信息已变化，请重新检查');
	}
	const item = { id: skill.marketId, source: skill.marketId.split(':')[0], name: skill.name, pageUrl: skill.pageUrl, installable: true };
	if (target.source === 'github' && row.status === 'changed' && row.revision) {
		return { ...item, install: { kind: 'github-dir', repo: target.repo, dir: target.dir, ref: 'HEAD', expectedRevision: row.revision } };
	}
	if (target.source === 'clawhub' && row.status === 'newer' && compareVersions(row.latest, target.current) > 0) {
		return { ...item, ...skillArtwork(row.artwork), ownerAvatar: githubAvatar(row.artwork?.ownerAvatar),
			install: { kind: 'clawhub-zip', owner: target.owner, slug: target.slug, version: row.downloadVersion } };
	}
	throw new Error('该来源无法锁定下载版本，请打开来源页手动核对');
}

function githubSkillTreeRevision(body, dir) {
	if (body?.truncated || !Array.isArray(body?.tree)) throw new Error('GitHub 未返回完整文件树');
	const prefix = dir ? dir + '/' : '';
	const blobs = body.tree.filter(entry => entry.type === 'blob').map(entry => entry.path);
	if (!findSkillManifest(blobs, prefix)) {
		throw new Error(`GitHub 目录 ${dir || '根目录'} 未找到 SKILL.md`);
	}
	if (!dir) {
		const files = body.tree.map(({ path: filePath, mode, sha }) => {
			if (typeof filePath !== 'string' || typeof mode !== 'string' || !/^[a-f\d]{40}$/i.test(sha ?? '')) {
				throw new Error('GitHub 文件树包含无法比较的条目');
			}
			return [filePath, mode, sha];
		}).sort((a, b) => a[0].localeCompare(b[0], 'en'));
		return createHash('sha256').update(JSON.stringify(files)).digest('hex');
	}
	const revision = body.tree.find(entry => entry.type === 'tree' && entry.path === dir)?.sha;
	if (!/^[a-f\d]{40}$/i.test(revision ?? '')) throw new Error('GitHub 未返回可比较的目录版本');
	return revision;
}

async function githubTree(target, state) {
	if (!/^[\w.-]+\/[\w.-]+$/.test(target.repo) || target.repo.split('/').some(part => part === '.' || part === '..')) {
		throw new Error('无效的 GitHub 仓库标识');
	}
	const ref = target.ref || (await githubJson(`https://api.github.com/repos/${target.repo}`, 'GitHub repository', state)).default_branch;
	if (typeof ref !== 'string' || !ref) throw new Error('GitHub did not provide a default branch');
	const commit = /^[a-f\d]{40}$/i.test(ref) ? ref : (await githubJson(
		`https://api.github.com/repos/${target.repo}/commits/${encodeURIComponent(ref)}`, 'GitHub skill install commit', state,
	)).sha;
	if (typeof commit !== 'string' || !/^[a-f\d]{40}$/i.test(commit)) throw new Error('GitHub 未返回有效的 Skill 安装提交');
	const tree = await githubJson(
		`https://api.github.com/repos/${target.repo}/git/trees/${commit}?recursive=1`,
		'GitHub tree',
		state,
	);
	if (tree.truncated) throw new Error('这个仓库太大，GitHub 截断了文件列表，无法按目录安装');
	if (!Array.isArray(tree.tree)) throw new Error('GitHub 未返回完整文件树');
	if (target.expectedRevision && githubSkillTreeRevision(tree, target.dir) !== target.expectedRevision) {
		throw Object.assign(new Error('上游技能目录再次变更，请重新检查更新'), { status: 409 });
	}
	const blobs = tree.tree.filter((entry) => entry.type === 'blob').map((entry) => entry.path);
	return { commit, blobs };
}

export function githubSkillDirectories(blobs) {
	const dirs = new Set();
	for (const file of blobs) {
		if (typeof file !== 'string' || path.posix.basename(file).toLowerCase() !== 'skill.md') continue;
		const parts = file.split('/');
		if (parts.some(part => !part || part === '.' || part === '..' || /[\\:\x00-\x1f]/.test(part))) continue;
		const dir = parts.slice(0, -1).join('/');
		if (dirs.has(dir)) throw new Error('同一目录中发现多个 SKILL.md，请核实仓库内容');
		dirs.add(dir);
	}
	return [...dirs].sort();
}

async function githubDirFiles(item, state) {
	const target = item.install;
	const { commit, blobs } = await githubTree(target, state);
	const prefix = target.dir ? target.dir.replace(/\/+$/, '') + '/' : '';
	if (!findSkillManifest(blobs, prefix)) throw new Error(`这个仓库在 ${target.dir || '根目录'} 里没有 SKILL.md`);
	const wanted = blobs.filter((p) => p.startsWith(prefix));
	if (wanted.length > 5000) throw new Error('skill contains more than 5000 files');
	const files = [];
	let totalBytes = 0;
	for (const filePath of wanted) {
		const raw = await fetchWithTimeout(
			`https://raw.githubusercontent.com/${target.repo}/${commit}/${filePath.split('/').map(encodeURIComponent).join('/')}`,
			{ fetchImpl: state.fetch },
		);
		if (!raw.ok) throw new Error(`raw.githubusercontent returned ${raw.status} for ${filePath}`);
		const bytes = await readDownload(raw, MAX_INSTALL_BYTES - totalBytes);
		totalBytes += bytes.length;
		files.push({ path: filePath.slice(prefix.length), bytes });
	}
	if (files.length === 0) throw new Error('目录里没有文件');
	return { files, skipped: [], commit };
}

/* -------------------------------------------------------------------- public */

export function createSkillMarket({ token, metricsAuthKey = () => token ?? '', isGithubAuthenticated = () => Boolean(token), fs: fsImpl = nodeFs, fetchImpl } = {}) {
	let state = {
		clawhub: null,
		official: null,
		skillhub: null,
		github: new Map(),
		token: token || null,
		isGithubAuthenticated,
		fetch: fetchImpl || fetch,
	};
	const fs = fsImpl;

	async function checkInstalledUpdates(skills, { signal } = {}) {
		const lookupLimit = AbortSignal.timeout(25000);
		const deadline = signal ? AbortSignal.any([signal, lookupLimit]) : lookupLimit;
		const lookupState = { ...state, fetch: (url, init) => state.fetch(url, {
			...init, signal: init?.signal ? AbortSignal.any([init.signal, deadline]) : deadline,
		}) };
		const lookups = new Map();
		function once(key, request) {
			if (!lookups.has(key)) lookups.set(key, request());
			return lookups.get(key);
		}
		const entries = [];
		const skipped = {};
		const skippedEntries = [];
		const tasks = [];
		for (const skill of skills) {
			const target = installedSkillTarget(skill);
			if (target.reason) {
				skipped[target.reason] = (skipped[target.reason] ?? 0) + 1;
				skippedEntries.push({ id: skill.id, name: skill.name, root: skill.root, reason: target.reason });
			}
			else tasks.push({ skill, target });
		}
		let index = 0;
		await Promise.all(Array.from({ length: Math.min(4, tasks.length) }, async () => {
			while (index < tasks.length) {
				const slot = index++;
				const { skill, target } = tasks[slot];
				const row = { name: skill.name, id: skill.id, root: skill.root, pageUrl: skill.pageUrl, source: target.source };
				try {
					if (target.receiptError) throw new Error(target.receiptError);
					if (deadline.aborted) throw new Error('本次 Skill 检查超时');
					if (target.source === 'github') {
						const tree = ref => once(`tree:${target.repo.toLowerCase()}:${ref}`, () => githubJson(
							`https://api.github.com/repos/${target.repo}/git/trees/${ref}?recursive=1`, 'GitHub skill tree', lookupState));
						const [installed, latest] = await Promise.all([tree(target.ref), tree('HEAD')]);
						const currentRevision = githubSkillTreeRevision(installed, target.dir);
						const latestRevision = githubSkillTreeRevision(latest, target.dir);
						entries[slot] = { ...row, current: target.ref.slice(0, 7), revision: latestRevision, status: currentRevision === latestRevision ? 'current' : 'changed' };
						continue;
					}
					let version;
					if (target.source === 'clawhub') {
						const body = await once(`clawhub:${target.owner.toLowerCase()}/${target.slug}`, () => clawHubSkill(target, lookupState.fetch));
						version = body.latestVersion?.version;
						row.artwork = clawHubArtwork(body, version);
					} else {
						const listing = await once(`skillhub:${target.slug}`, () => loadSkillhub({
							refresh: true, state: lookupState, query: target.slug, limit: 100,
						}));
						version = verifySkillhubPublisher(target, listing).version;
					}
					const latest = publishedVersion(version);
					if (!latest) throw new Error('上游未返回可比较的版本号');
					const status = compareVersions(latest, target.current) > 0 ? 'newer' : 'current';
					entries[slot] = { ...row, current: target.current, latest, downloadVersion: version, status };
				} catch (error) {
					entries[slot] = { ...row, status: 'failed', error: deadline.aborted ? '本次 Skill 检查超时' : clip(error?.cause?.message ?? error?.message, 240) || '无法读取上游版本' };
				}
			}
		}));
		return {
			checked: tasks.length, skipped, skippedEntries, entries,
			current: entries.filter(row => row.status === 'current').length,
			updatable: entries.filter(row => row.status === 'newer' || row.status === 'changed').length,
			failed: entries.filter(row => row.status === 'failed').length,
		};
	}

    let counters = { cache: new Map(), pending: new Map() };
    const listingFailures = new Map();
    function listingKey(id, query, limit) {
        if (id === 'github') return githubListKey(authenticated, query || 'agent-skills', limit);
        return id === 'official' ? id : JSON.stringify([id, query]);
    }

    function rememberFailure(key, failure) {
        listingFailures.delete(key);
        listingFailures.set(key, failure);
        if (listingFailures.size > 64) listingFailures.delete(listingFailures.keys().next().value);
    }

    function cacheSize() {
        return state.github.size + [state.clawhub, state.official, state.skillhub].filter(Boolean).length + counters.cache.size + listingFailures.size;
    }

    function sample(state, id, query, limit) {
        if (id === 'github') return state.github.get(listingKey(id, query, limit));
        if (query && id !== 'official') return null;
        return state[id];
    }

    function samples() {
        syncIdentity();
        const entries = [];
        for (const id of SKILL_MARKET_SOURCES) {
            const row = sample(state, id, '', 60);
            const failure = listingFailures.get(listingKey(id, '', 60));
            if (row || failure) entries.push([id, {
                ...(row && { items: row.items, at: row.at, limit: row.limit, total: row.total }), ...failure,
            }]);
        }
        return entries;
    }

    function restoreSamples(entries) {
        syncIdentity();
        for (const [id, row] of entries) {
            if (!SKILL_MARKET_SOURCES.includes(id)) continue;
            const key = listingKey(id, '', 60);
            const held = sample(state, id, '', 60);
            const { error, failedAt, ...success } = row;
            if (error && failedAt > Math.max(held?.at ?? 0, listingFailures.get(key)?.failedAt ?? 0)) {
                rememberFailure(key, { error, failedAt });
            }
            if (!success.at || held?.at >= success.at) continue;
            if (success.at > listingFailures.get(key)?.failedAt) listingFailures.delete(key);
            if (id === 'github') state.github.set(key, success);
            else state[id] = success;
        }
    }

    function changedListing() {
        return Object.assign(new Error('市场请求已被新的请求替代，请重新读取'), { status: 409 });
    }
    const listingRequests = new Map();
    function clearCache() {
        listingRequests.clear();
        listingFailures.clear();
        state = { ...state, github: new Map(), clawhub: null, official: null, skillhub: null };
        counters = { cache: new Map(), pending: new Map() };
        metricsRevision++;
    }
    const metricCooldown = new Map();
    let metricAuth = metricsAuthKey();
    let authenticated = isGithubAuthenticated();
    function syncIdentity() {
        const key = metricsAuthKey();
        const active = isGithubAuthenticated();
        if (metricAuth === key && authenticated === active) return;
        metricAuth = key;
        authenticated = active;
        clearCache();
        metricCooldown.delete('github');
    }
    const METRIC_TTL_MS = 5 * 60_000;

    const metricIdentity = item => JSON.stringify([item.source, item.source === 'skillhub' ? skillhubPage(item) : null, item.owner ?? '', item.install?.owner ?? '', item.install?.repo ?? '', item.install?.slug ?? item.name, item.install?.version]);
    let metricsRevision = 0;
    function applyMetrics(items) {
        syncIdentity();
        const metricCache = counters.cache;
        if (!metricCache.size) return items;
        return items.map(item => {
            const saved = metricCache.get(item.id);
            return saved && saved.identity === metricIdentity(item) ? { ...item, ...saved.values, metrics: { at: saved.at, stale: Boolean(saved.error) || Date.now() - Date.parse(saved.at) >= METRIC_TTL_MS, ...(saved.error ? { error: saved.error } : {}), ...(saved.blocked ? { blocked: true } : {}) } } : item;
        });
    }

    // Artwork and counters come from the same verified response. Never merge a provider's install recipe.
    async function metrics({ items = [], refresh = false } = {}) {
        syncIdentity();
        const batchAuth = metricAuth;
        const { cache: metricCache, pending: metricRevision } = counters;
        const deadline = AbortSignal.timeout(15_000);
        const fetchImpl = (url, init = {}) => state.fetch(url, { ...init,
            signal: init.signal ? AbortSignal.any([deadline, init.signal]) : deadline });
        const results = {};
        const tasks = items.slice(0, 200).filter(item => !item.collection && ['clawhub', 'skillhub', 'github'].includes(item.source));
        let cursor = 0;
        await Promise.all(Array.from({ length: Math.min(4, tasks.length) }, async () => {
            while (cursor < tasks.length) {
                const item = tasks[cursor++];
                const cached = metricCache.get(item.id);
                const identity = metricIdentity(item);
                const saved = cached?.identity === identity ? cached : null;
                if (!refresh && saved && !saved.error && Date.now() - Date.parse(saved.at) < METRIC_TTL_MS) {
                    results[item.id] = { ...saved.values, metrics: { at: saved.at, stale: false } }; continue;
                }
                const revision = Symbol();
                metricRevision.set(item.id, revision);
                try {
                    if (deadline.aborted) throw new Error('本次统计更新超时，剩余条目未更新');
                    if ((metricCooldown.get(item.source) ?? 0) > Date.now()) throw new Error('来源请求次数受限，本次保留上次统计');
                    let raw;
                    let artwork;
                    if (item.source === 'clawhub') {
                        const slug = item.install?.slug || item.name;
                        const body = await clawHubSkill({ slug, owner: item.install?.owner }, fetchImpl);
                        raw = body.skill.stats;
                        artwork = clawHubArtwork(body, item.install?.version);
                    } else if (item.source === 'skillhub') {
                        const listing = await loadSkillhub({ refresh: true, state: { ...state, fetch: fetchImpl }, query: item.install?.slug || item.name, limit: 100 });
                        const match = verifySkillhubPublisher(item, listing);
                        raw = match;
                        artwork = skillArtwork(match);
                    } else {
                        const repo = parseRepoRef(item.install?.repo);
                        if (!repo) throw new Error('技能缺少有效的 GitHub 仓库标识');
                        const body = await githubJson(`https://api.github.com/repos/${repo.owner}/${repo.repo}`, 'GitHub statistics', { ...state, fetch: fetchImpl });
                        raw = { stars: body.stargazers_count };
                    }
                    const values = {};
                    for (const key of ['downloads', 'stars']) if (typeof raw?.[key] === 'number' && Number.isFinite(raw[key]) && raw[key] >= 0) values[key] = raw[key];
                    const hasCounters = Object.keys(values).length > 0;
                    const missing = ['downloads', 'stars'].filter(key => typeof (saved?.values[key] ?? item[key]) === 'number' && !(key in values));
                    const partialError = !hasCounters ? '来源未提供可用的下载量或 Star 统计'
                        : missing.length ? `来源未返回${missing.map(key => key === 'downloads' ? '下载量' : 'Star').join('、')}，保留上次数字` : null;
                    if (metricRevision.get(item.id) === revision) {
                        metricCache.delete(item.id);
                        metricsRevision++;
                        const previous = saved?.values;
                        for (const key of missing) if (previous?.[key] != null) values[key] = previous[key];
                        for (const key of ['lucide', 'ownerAvatar', 'emoji', 'icon', 'iconIssue']) {
                            if (previous?.[key] && !artwork?.[key]) values[key] = null;
                        }
                        const at = hasCounters ? new Date().toISOString() : saved?.at ?? item.lastSeen ?? null;
                        metricCache.set(item.id, { values: { ...values, ...artwork }, identity, at, ...(partialError ? { error: partialError } : {}) });
                        while (metricCache.size > 2000) { const oldest = metricCache.keys().next().value; metricCache.delete(oldest); }
                    }
                    const latest = metricCache.get(item.id);
                    const current = latest?.identity === identity ? latest : saved;
                    results[item.id] = { ...current?.values, metrics: { at: current?.at, stale: Boolean(current?.error), ...(current?.error ? { error: current.error } : {}) } };
                } catch (error) {
                    if (error.rateLimited && metricRevision.get(item.id) === revision && (item.source !== 'github' || metricsAuthKey() === batchAuth)) metricCooldown.set(item.source, error.retryAt ?? Date.now() + 60_000);
                    const latest = metricCache.get(item.id);
                    const current = latest?.identity === identity ? latest : saved;
                    const blocked = error instanceof SkillhubIdentityError || current?.blocked === true;
                    if (metricRevision.get(item.id) === revision) {
                        metricsRevision++;
                        metricCache.set(item.id, { values: current?.values ?? {}, identity, at: current?.at ?? item.lastSeen ?? null, blocked, error: String(error.message ?? error) });
                        while (metricCache.size > 2000) { const oldest = metricCache.keys().next().value; metricCache.delete(oldest); }
                    }
                    results[item.id] = { ...current?.values, metrics: { at: current?.at ?? item.lastSeen ?? null, stale: true, ...(blocked ? { blocked } : {}), error: String(error.message ?? error) } };
                } finally {
                    if (metricRevision.get(item.id) === revision) metricRevision.delete(item.id);
                }
            }
        }));
        return { items: results, requested: tasks.length, updated: Object.values(results).filter(row => !row.metrics.stale).length,
            errors: Object.entries(results).filter(([, row]) => row.metrics.error).map(([id, row]) => ({ id, message: row.metrics.error })) };
    }

    const loaders = { official: loadOfficial, clawhub: loadClawhub, skillhub: loadSkillhub, github: loadGithub };

    function requestListing(target, id, query, limit, refresh) {
        const key = listingKey(id, query, limit);
        const pending = listingRequests.get(key);
        if (pending && !refresh) {
            if (id === 'official' || pending.limit >= limit) return pending.result;
            return pending.result.then(() => {
                syncIdentity();
                if (target !== state) throw changedListing();
                return requestListing(target, id, query, limit, false);
            });
        }
        const failed = listingFailures.get(key);
        if (!refresh && failed && nowMs() < failed.failedAt + SKILL_RETRY_MS) {
            return Promise.resolve({ result: sample(target, id, query, limit), ...failed });
        }
        const isolated = { ...target, github: new Map(target.github) };
        const ticket = { limit };
        listingRequests.set(key, ticket);
        ticket.result = loaders[id]({ refresh: refresh || Boolean(failed), query, limit, state: isolated }).then(result => {
            syncIdentity();
            if (listingRequests.get(key) !== ticket) throw changedListing();
            listingFailures.delete(key);
            if (id === 'github') {
                const entry = isolated.github.get(key);
                if (entry) {
                    target.github.set(key, entry);
                    if (target.github.size > 64) target.github.delete(target.github.keys().next().value);
                }
            } else if (!query || id === 'official') target[id] = isolated[id];
            return { result, error: null };
        }, error => {
            syncIdentity();
            if (listingRequests.get(key) !== ticket) throw changedListing();
            const failure = { error: clip(error.message, 240), failedAt: nowMs() };
            rememberFailure(key, failure);
            return { result: sample(target, id, query, limit), ...failure };
        }).finally(() => {
            if (listingRequests.get(key) === ticket) listingRequests.delete(key);
        });
        return ticket.result;
    }

    function list(options) {
        syncIdentity();
        return listFrom(state, options);
    }

	async function listFrom(target, { source = 'all', query = '', limit = 20, refresh = false } = {}) {
		query = skillMarketSearch(query).query;
		const wanted = source && source !== 'all' ? [source] : SKILL_MARKET_SOURCES;
		const size = Math.min(Math.max(Number(limit) || 20, 1), 60);
        const results = await Promise.all(wanted.map(async id => {
            if (!SKILL_MARKET_SOURCES.includes(id)) {
                return { source: { id, label: id, count: 0, error: 'unknown source' }, rows: [] };
            }
            const { result, error, failedAt } = await requestListing(target, id, query, size, refresh);
            const items = result?.items ?? [];
            const rows = (id === 'official' ? filterByQuery(items, query) : items).slice(0, size);
            return { rows, source: { id, label: SKILL_MARKET_LABELS[id], count: rows.length,
                total: result?.total, cachedAt: result?.at, error, ...(error ? { stale: Boolean(result), failedAt } : {}) } };
        }));
        syncIdentity();
        if (target !== state) throw changedListing();
        const sources = results.map(result => result.source);
        const items = results.flatMap(result => result.rows);
		if (!wanted.includes('github')) return { sources, items };
		const combined = withFeaturedGithubSkills(items, query);
		const github = sources.find(row => row.id === 'github');
		github.count = combined.filter(row => row.source === 'github').length;
		github.featured = FEATURED_GITHUB_SKILL_COUNT;
		return { sources, items: combined };
	}

	async function repositorySkills(item) {
		const { repo } = item.install;
		const { commit, blobs } = await githubTree(item.install, state);
		const items = githubSkillDirectories(blobs).map(dir => {
			const name = dir ? path.posix.basename(dir) : repo.split('/')[1];
			const pageUrl = 'https://github.com/' + repo + '/tree/' + commit + (dir ? '/' + dir.split('/').map(encodeURIComponent).join('/') : '');
			return { id: 'github:' + repo + ':' + (dir || '.'), source: 'github', name, pageUrl,
				installable: true, install: { kind: 'github-dir', repo, dir, ref: commit } };
		});
		return { repo, commit, items };
	}

	async function install({ item, targetDir, signal }) {
		if (!item || !item.installable) throw new Error('这个条目不能直接安装');
		const kind = item.install && item.install.kind;
		if (kind !== 'clawhub-zip' && kind !== 'skillhub-zip' && kind !== 'github-dir') {
			throw new Error(`unknown install kind ${kind}`);
		}
		if (!targetDir || typeof targetDir !== 'string') throw new Error('no target directory');
		const reservation = process.platform === 'win32' ? path.resolve(targetDir).toLowerCase() : path.resolve(targetDir);
		if (installing.has(reservation)) throw Object.assign(new Error('skill installation is already in progress'), { status: 409 });
		installing.add(reservation);
		let stage = null;
		const refuseExisting = async () => {
			try {
				await fs.lstat(targetDir);
			} catch (err) {
				if (err.code === 'ENOENT') return;
				throw err;
			}
			throw Object.assign(new Error(`skill directory already exists: ${targetDir}`), { status: 409 });
		};
		try {
			await refuseExisting();
			const download = signal ? { ...state, fetch: (url, init) => state.fetch(url, {
				...init, signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal,
			}) } : state;
			const { files, skipped, commit } = kind === 'clawhub-zip'
				? await clawhubFiles(item, download)
				: kind === 'skillhub-zip'
					? await skillhubFiles(item, download)
					: await githubDirFiles(item, download);
			signal?.throwIfAborted();
			if (kind === 'clawhub-zip' && item.install.version) {
				const meta = files.find(file => file.path === '_meta.json');
				if (meta) {
					const receipt = JSON.parse(Buffer.from(meta.bytes).toString('utf8'));
					if (receipt.slug !== item.install.slug || receipt.version !== item.install.version) {
						throw new Error('ClawHub 包内凭据与所选技能或版本不一致');
					}
				}
			}
			const manifest = findSkillManifest(files.map(file => file.path));
			if (!manifest) {
				throw new Error('下载结果里没有 SKILL.md，不敢往 skill 目录里放');
			}
			await fs.mkdir(path.dirname(targetDir), { recursive: true });
			stage = await fs.mkdtemp(path.join(path.dirname(targetDir), `.${path.basename(targetDir)}.install-`));
			const written = [];
			for (const file of files) {
				if (file.path.toLowerCase() === SKILL_ICON_METADATA) continue;
				const filename = file.path === manifest ? SKILL_FILE : file.path;
				const destination = path.join(stage, ...filename.split('/'));
				const relative = path.relative(stage, destination);
				if (!relative || file.path.includes('\\') || file.path.includes(':') || relative.startsWith('..') || path.isAbsolute(relative)) {
					throw new Error(` refusing to write outside the target: ${file.path}`);
				}
				await fs.mkdir(path.dirname(destination), { recursive: true });
				await fs.writeFile(destination, file.bytes, { flag: 'wx' });
				written.push(filename);
			}
			const [display] = applyMetrics([item]);
			const { icon, emoji, lucide } = skillArtwork(display);
			const ownerAvatar = githubAvatar(display.ownerAvatar);
			const iconCandidates = publisherIcons(item.homepage, item.pageUrl, item.repository);
			const pageUrl = commit
				? 'https://github.com/' + item.install.repo + '/tree/' + commit + (item.install.dir ? '/' + item.install.dir.split('/').map(encodeURIComponent).join('/') : '')
				: skillSourcePage({ ...item, marketId: item.id });
			if (item.id || pageUrl || icon || emoji || lucide || ownerAvatar || iconCandidates.length) {
				// Keep the catalog identity and page even when no artwork exists.
				await fs.writeFile(path.join(stage, SKILL_ICON_METADATA), JSON.stringify({
					marketId: item.id, pageUrl, icon, emoji, lucide, ownerAvatar, ...(iconCandidates.length ? { iconCandidates } : {}),
					...(kind === 'clawhub-zip' && item.install.version ? { marketVersion: item.install.version } : {}),
					...(commit ? { marketCommit: commit } : {}),
				}), { flag: 'wx' });
			}
			signal?.throwIfAborted();
			await moveSkillDirectory(fs, stage, targetDir);
			stage = null;
			return { dir: targetDir, files: written, skipped: skipped.filter((entry) => entry.reason !== 'filtered').slice(0, 10) };
		} finally {
			try {
				if (stage) await fs.rm(stage, { recursive: true, force: true });
			} finally {
				installing.delete(reservation);
			}
		}
	}

	return { list, install, repositorySkills, cacheSize, clearCache, samples, restoreSamples, metrics, applyMetrics, get metricsRevision() { return metricsRevision; }, checkInstalledUpdates, sources: SKILL_MARKET_SOURCES };
}

export const _internal = { verifySkillhubPublisher, skillhubItem, clawhubItem, frontmatter: parseFrontmatter, parseRepoRef };
