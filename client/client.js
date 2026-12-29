// client/client.js — dsh-overall-mcp client plugin (web / desktop).
//
// Client plugin format verified against @deepseek-ai/dsh-client-ui-sidebar and
// @deepseek-ai/dsh-client-ui-layout: registered via
// window.__ModuleLoader__.load({id, factory}), factory(require) returns exports
// with `inject` and `apply(ctx)`. The page is one entry in the left rail: an
// icon row in the sidebar's `sidebar.panellist` LIST slot plus the panel
// component in the layout's KEYED `main` slot, both under one id and both
// wrapped in `slots.inject` like every other registration.
//
// Why the rail and not Settings: Settings keeps only the read-only plugin
// inventory, and a host surface that owns its own dismissal has no room for a
// page with its own tabs, search box and list. The rail is where the built-in
// 插件 and 任务 pages live, so this is the surface a page like this belongs to.
//
// Two tabs:
//   「已注册」 — servers grouped by import source (collapsible, per-group switch)
//   「MCP 市场」— live discovery of available MCP servers from the public
//                 catalogs (official registry / Smithery / Docker Hub /
//                 awesome-remote-mcp-servers / awesome-mcp-servers)
//
// Host API (Connection-authenticated same-origin fetch routes, index.js). The
// list below is what this page actually calls:
//   GET  /api/overall-mcp/servers
//   GET  /api/overall-mcp/scan
//   GET/POST /api/overall-mcp/catalog           { query?, source?, limit?, refresh? }
//   GET/POST /api/overall-mcp/install-evidence   { force? } — POST starts a walk
//   GET/POST /api/overall-mcp/repo-stats        { refresh? }
//   GET/POST /api/overall-mcp/repo-media        { repo }
//   POST /api/overall-mcp/install               { item, overwrite? }
//   POST /api/overall-mcp/favorite              { key, on? }
//   GET  /api/overall-mcp/favorites
//   POST /api/overall-mcp/set-enabled           { name, enabled, slot?, from? }
//   POST /api/overall-mcp/set-source-enabled    { source, enabled }
//   POST /api/overall-mcp/mcp/updates
//   POST /api/overall-mcp/skills/updates
//   POST /api/overall-mcp/skills/change
//   GET  /api/overall-mcp/skills/trash
//   POST /api/overall-mcp/skills/restore
//   GET  /api/overall-mcp/self?refresh=1
//   POST /api/overall-mcp/self-update
//   POST /api/overall-mcp/update                { name, slot?, from? }
//   POST /api/overall-mcp/remove                { name, slot?, from? }

window.__ModuleLoader__.load({
	id: "dsh-overall-mcp",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		var react = require("react");
		var createElement = react.createElement;
		var useState = react.useState;
		var useEffect = react.useEffect;
		var useMemo = react.useMemo;
		var useRef = react.useRef;

		const API = "/api/overall-mcp";
		// Shown in the page head's version chip. The bundle cannot read
		// package.json at runtime, so `tools/client-smoke.mjs` asserts the two
		// stay equal — a version chip that lies is worse than no chip. That
		// probe also checks CHANGELOG.md's newest section is this version, since
		// a release note that stops at an older build tells a reader what
		// changed in code they are not running.
		const CLIENT_VERSION = "1.6.2";
		// Where 「点个 star」 points. A constant, not a config: it is this
		// plugin's own repository, and a panel that could be pointed at another
		// repository would be asking for a star it does not deserve.
		const REPO_URL = "https://github.com/YunzhouLi-hub/dsh-overall-mcp";
		// Where a reader without a local `gh` login can get a credential by hand.
		// `read:user` is the only scope the plugin uses (it asks who the token
		// belongs to); the prefilled description is what the token list will show
		// months later, when nobody remembers which tool created it.
		const GH_TOKEN_URL = "https://github.com/settings/tokens/new?scopes=read:user&description=dsh-overall-mcp";
		// The bundle's npm package name — what the profile lists in its
		// `dsh.profile.bundles` and what its bundle page is keyed by. The
		// bundle cannot read package.json at runtime, so `tools/client-smoke.mjs`
		// asserts the two stay equal; a name that drifts is a plugin nobody can
		// find rather than one that fails loudly.
		const BUNDLE_NAME = "dsh-overall-mcp";
		// The rail entry and the page it opens are two halves of one key: the
		// id below is also the `key` of our `main` registration, and `main` is
		// the root-scope keyed slot the centre column renders. Selecting a
		// panel whose `main` key does not exist throws, so the two cannot be
		// allowed to drift apart.
		const PANEL_ID = "overall-mcp";

		// Every route answers in well under a minute except the ones that reach the
		// network or shell out (检查更新 / 更新 / 安装 / 自更新 / 扫描 / 目录与仓库
		// 拉取); those pass their own `timeoutMs`. The deadline exists because a
		// hung host used to latch the whole page: `run()` holds `busy` until its
		// promise settles, so a request that never answered left every button
		// disabled for good — no message, no way back except a reload.
		const API_TIMEOUT_MS = 30000;
		// 「检查」 may land on a mount whose handshake is still in flight — a
		// first-run `npx` is downloading the package. One click therefore
		// follows the same mount a few times instead of declaring it broken
		// mid-download; the button says 检查中… for the whole window.
		const HEALTH_ATTEMPTS = 3;
		const HEALTH_RETRY_GAP_MS = 4000;
		async function api(path, options) {
			const { timeoutMs = API_TIMEOUT_MS, ...init } = options ?? {};
			const controller = timeoutMs > 0 && typeof AbortController === "function"
				? new AbortController() : null;
			const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
			try {
				const res = await fetch(API + path, {
					headers: { "content-type": "application/json" },
					...init,
					...(controller ? { signal: controller.signal } : {}),
				});
				let body;
				try { body = await res.json(); } catch {
					throw new Error(`${path} 返回了无法解析的 JSON（HTTP ${res.status}），请查看宿主运行日志。`);
				}
				if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error(`${path} 返回的数据结构无效，应为 JSON 对象。`);
				if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
				const route = path.split("?", 1)[0];
				const lists = { "/storage": "items", "/storage/clean": "items", "/catalog": "items", "/skills": "skills", "/mcp/usage": "usage", "/skills/usage": "usage", "/skills/market": "items", "/skills/trash": "items", "/servers": "servers", "/events": "events", "/calls": "rows" };
				if (lists[route] && !Array.isArray(body[lists[route]])) throw new Error(`${route} 返回的数据缺少有效的 ${lists[route]} 列表，请查看宿主运行日志。`);
				if (route === "/calls" && (!Array.isArray(body.rail) || !body.stats || typeof body.stats !== "object" || Array.isArray(body.stats))) throw new Error("调用记录响应缺少有效的统计或资源列表。");
				return body;
			} catch (err) {
				if (controller?.signal.aborted) {
					throw new Error(`${path} 等待超过 ${Math.round(timeoutMs / 1000)} 秒仍未响应：宿主可能正忙或已挂起，请稍后重试；若一直如此就重启 DSH。`);
				}
				throw err;
			} finally {
				if (timer !== null) clearTimeout(timer);
			}
		}

		// The client container's context, captured by `apply(ctx)` below. Link
		// handling needs two services (`sidebarRight`, `sidebarRightTabs`) that
		// this bundle does not own; reading them through `ctx.get` keeps the
		// dependency soft — a shell without them keeps working through the plain
		// `target="_blank"` fallback instead of failing to load the page.
		let hostCtx = null;

		/**
		 * Open an http(s) link the way the rest of the client does.
		 *
		 * The right Sidebar's Browser tab is the app's own surface for an
		 * external page (`ctx.sidebarRight.openTab("browser", { params: { url } })`,
		 * the documented call for client plugins), and the chat's markdown links
		 * default to it — a market card that instead threw the address at the
		 * system browser was the odd one out. It is used only when the Browser
		 * type is actually registered, because `openTab` throws for a kind
		 * nothing registered ("a wiring mistake, not a user error"), and a
		 * modified click is left completely alone: ⌘/Ctrl/Shift/Alt and the
		 * middle button are how a user asks for the platform's own behaviour.
		 *
		 * Returns nothing: the anchor keeps `target="_blank"`, so every path
		 * where this function does not act still ends in a working link.
		 */
		function publicPageUrl(href) {
			if (typeof href !== "string" || !/^https?:\/\/[^/]/i.test(href) || /[\u0000-\u0020\u007f\\]/.test(href)) return null;
			const url = URL.parse(href);
			return url && !url.username && !url.password ? url.href : null;
		}

		function openExternal(event, url) {
			if (typeof url !== "string" || !/^https?:/i.test(url)) return;
			if (event.defaultPrevented || event.button !== 0) return;
			if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
			const tabs = hostCtx?.get?.("sidebarRightTabs");
			const sidebarRight = hostCtx?.get?.("sidebarRight");
			if (!sidebarRight || typeof sidebarRight.openTab !== "function") return;
			if (tabs?.get?.("browser") === undefined) return;
			try {
				sidebarRight.openTab("browser", { params: { url } });
			} catch (err) {
				// The tab did not open, so let the anchor do what it always did.
				console.warn("overall-mcp: 侧栏浏览器打开失败，改用外部浏览器", err);
				return;
			}
			event.preventDefault();
		}

		/**
		 * Put text on the clipboard, the only two ways a page may.
		 *
		 * `navigator.clipboard` needs a secure context and can still reject (no
		 * focus); the old selection trick is the fallback. Both are tried before
		 * reporting failure, because a「已复制」that copied nothing is the one
		 * outcome worth avoiding — the caller shows the result verbatim.
		 */
		async function copyText(text) {
			try {
				if (navigator.clipboard?.writeText) {
					await navigator.clipboard.writeText(text);
					return true;
				}
			} catch {
				// Fall through to the selection trick.
			}
			try {
				const ta = document.createElement("textarea");
				ta.value = text;
				ta.setAttribute("readonly", "");
				ta.style.position = "fixed";
				ta.style.top = "-1000px";
				ta.style.opacity = "0";
				document.body.appendChild(ta);
				ta.select();
				const ok = document.execCommand?.("copy");
				document.body.removeChild(ta);
				return ok === true;
			} catch {
				return false;
			}
		}

		/** Friendly titles for the known import sources. */
		const SOURCE_LABELS = {
			"claude-desktop": "Claude Desktop",
			"claude-code": "Claude Code",
			"cursor": "Cursor",
			"vscode": "VS Code",
			"vscode-insiders": "VS Code Insiders",
			"windsurf": "Windsurf",
			"codex-cli": "Codex CLI",
			"gemini-cli": "Gemini CLI",
			"manual": "手动添加",
            "catalog:official-endpoint": "官方端点",
			"catalog:official-registry": "官方 Registry",
			"catalog:smithery": "Smithery",
			"catalog:docker-catalog": "Docker MCP Catalog",
			"catalog:github-mcp": "GitHub MCP",
			"catalog:awesome-remote": "Awesome 远程",
			"catalog:awesome-list": "Awesome 清单",
		};

		function sourceLabel(source) {
			const key = source || "manual";
			if (SOURCE_LABELS[key]) return SOURCE_LABELS[key];
			if (key.startsWith("catalog:")) return `目录 · ${key.slice("catalog:".length)}`;
			return key;
		}

		/** Market source ids (as returned by the catalog endpoint). */
		const MARKET_SOURCES = [
			["", "全部市场"],
			["official-registry", "官方 Registry"],
			["smithery", "Smithery"],
			["docker-catalog", "Docker MCP Catalog"],
			["github-mcp", "GitHub MCP"],
			["awesome-remote", "Awesome 远程"],
			["awesome-list", "Awesome 清单"],
		];

		/** Sort choices for the market listing. */
		const SORT_OPTIONS = [
			["default", "默认（多源均衡）"],
			["quality", "质量最高"],
			["installs", "使用量最多"],
			["stars", "Star 最多"],
			["updated", "最近更新"],
			["name", "名称 A→Z"],
		];

		/** Page-size choices; the market holds thousands of entries. */
		const PAGE_SIZES = [20, 50, 100];

		/** Compact source names for the per-source counters line. */
		const SOURCE_SHORT = {
			"official-registry": "官方",
			smithery: "Smithery",
			"docker-catalog": "Docker",
			"github-mcp": "GitHub",
			"awesome-remote": "远程",
			"awesome-list": "Awesome",
			// Only ever used by a filter's title: the counters line is keyed by the
			// upstream a view read, and that key is `github-mcp`.
			census: "普查",
		};

		/**
		 * The one entry in the market's 来源 filter that is not an upstream.
		 *
		 * `census` is a *view* of GitHub: the same rows, read from the local index
		 * and never from the live search (see `CENSUS_SOURCE` in `lib/catalog.js`).
		 * It stays out of MARKET_SOURCES deliberately — that list is also the 内置
		 * inventory inside the 目录源 box, where a view has no upstream of its own to
		 * report and would show up as 「未参与」 for ever.
		 */
		const CENSUS_OPTION = ["census", "本地普查（索引）"];

		// Let the host supply both themes. Early shells expose the background
		// layer without the card token, and older palettes may use the text aliases.
		const T = {
			cardBg: "var(--dsw-alias-card-fill, var(--dsw-alias-bg-layer-1, var(--dsw-alias-bg-primary, #fff)))",
			soft: "var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.08))",
			soft2: "var(--dsw-alias-interactive-bg-active, rgba(128,128,128,0.12))",
			text: "var(--dsw-alias-label-primary, var(--dsw-alias-text-primary, #18202e))",
			text2: "var(--dsw-alias-label-secondary, var(--dsw-alias-text-secondary, #526071))",
			text3: "var(--dsw-alias-label-tertiary, var(--dsw-alias-text-tertiary, #667085))",
			text4: "var(--dsw-alias-label-caption, var(--dsw-alias-text-quaternary, #a9aeb8))",
			line: "var(--dsw-alias-border-l2, rgba(114,130,167,.24))",
			line2: "var(--dsw-alias-border-l1, rgba(114,130,167,.15))",
			brand: "#4566e9",
			green: "#00b42a",
			amber: "#ff7d00",
			blue: "#165dff",
			red: "#f53f3f",
		};

		// Both resource types share the host's blue accent; status colors are
		// reserved for health and outcomes, never used to distinguish tabs.
		const MCP_SOFT = "rgba(69,102,233,.14)";
		const SKILL_ACCENT = T.brand;
		const SKILL_INK = T.brand;
		const SKILL_SOFT = MCP_SOFT;
		const SKILL_MARKET_LABELS = { clawhub: "ClawHub", official: "Anthropic 官方技能", skillhub: "SkillHub", github: "GitHub" };
		const SKILL_LINE = "rgba(69,102,233,.28)";

		const styles = {
			smallPrimary: { padding: "6px 12px", minHeight: 30, fontSize: 13, lineHeight: 1.25, fontFamily: "inherit", whiteSpace: "nowrap", flexShrink: 0, cursor: "pointer", fontWeight: 500, borderRadius: 7, border: `1px solid ${T.brand}`, background: T.brand, color: "#fff", boxShadow: "0 2px 4px rgba(69,102,233,.12)" },
			smallBtn: { padding: "5px 10px", borderRadius: 7, fontSize: 13, fontFamily: "inherit", border: `1px solid ${T.line}`, background: T.cardBg, color: T.text2, cursor: "pointer", whiteSpace: "nowrap" },
			emptyBox: { display: "grid", justifyItems: "center", gap: 10, padding: "36px 20px", border: `1px dashed ${T.line}`, borderRadius: 12, color: T.text3, textAlign: "center", fontSize: 14 },
            // Center the shared content column inside the host pane. Each tab
            // retains its own scroller inside the available height.
			page: {
				display: "flex", flexDirection: "column", gap: 8,
				fontSize: 14, lineHeight: 1.5, color: T.text,
				fontFamily: "OverallInter, 'Microsoft YaHei UI', -apple-system, BlinkMacSystemFont, 'Segoe UI', 'Microsoft YaHei', sans-serif",
				height: "100%", boxSizing: "border-box", overflow: "hidden",
				width: "100%", maxWidth: 1120, marginInline: "auto", minWidth: 0,
				minHeight: 0,
				containerType: "size", containerName: "omkt-panel",
				padding: "calc(12px + var(--dsh-frame-top-clearance, 0px)) clamp(14px, 1.6vw, 24px) 12px",
			},
			// A tab's own body. It used to reuse `page`, which put a second
			// 1180px box, a second scroller, a second container and a second
			// 20px gutter *inside* the page — so the grid measured 40px
			// narrower than the page it sat in and its breakpoints landed a
			// band low (2 columns where 3 fit). The body only stacks its
			// children; the page above it owns width, scrolling and padding.
			//
			// Column flex for the same two reasons as `page` above, and
			// `minWidth: 0` on top of it: belt-and-braces for any ancestor that
			// still sizes it as a grid/flex item. The card wall is a multicol,
			// and a multicol's min-content is one column per `column-count` —
			// 3 x 621px in the real app, against a 1140px box.
			//
			// `flex: 1 1 auto` + `minHeight: 0` is what makes this the scroller:
			// it takes the height the page's fixed rows (head, tab bar, footer)
			// leave over, and scrolls instead of pushing the page taller.
			// `flexShrink: 0` is deliberately *not* inherited from the sheet's
			// `.omkt-page > *` rule — the inline longhand wins.
			tabBody: {
				display: "flex", flexDirection: "column", gap: 12, minWidth: 0,
				flex: "1 1 auto", flexShrink: 1, minHeight: 0, overflowY: "auto",
			},
			// The MCP market body: same box, but it does *not* scroll — its
			// chrome (search, 分类, 筛选, meta lines) is pinned and only the card
			// region inside it moves. That is why it needs its own style rather
			// than reusing `tabBody`.
			market: {
				display: "flex", flexDirection: "column", gap: 12, minWidth: 0,
				flex: "1 1 auto", flexShrink: 1, minHeight: 0, overflow: "hidden",
			},
			// The one scrolling box in the market tab. `paddingBottom` keeps the
			// last row of cards off the pager; `minWidth: 0` keeps the multicol
			// from widening the column (see `page`).
			marketScroll: {
                overflowAnchor: "none",
				flex: "1 1 auto", flexShrink: 1, minHeight: 0, overflowY: "auto",
				minWidth: 0, paddingBottom: 4,
			},
			toolbar: { display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" },
			sectionHead: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16, flexWrap: "wrap", marginBottom: 2, minHeight: 34 },
			sectionTitle: { fontSize: 24, fontWeight: 650, margin: 0, lineHeight: 1.35, letterSpacing: "-.025em" },
			sectionHint: { fontSize: 15, color: T.text3, margin: 0, lineHeight: 1.5 },
			menu: { position: "relative", flexShrink: 0 },
			menuList: { position: "absolute", top: "calc(100% + 6px)", right: 0, zIndex: 20, display: "grid", gap: 4, padding: 8, minWidth: 180, borderRadius: 10, border: `1px solid ${T.line}`, background: T.cardBg, boxShadow: "0 12px 32px rgba(20,26,40,.12)" },
			listRow: { display: "flex", gap: 14, alignItems: "center", padding: "12px 16px", borderBottom: `1px solid ${T.line2}`, minWidth: 0, background: T.cardBg },
			listMeta: { fontSize: 13, color: T.text3, minWidth: 0 },
			// ---- page head, ported from the v4 prototype ----------------------
			// Two rows: identity + actions, then the sub-line. The brand mark is
			// the only illustration in the whole page; everything else is text.
			// v4's header is two rows: identity + actions on the first, the
			// sub-line on its own row below so the outlined log button can sit
			// at its far end. Stacking all four controls into one row is what
			// made the old head read as a toolbar.
			// A compact card, not a full-width bar: it is sized by what it holds,
			// and both halves sit on the same centre line.
			// Identity left, the run of controls right, both on one centre line.
			// The card is only as wide as that row: a full-bleed header panel
			// would push the tabs down for no gain.
			// Stretch, not center: both halves then span the card's full inner
			// height, so the card is never taller than what it paints (a
			// vertically centred child leaves slack above and below itself).
			// The mark sits on a white tile, as in the prototype: on the tinted
			// panel the bare glyph reads as an icon floating in colour.
			brandTile: {
				display: "flex", alignItems: "center", justifyContent: "center",
				width: 30, height: 30, borderRadius: 10, flexShrink: 0,
				background: T.cardBg, border: "1px solid rgba(128,128,128,0.10)",
				boxShadow: "0 1px 2px rgba(20,22,28,0.05)",
			},
			// The wrapper that stacks the tinted panel over the ident line.
			headWrap: {
				display: "flex", flexDirection: "column", gap: 8, marginBottom: 4,
			},
			pageHead: {
				display: "flex", alignItems: "center", justifyContent: "space-between",
				gap: 10, flexWrap: "nowrap", minWidth: 0,
			},
			// The ident line: build facts left, the two log controls right. Small
			// and quiet on purpose — it answers "what am I looking at", not "what
			// can I press", so it reads as a caption under the panel.
			identRow: {
				display: "flex", alignItems: "center", justifyContent: "space-between",
				gap: 12, padding: "0 2px", flexWrap: "wrap",
			},
			identText: { fontSize: 12, color: T.text3, lineHeight: 1.5, minWidth: 0 },
			identActs: { display: "flex", alignItems: "center", gap: 6, flexShrink: 0 },
			// The four controls, side by side in one row on the right: the
			// identity owns the left edge, and the buttons keep the reading
			// order they are used in (rescan, updates, log, export).
			headCol: {
				display: "flex", flexDirection: "row", gap: 8,
				alignItems: "center", justifyContent: "flex-end",
				flexShrink: 0,
			},
			// Row B: the sub-line and the one outlined control that belongs with
			// it, so the first row keeps a single filled button.
			// Warnings only: it wraps to its own line under both halves.
			headSubRow: {
				display: "flex", gap: 12, alignItems: "center",
				flexWrap: "wrap", flexBasis: "100%",
			},
			// No alignSelf: the halves stretch to the card's inner height so the
			// card never paints a shorter box than it occupies (that slack was
			// exactly what the first-paint probe flagged).
			titleRow: { display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", minWidth: 0 },
			// The "&" between the two spaces, quiet enough to read as a join.
			amp: { fontWeight: 400, color: T.text3, margin: "0 3px" },
			pageTitle: { fontSize: 20, fontWeight: 700, color: T.text, lineHeight: 1.2, letterSpacing: "-.035em" },
			// v4 states the version as plain muted text beside the title, not as
			// a chip: it is a fact about the page, not a status to decode.
			versionChip: { fontSize: 13, color: T.text3, fontWeight: 400, whiteSpace: "nowrap" },
			// 「点个 star」: a capsule in the identity row. The resting look is
			// inline so a renderer without the injected sheet still shows a
			// proper pill; the hover motion lives in ensureStyles, because
			// :hover and keyframes are not things an inline style can say.
			star: {
				display: "inline-flex", alignItems: "center", gap: 5, height: 24,
				padding: "0 10px", borderRadius: 999, overflow: "hidden",
				border: `1px solid ${T.line}`, background: "rgba(255,125,0,.06)",
				color: T.text2, fontSize: 12, fontWeight: 500, lineHeight: 1,
				textDecoration: "none", whiteSpace: "nowrap", position: "relative",
				transition: "transform .16s ease, border-color .16s ease, background .16s ease, box-shadow .16s ease",
			},
			starIcon: {
				display: "block", color: T.amber, position: "relative", zIndex: 1,
				transition: "transform .24s cubic-bezier(.2,.9,.3,1.4)",
			},
			starLabel: { position: "relative", zIndex: 1 },
			pageSub: { display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap", minWidth: 0 },
			pageSubText: { margin: 0, fontSize: 12.5, color: T.text3 },
			headActs: { display: "flex", gap: 14, alignItems: "center", flexWrap: "wrap", flexShrink: 0 },
			// Floating return-to-top: it only exists once there is somewhere to
			// return from, so a short page never carries a dead control.
			toTop: {
				position: "fixed", right: 22, bottom: 22, zIndex: 40,
				width: 40, height: 40, padding: 0, borderRadius: 999,
				display: "grid", placeItems: "center", fontSize: 16, lineHeight: 1,
				border: `1px solid ${T.line}`, background: T.cardBg, color: T.text2,
				cursor: "pointer", boxShadow: "0 1px 2px rgba(0,0,0,.04)",
			},
			spacer: { marginLeft: "auto" },
			button: { padding: "8px 14px", minHeight: 36, borderRadius: 8, cursor: "pointer", fontSize: 14, fontFamily: "inherit", fontWeight: 500, border: `1px solid ${T.line}`, background: T.cardBg, color: T.text, flexShrink: 0, whiteSpace: "nowrap", boxSizing: "border-box" },
			// v4's primary is INK, not accent: exactly one filled button per
			// view, with the accent spent on links, tab rules and badges
			// instead. `T.text` on `T.cardBg` is v4's own light/dark pair
			// (#111/#fff ↔ #f2f2f2/#111) without needing a second rule.
			primary: { background: T.brand, borderColor: T.brand, color: "#fff", fontWeight: 600 },
		// Install and save wear the accent fill; the ink one belongs to
		// "rescan the host", the only verb allowed to shout that loud.
			accent: { background: T.brand, borderColor: T.brand, color: "#fff", fontWeight: 600 },
			// A row whose update is already queued or running: the row's own
			// button is where a reader looks for its state, so it reports that
			// state in place — muted and not clickable — instead of vanishing
			// from under the pointer or inviting a second click at a control
			// that is already booked.
			buttonBusy: {
				background: T.soft, borderColor: T.line, color: T.text3,
				fontWeight: 500, cursor: "default",
			},
			// v4's `.btn-text`: borderless and muted, so it never competes with
			// the one filled control beside it.
			textBtn: { padding: "6px 8px", borderRadius: 7, cursor: "pointer", fontSize: 14, fontFamily: "inherit", fontWeight: 500, border: "none", background: "transparent", color: T.text2, flexShrink: 0, whiteSpace: "nowrap" },
			// v4's `.btn-outline`, used by 导出日志 alone.
			outlineBtn: { padding: "7px 12px", borderRadius: 8, cursor: "pointer", fontSize: 14, fontFamily: "inherit", border: `1px solid ${T.line}`, background: T.cardBg, color: T.text2, display: "inline-flex", alignItems: "center", gap: 8 },
			// The user's own catalogue sources: a quiet box that only appears when
			// its row is open, so the market's chrome stays three rows deep.
			sourceBox: { border: `1px solid ${T.line}`, borderRadius: 10, padding: "8px 12px", background: T.cardBg, fontSize: 12, color: T.text2, marginBottom: 0 },
			sourceHead: {
				display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap",
			},
			sourceRow: {
				display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap",
				padding: "7px 0", borderTop: `1px solid ${T.line2}`,
			},
			sourceLabel: { fontWeight: 600, color: T.text, wordBreak: "break-all" },
			sourceUrl: { color: T.text3, wordBreak: "break-all", flex: "1 1 200px", minWidth: 0 },
			sourceInput: {
				flex: "1 1 240px", minWidth: 0, padding: "6px 10px", fontSize: 12.5,
				borderRadius: 8, border: `1px solid ${T.line}`, background: T.cardBg, color: T.text,
			},
			sourceMiniBtn: { padding: "5px 10px", minHeight: 30, borderRadius: 7, cursor: "pointer", fontSize: 13, fontFamily: "inherit", border: `1px solid ${T.line}`, background: T.cardBg, color: T.text2, flexShrink: 0, whiteSpace: "nowrap" },
			sourceMiniBtnDanger: { color: T.red },
			// ---- the two spaces -------------------------------------------
			// MCP and Skill are peers, not a filter over one list: each has its
			// own items and actions. Keep this selector distinct from the view tabs.
			spaceSwitch: { display: "flex", alignItems: "center", gap: 12, flex: "none", paddingInlineEnd: 14 },
			spacePill: { minHeight: 34, padding: "4px 2px", borderRadius: 4, cursor: "pointer", border: 0, color: T.text2, font: "inherit", fontSize: 14, fontWeight: 600, whiteSpace: "nowrap" },
			spacePillOn: { color: T.brand, fontWeight: 700 },
			// ---- skill cards ----------------------------------------------
			// A skill has no connection, no tools and no health: the card shows
			// what a person can actually judge it by — what it does, where it
			// came from, when it last changed, and the folder to open.
			skillGrid: { display: "grid", gap: 16, minWidth: 0, gridTemplateColumns: "repeat(3,minmax(0,1fr))" },
			skillCard: { padding: "5px 20px", alignItems: "center", borderBottom: `1px solid ${T.line2}`, background: T.cardBg, minWidth: 0, minHeight: 47 },
			skillMain: {
				display: "flex", flexDirection: "column", gap: 1,
				minWidth: 0, flex: "1 1 auto",
			},
			skillHead: {
				display: "flex", gap: 7, alignItems: "center", flexWrap: "wrap", minWidth: 0,
			},
			skillName: { fontSize: 16, lineHeight: 1.2, fontWeight: 600, color: T.text, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
			skillBadge: {
				fontSize: 11, padding: "1px 7px", borderRadius: 999,
				background: SKILL_SOFT, color: SKILL_INK,
				border: `1px solid ${SKILL_LINE}`, whiteSpace: "nowrap",
			},
			skillTags: { display: "flex", gap: 5, alignItems: "center", flexWrap: "wrap", marginTop: 2 },
			skillVer: { fontSize: 11.5, color: T.text3, whiteSpace: "nowrap" },
			skillDesc: { fontSize: 14, color: T.text2, lineHeight: 1.2, display: "-webkit-box", WebkitLineClamp: 1, WebkitBoxOrient: "vertical", overflow: "hidden" },
			skillMeta: {
				fontSize: 11.5, color: T.text4,
				fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
				overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
			},
			skillActs: { display: "flex", gap: 8, flexShrink: 0, alignItems: "center" },
			skillRail: {
				display: "flex", flexDirection: "column", gap: 2,
				flexShrink: 0, width: 16, paddingTop: 2,
			},
			marketStatus: { display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", padding: "10px 2px 2px", fontSize: 12, color: T.text3 },
			marketChip: {
				display: "inline-flex", alignItems: "center", gap: 5, padding: "2px 8px",
				borderRadius: 999, border: `1px solid ${SKILL_LINE}`, background: SKILL_SOFT,
				fontSize: 11, color: SKILL_INK,
			},
			marketChipBad: { borderColor: "rgba(245,63,63,.35)", background: "rgba(245,63,63,.12)", color: T.red },
			// Skill 市场（原型 v5）：提示行 → 搜索 → 筛选 → 统计行 → 两张 spotlight
			// → 卡片网格 → 脚注。只用主题变量与固定 rgba，深色主题下不会翻车。
			smHintRow: {
				display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap",
				fontSize: 12, color: T.text3, margin: "0 0 10px",
			},
			smHintChip: {
				fontSize: 11, fontWeight: 600, padding: "1px 7px", borderRadius: 6,
				background: "rgba(255,125,0,.10)", color: T.text2, border: "1px solid rgba(255,125,0,.25)",
			},
			// The search box, the filters and the count line stay at the top of the
			// tab body while the cards scroll under them. `top: 0` is the scroll
			// container's padding box, so it parks exactly at the tab edge.
			smSticky: { display: "flex", flexDirection: "column", gap: 8, paddingBottom: 0, minWidth: 0 },
			smToolbar2: { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", margin: 0 },
			// The 已注册 tabs keep their search and filter row by keeping it
			// *outside* the scrolling box: the scrollbar then belongs to the list
			// alone instead of running up beside the header. `regHeader` is that
			// non-scrolling row, `regScroll` is the box under it.
			regHeader: {
				display: "flex", flexDirection: "column", gap: 10,
				minWidth: 0, paddingBottom: 6,
				// The header is chrome above the list, and an expanded GitHub box
				// plus an update queue can outgrow a short window. Capping it and
				// letting it scroll keeps the list visible instead of collapsing it
				// to zero with the tail clipped.
				flex: "0 0 auto", maxHeight: "55%", overflowY: "auto",
			},
			regScroll: {
				flex: "1 1 auto", flexShrink: 1, minHeight: 0, overflowY: "auto",
				minWidth: 0, paddingBottom: 4,
			},
			smStat: { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 12, color: T.text3, margin: 0 },
			smChips: { display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap", marginLeft: "auto" },
			smSrcPill: {
				fontSize: 10.5, fontWeight: 620, padding: "2px 7px", borderRadius: 999,
				background: T.soft, color: T.text2, border: "1px solid transparent",
				whiteSpace: "nowrap",
			},
			smSpotlight: { display: "grid", gridTemplateColumns: "repeat(2,minmax(0,1fr))", gap: 16, marginBottom: 0 },
			smHero: { display: "flex", flexDirection: "column", gap: 10, padding: "12px 18px", borderRadius: 12, border: "1px solid rgba(69,102,233,.12)", background: "linear-gradient(115deg, rgba(69,102,233,.10), rgba(69,102,233,.045))", minWidth: 0 },
			smHeroAlt: { border: "1px solid rgba(69,102,233,.12)", background: "rgba(69,102,233,.055)" },
			smEyebrow: { display: "inline-flex", alignItems: "center", gap: 6, fontSize: 15, fontWeight: 600, color: T.brand },
			smHTitle: { fontSize: 20, lineHeight: 1.3, fontWeight: 650, color: T.text, letterSpacing: "-.02em" },
			smHDesc: { fontSize: 14, color: T.text2, lineHeight: 1.4, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
			smHFoot: { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" },
			smN: { fontSize: 12, color: T.text3, whiteSpace: "nowrap" },
			smBadge: {
				fontSize: 11, fontWeight: 600, padding: "2px 7px", borderRadius: 6,
				background: SKILL_SOFT, color: SKILL_INK, border: `1px solid ${SKILL_LINE}`,
			},
			smCard: { display: "flex", flexDirection: "column", gap: 5, padding: "10px 16px", minHeight: 150, borderRadius: 12, background: T.cardBg, border: `1px solid ${T.line}`, boxShadow: "0 2px 4px rgba(20,26,40,.035)", minWidth: 0 },
			smTop: { display: "flex", alignItems: "flex-start", gap: 10, minWidth: 0 },
			smBox: { display: "flex", flexDirection: "column", gap: 2, minWidth: 0, flex: "1 1 auto" },
			smId: {
				display: "flex", alignItems: "center", justifyContent: "center", flex: "0 0 auto",
				width: 30, height: 30, borderRadius: 9, background: SKILL_SOFT,
				color: SKILL_INK, fontWeight: 650, fontSize: 12.5,
			},
			smNm: { fontSize: 16, fontWeight: 600, lineHeight: 1.3, color: T.text, minWidth: 0, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" },
			smSrc: { fontSize: 13, color: T.text3, marginTop: 2 },
			smDesc: { fontSize: 14, lineHeight: 1.45, color: T.text2, height: "2.9em", margin: 0, display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden", overflowWrap: "anywhere" },
			smFoot: { display: "flex", gap: 8, alignItems: "center", marginTop: "auto", flexWrap: "wrap" },
			smAct: { marginLeft: "auto" },
			smNote: {
				marginTop: 14, padding: "11px 13px", borderRadius: 12,
				background: T.soft, border: "1px solid " + T.line2,
				color: T.text3, fontSize: 12, lineHeight: 1.6,
			},
			smCode: {
				fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 11.5,
				background: T.soft, borderRadius: 4, padding: "1px 5px", color: T.text2,
			},

			marketCard: {
				display: "flex", gap: 10, alignItems: "flex-start", padding: 12, minWidth: 0,
				border: "1px solid " + T.line, borderRadius: 10, background: T.cardBg,
			},
			marketName: { fontSize: 13, fontWeight: 600, color: T.text, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
			marketDesc: {
				fontSize: 12, lineHeight: 1.5, color: T.text2, margin: "2px 0 0",
				display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden",
			},
			marketMeta: { fontSize: 11, color: T.text3, marginTop: 4 },
			marketFoot: { fontSize: 12, color: T.text3, padding: "10px 2px 0", lineHeight: 1.6 },
						skillRailLetter: { fontSize: 10.5, fontWeight: 700, color: T.text4, lineHeight: 1.3 },
			// The space's body: a toolbar, one count line, then one framed group
			// per root. Groups are framed because the roots are the only real
			// hierarchy here — a flat wall of ~400 cards hides which folder a row
			// came from, and that is the one question the page exists to answer.
			skillPanel: { display: "flex", flexDirection: "column", gap: 10, minWidth: 0 },
			skillHint: { fontSize: 12, color: T.text3 },
			skillGroup: { display: "flex", flexDirection: "column", gap: 0, marginBottom: 12, border: `1px solid ${T.line}`, borderRadius: 12, background: T.cardBg },
			skillGroupHead: { display: "flex", alignItems: "center", gap: 8, padding: "10px 16px", borderBottom: `1px solid ${T.line2}`, fontSize: 12, color: T.text3, flexWrap: "wrap" },
			skillGroupTitle: {
				display: "flex", gap: 8, alignItems: "center",
				fontSize: 13, fontWeight: 650, color: T.text,
			},
			skillGroupDir: {
				fontSize: 11.5, color: T.text4, minWidth: 0,
				fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
				overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
			},
			skillGroupNote: { fontSize: 11.5, color: T.text3, marginLeft: "auto" },
			skillGroupChev: { width: 11, fontSize: 11, color: T.text3, lineHeight: 1 },
			skillGroupEmpty: { padding: 14, fontSize: 12.5, color: T.text3 },
			// One skill, opened from its card. A drawer rather than a centred
			// sheet: the list stays visible beside it, so a reader can open two in
			// a row and compare without losing their place.
			scrim: {
				position: "fixed", inset: 0, zIndex: 60, display: "flex",
				justifyContent: "flex-end", background: "rgba(15,18,24,0.30)",
			},
			drawer: {
				width: "min(520px, 92vw)", height: "100%", display: "flex", flexDirection: "column",
				background: T.cardBg, borderLeft: `1px solid ${T.line}`,
				boxShadow: "-18px 0 40px rgba(0,0,0,0.12)",
			},
			drawerHead: {
				display: "flex", gap: 12, alignItems: "flex-start", justifyContent: "space-between",
				padding: "16px 18px", borderBottom: `1px solid ${T.line}`,
			},
			drawerTitle: { display: "flex", gap: 10, alignItems: "center", minWidth: 0 },
			drawerTitleText: { display: "flex", flexDirection: "column", gap: 3, minWidth: 0 },
			drawerName: {
				fontSize: 15, fontWeight: 650, color: T.text,
				overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
			},
			drawerSub: {
				fontSize: 12, color: T.text3,
				overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
			},
			drawerBody: {
				display: "flex", flexDirection: "column", gap: 8,
				padding: "16px 18px", overflowY: "auto", flex: "1 1 auto",
			},
			drawerPara: { margin: "6px 0 0", fontSize: 12.5, color: T.text2, lineHeight: 1.65 },
			drawerFoot: {
				display: "flex", gap: 8, justifyContent: "flex-end",
				padding: "14px 18px", borderTop: `1px solid ${T.line}`,
			},
			// The skill card reuses the MCP detail sheet — same width, same
			// centring, same fact rows — so the two never look like different
			// products. Only the head layout is its own.
			skillCardHead: { display: "flex", gap: 12, alignItems: "flex-start", justifyContent: "space-between", minWidth: 0 },
			skillCardId: { display: "flex", gap: 10, alignItems: "center", minWidth: 0 },
			skillCardNames: { display: "flex", flexDirection: "column", gap: 5, minWidth: 0 },
			skillCardName: {
				fontSize: 16.5, fontWeight: 700, color: T.text,
				overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
			},
			skillCardSub: {
				fontSize: 12, color: T.text3,
				overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
			},
			skillBlock: { display: "grid", gap: 6 },
			skillBlockLab: { fontSize: 11, letterSpacing: "0.08em", color: T.text3, fontWeight: 600 },
			skillTree: {
				border: `1px solid ${T.line2}`, borderRadius: 10, background: T.soft,
				padding: "10px 12px", fontSize: 12, lineHeight: 1.7, color: T.text2,
				fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", whiteSpace: "pre-wrap",
			},
			skillHint: {
				display: "flex", gap: 8, alignItems: "flex-start", flexWrap: "wrap",
				fontSize: 11.5, lineHeight: 1.65, color: T.text3,
			},
			skillHintChip: {
				flex: "0 0 auto", padding: "1px 7px", borderRadius: 999,
				background: "rgba(240,180,41,0.16)", color: T.text, fontWeight: 500,
			},
			skillFoot: { display: "flex", gap: 8, justifyContent: "flex-end", paddingTop: 2 },
			// Removing a skill is a move into our own trash directory, and the
			// confirmation is a small centred sheet rather than a second click on
			// the card: what has to be read is the exact directory that moves —
			// a card has no room for a path, and this is the last moment the user
			// can see which of four roots the folder lives in.
			dialogScrim: {
				position: "fixed", inset: 0, zIndex: 70, display: "flex",
				alignItems: "center", justifyContent: "center", background: "rgba(15,18,24,0.34)",
			},
			dialogBox: {
				width: "min(470px, 92vw)", background: T.cardBg, borderRadius: 12,
				border: `1px solid ${T.line}`, boxShadow: "0 24px 60px rgba(0,0,0,0.18)",
				display: "flex", flexDirection: "column",
			},
			dialogHead: { padding: "16px 18px 0", fontSize: 15, fontWeight: 650, color: T.text },
			dialogBody: { padding: "10px 18px 4px", display: "flex", flexDirection: "column", gap: 8 },
			dialogLine: { fontSize: 12.5, color: T.text2, lineHeight: 1.65, wordBreak: "break-all" },
			dialogFoot: { display: "flex", gap: 8, justifyContent: "flex-end", padding: "14px 18px" },
			// The one destructive-looking button on the page. Colour, not weight:
			// it sits beside 取消 and must not read as the default action.
			dangerBtn: { color: T.red, borderColor: "rgba(245,63,63,.35)" },
			// Underline tabs: the label sits on a rule and the active rule is
			// ink, not accent. The rule is drawn by the injected sheet on
			// `.omkt-tab[aria-selected="true"]::after` rather than as an inline
			// `border-bottom: 2px solid transparent` on the inactive tab: in the
			// real app that transparent border painted *black* (the UA button
			// border colour), so both tabs looked selected at once. A pseudo
			// element that is transparent unless the tab is selected cannot do
			// that, and `aria-selected` is also what a screen reader reads.
			tabBar: { display: "flex", gap: 14, alignItems: "center", borderBottom: `1px solid ${T.line}`, marginBottom: 22, overflowX: "auto" },
			tab: { padding: "8px 12px 10px", marginRight: 8, background: "transparent", cursor: "pointer", fontSize: 16, fontWeight: 500, color: T.text2, border: "none", lineHeight: 1.4, whiteSpace: "nowrap" },
			tabActive: { color: T.text, fontWeight: 620 },
			stats: { display: "flex", gap: 20, flexWrap: "wrap", fontSize: 14, color: T.text2, padding: "2px 0" },
			// v4's market chrome is three rows, and each row has one job: a
			// search pill, a chip row with the page's compact controls at its
			// end, then a meta line of bold numbers. Five controls in one row
			// is what made the old page read as a form.
			searchWrap: { display: "flex", gap: 10, alignItems: "center", width: "100%", height: 42, boxSizing: "border-box", minWidth: 0, padding: "0 12px", borderRadius: 9, border: `1px solid ${T.line}`, background: T.cardBg, color: T.text3 },
			searchIcon: { fontSize: 13, lineHeight: 1, flexShrink: 0 },
			searchInput: { flex: 1, minWidth: 0, width: "100%", border: 0, outline: 0, background: "transparent", fontSize: 15, fontFamily: "inherit", lineHeight: 1.5, color: T.text, padding: 0 },
			filters: { display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 0 },
			// The taxonomy is a *dropdown*, not a scrolling chip row: twenty
			// category chips either scrolled sideways (so half of them were
			// never seen) or wrapped to three lines and pushed the grid below
			// the fold. One select shows the whole taxonomy on demand.
			groupFilter: { display: "flex", gap: 8, alignItems: "center", flexShrink: 0 },
			groupLabel: { fontSize: 12.5, color: T.text3, whiteSpace: "nowrap" },
			groupSelect: {
				flexShrink: 0, padding: "6px 10px", borderRadius: 8, fontSize: 12.5,
				border: `1px solid ${T.line}`, background: T.cardBg, color: T.text2,
				minWidth: 160, maxWidth: 280, boxSizing: "border-box",
			},
			// The compact controls sit at the far end of the same row, so the
			// gap between the taxonomy and the filters is the row's own free
			// space rather than a fixed 8px.
			filterRight: {
				display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap",
				marginLeft: "auto",
			},
			filterBtn: {
				flexShrink: 0, padding: "6px 12px", borderRadius: 8, fontSize: 12.5, cursor: "pointer",
				border: `1px solid ${T.line}`, background: T.cardBg, color: T.text2,
				whiteSpace: "nowrap", boxSizing: "border-box",
			},
			filterSelect: {
				flexShrink: 0, padding: "6px 10px", borderRadius: 8, fontSize: 12.5,
				border: `1px solid ${T.line}`, background: T.cardBg, color: T.text2,
				boxSizing: "border-box",
			},
			// A control that is actually filtering says so: ink border, ink text.
			// Before this, a select looked identical whether it was narrowing the
			// list or sitting on its default, which is half of why "我选了使用量
			// 最多但列表没变" felt like the filter was ignored.
			filterSelectOn: {
				borderColor: T.text, color: T.text, fontWeight: 500, background: T.soft,
			},
			// v4's meta line: bold numbers with their units in muted text, and
			// the freshness note pushed to the far right.
			metaLine: {
				display: "flex", gap: 14, flexWrap: "wrap", alignItems: "baseline",
				fontSize: 12, color: T.text3, margin: "-6px 0 14px",
			},
			metaB: { fontWeight: 600, color: T.text2 },
			metaSort: { fontWeight: 600, color: T.text },
			metaTail: { marginLeft: "auto" },
			select: { padding: "8px 12px", height: 40, borderRadius: 8, border: `1px solid ${T.line}`, background: T.cardBg, color: T.text, fontSize: 14, fontFamily: "inherit", maxWidth: "100%", minWidth: 0 },
			searchBox: { flex: "1 1 240px", minWidth: 0, height: 40, padding: "8px 12px", borderRadius: 8, border: `1px solid ${T.line}`, background: T.cardBg, color: T.text, fontSize: 14, fontFamily: "inherit", boxSizing: "border-box" },
			group: { border: `1px solid ${T.line}`, borderRadius: 12, background: T.cardBg, marginBottom: 12 },
			groupHead: { display: "flex", alignItems: "center", gap: 8, padding: "9px 16px", borderBottom: `1px solid ${T.line2}`, background: T.soft, borderRadius: "12px 12px 0 0" },
			groupTitle: { fontWeight: 600 },
			badge: { fontSize: 11, padding: "1px 7px", borderRadius: 999, background: T.soft2, color: T.text2, fontWeight: 500 },
			pager: { display: "flex", alignItems: "center", gap: 8, paddingTop: 8, flexWrap: "wrap", fontSize: 13, minHeight: 46 },
			updateBadge: {
				fontSize: 12, padding: "1px 8px", borderRadius: 999,
				background: "rgba(0,180,42,0.12)", color: T.green, fontWeight: 600,
			},
			// The plugin's own update control sits beside the version chip it
			// changes, so it is the compact pill variant of v4's primary button
			// rather than another full-size one competing with the head's own.
			chipButton: { padding: "2px 9px", fontSize: 12, borderRadius: 999 },
			// 更新队列 — the one row that owns every update this page starts. A
			// single row's 更新 and 全部更新 both report here, so there is exactly
			// one place on the page that says what is happening to what.
			updateBar: {
				display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap",
				padding: "10px 12px", borderRadius: 10, border: `1px solid ${T.line}`,
				background: T.soft, marginBottom: 12, boxSizing: "border-box",
			},
			// A real (i/N) bar: the fill's width is the share of items the host
			// has already answered for. `position: relative` is what the running
			// sheen is drawn against.
			progressTrack: {
				position: "relative", flex: "1 1 160px", minWidth: 120, height: 6,
				borderRadius: 999, background: T.soft2, overflow: "hidden",
			},
			progressFill: {
				height: "100%", borderRadius: 999, background: T.text,
				transition: "width .25s ease",
			},
			progressText: { fontSize: 12, color: T.text2, whiteSpace: "nowrap" },
			// The per-item detail under the bar. `flexBasis: 100%` is what drops
			// it onto its own line inside the wrapping bar row.
			jobList: {
				display: "flex", flexDirection: "column", gap: 6,
				flexBasis: "100%", minWidth: 0, marginTop: 2,
			},
			jobRow: { display: "flex", gap: 8, alignItems: "baseline", minWidth: 0, fontSize: 12 },
			jobIcon: { color: T.text3, flexShrink: 0 },
			jobName: { color: T.text, fontFamily: "monospace", flexShrink: 0 },
			jobMsg: {
				color: T.text3, minWidth: 0, overflow: "hidden",
				textOverflow: "ellipsis", whiteSpace: "nowrap",
			},
			jobUpdated: { color: T.green },
			jobFailed: { color: T.red },
			// The finished-queue outcome takes the slot the button was in: a
			// checked line reads as 「done」, where a live button and a 100%-wide
			// track still read as 「working」. A row reports its own outcome the
			// same way, in the slot its 更新 button occupied.
			jobOutcome: {
				display: "inline-flex", gap: 6, alignItems: "center",
				fontSize: 12.5, fontWeight: 600, color: T.green, whiteSpace: "nowrap",
			},
			// 「来源已删除」: the row's own source was read by the last scan and no
			// longer defines this name. Amber, not red — nothing is broken, there
			// is just a record here that no config anywhere accounts for.
			orphanBadge: {
				padding: "1px 7px", borderRadius: 999, fontSize: 11.5, fontWeight: 600,
				color: T.amber, background: T.soft2, whiteSpace: "nowrap", flexShrink: 0,
			},
			// 「检查失败」: the last 「检查更新」 errored for this row, so its version
			// state is *unknown* rather than current. Red, unlike the amber orphan
			// chip: something did fail, it just did not fail here. The host stores
			// the failure in the verdict (`latest: null`, `error`), and before this
			// chip the row simply showed nothing.
			checkBadge: {
				padding: "1px 7px", borderRadius: 999, fontSize: 11.5, fontWeight: 600,
				color: T.red, background: T.soft2, whiteSpace: "nowrap", flexShrink: 0,
			},
			// 「待配置」: a required setting this server declared is still empty, so
			// its tool calls will fail until someone fills the form. Amber, like
			// the orphan chip — nothing is broken, something is missing.
			configBadge: {
				padding: "1px 7px", borderRadius: 999, fontSize: 11.5, fontWeight: 600,
				color: T.amber, background: T.soft2, whiteSpace: "nowrap", flexShrink: 0,
			},
			pendingBadge: {
				padding: "1px 7px", borderRadius: 999, fontSize: 11.5, fontWeight: 500,
				color: T.dim, background: T.soft, whiteSpace: "nowrap", flexShrink: 0,
			},
			configBanner: {
				display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap",
				padding: "9px 12px", borderRadius: 10, border: `1px solid ${T.line}`,
				background: T.soft, color: T.text2, fontSize: 12.5, lineHeight: 1.6,
			},
			// The config sheet is narrower than the detail sheet: a form is read
			// top to bottom, and a 680px-wide input invites pasting the wrong thing.
			configPanel: {
				width: "min(560px, 100%)", maxHeight: "100%", overflow: "auto",
				display: "grid", gap: 12, padding: 20,
				borderRadius: 16, border: `1px solid ${T.line}`,
				background: T.cardBg, color: T.text,
				boxShadow: "0 24px 64px rgba(0,0,0,0.14)",
			},
			fieldRow: { display: "grid", gap: 4 },
			fieldLabel: { fontSize: 12.5, fontWeight: 600, display: "flex", gap: 6, alignItems: "baseline", flexWrap: "wrap" },
			fieldReq: { fontSize: 11, color: T.amber, fontWeight: 600 },
			fieldOpt: { fontSize: 11, color: T.text3, fontWeight: 400 },
			fieldHelp: { fontSize: 11.5, color: T.text3, lineHeight: 1.6 },
			fieldLink: { fontSize: 11.5, color: T.brand, textDecoration: "underline", cursor: "pointer" },
			fieldInput: {
				width: "100%", boxSizing: "border-box", padding: "6px 9px", borderRadius: 8,
				border: `1px solid ${T.line}`, background: T.cardBg, color: T.text,
				fontSize: 12.5, fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
			},
			fieldSaved: { fontSize: 11, color: T.green },
			kvHead: { display: "flex", alignItems: "center", gap: 8, marginTop: 4 },
			kvRow: { display: "flex", gap: 6, alignItems: "center" },
			kvKey: {
				flex: "1 1 120px", minWidth: 0, padding: "5px 8px", borderRadius: 7,
				border: `1px solid ${T.line}`, background: T.cardBg, color: T.text,
				fontSize: 12, fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
			},
			// The host carries `registryError` when registry.json could not be
			// parsed. Without it the tab would render an empty list that looks
			// exactly like "you never added a server".
			registryWarn: {
				padding: "8px 10px", borderRadius: 8, border: `1px solid ${T.line}`,
				background: T.soft2, color: T.red, fontSize: 12.5, lineHeight: 1.7,
			},
			// An install that reached the registry but did not mount. Needs
			// `pre-wrap`: this block is the host's raw error, the model's
			// explanation, and the next step on separate lines, and collapsed
			// newlines would turn three facts into one unreadable sentence.
			installFailure: {
				padding: "8px 10px", borderRadius: 8, border: `1px solid ${T.line}`,
				background: T.soft2, color: T.text2, fontSize: 12.5, lineHeight: 1.7,
				whiteSpace: "pre-wrap",
			},
			groupBody: { display: "flex", flexDirection: "column" },
			row: { display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap", padding: "12px 16px", borderBottom: `1px solid ${T.line2}`, minWidth: 0 },
			// The row's left half: the name, then the sentence explaining what
			// this server is for, then the transport/state facts underneath it.
			// The purpose line is what a reader is looking for here; the
			// technical details are demoted to the smaller second line instead
			// of being the only thing that follows the name.
			rowMain: { display: "flex", alignItems: "center", gap: 12, flex: "1 1 360px", minWidth: 0 },
			rowText: { display: "flex", flexDirection: "column", gap: 3, flex: "1 1 180px", minWidth: 0 },
			name: { fontSize: 14, fontWeight: 650, color: T.text, flex: "0 1 180px", minWidth: 80, overflowWrap: "anywhere" },
			about: {
				fontSize: 12.5, color: T.text2, lineHeight: 1.5, overflow: "hidden",
				display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", wordBreak: "break-word",
			},
			meta: { color: T.text3, fontSize: 12 },
			dot: (state) => ({
				width: 8, height: 8, borderRadius: "50%", flexShrink: 0,
				// Amber is 「这一行还没检查通过」: a failed mount, a handshake
				// still in flight, and a verdict that came back with a failed
				// check all look like a server that exists but cannot answer.
				// Green must mean 「能用」, otherwise a broken server sitting next
				// to a working one is indistinguishable from it — and that is
				// exactly what happened to a mounted server with zero tools.
				background: state === "on" ? T.green
				: state === "error" || state === "starting" || state === "unhealthy" ? "#e0a020"
						: state === "off" ? T.red
							: state === "external" ? T.blue
								: "rgba(128,128,128,0.6)",
			}),
			// ---- market cards: a row-major grid ----
			// Column count comes from the injected sheet's container queries; the
			// inline value is the fallback for the moment before that sheet lands.
			//
			// It is a **row-major grid**, not a multi-column masonry. Multi-column
			// fills the first column to the bottom before starting the second, so
			// a *ranked* list read top-to-bottom inside one column and the last
			// entries landed in the right-hand column — the user's words: 「这个
			// 使用量最多应该是从左到右排序而不是从上到下的排序，这样第三列都是
			// 最后的，给用户显示的观感不好」. `minmax(0, 1fr)` is what keeps a
			// hostile card from widening the wall (a bare `1fr` floors at the
			// item's min-content). Rows are NOT `align-items: start`: a row whose
			// cards differ in height would then leave a hole under the short ones
			// (the tall first card in the fixtures opened a 300px hole), so the
			// default `stretch` squares the row up and the card's own
			// `grid-template-rows: 1fr auto` parks the slack between the body and
			// the footer — the footer stays on the card's bottom edge instead of
			// floating mid-card.
			cardColumns: {
				display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
				gap: 14, minWidth: 0,
			},
			// The measurable box those queries read: its own inline size, not the
			// window's. Also the reason the grid sits inside a wrapper at all.
			// `minWidth: 0` is the fix for the wall overflowing its page: as a
			// grid item, its `min-width: auto` would otherwise be the multicol's
			// min-content (one column-width per column), which the auto tracks
			// above then grew to fit.
			gridHost: { containerType: "inline-size", minWidth: 0, width: "100%" },
			card: { display: "flex", flexDirection: "column", gap: 6, padding: 16, borderRadius: 12, border: `1px solid ${T.line}`, background: T.cardBg, color: T.text, minWidth: 0, minHeight: 166, boxShadow: "0 2px 4px rgba(20,26,40,.035)" },
			// `minWidth: 0` is load-bearing: this is a *grid* item inside
			// cardLeft's auto track, so its default `min-width:auto` resolves
			// to min-content — and a `white-space:nowrap` title's min-content
			// is its full text. Without it a long name widens the track past
			// the card and shoves the install/detail buttons over the edge.
			cardHead: { display: "flex", gap: 6, alignItems: "center", minWidth: 0 },
			// Header split: identity column (grows) + action column (fixed).
			cardHd: { display: "flex", gap: 12, alignItems: "center", minWidth: 0, minHeight: 44 },
			cardLeft: { display: "flex", flexDirection: "column", gap: 4, flex: 1, minWidth: 0 },
			cardCta: { display: "flex", flexDirection: "column", gap: 4, alignItems: "flex-end", flexShrink: 0 },
			cardBody: { display: "flex", flexDirection: "column", gap: 10, flex: 1, minWidth: 0, outline: "none", cursor: "pointer" },
			cardName: { fontWeight: 650, fontSize: 16, color: T.text, lineHeight: 1.3, textDecoration: "none", display: "block", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: "100%" },
			cardAuthor: { display: "flex", gap: 6, alignItems: "center", fontSize: 13, color: T.text3, lineHeight: 1.35, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
			// The author row's own tail: the separator and the version the
			// source published, both muted so the author name stays the anchor.
			cardDot: { color: T.text4 },
			cardVer: { color: T.text4 },
			// The prototype's GitHub mark, beside the title. Muted at rest so it
			// never competes with the name, and never a second click target for
			// the card body — the anchor stops propagation in its handler.
			ghIcon: {
				display: "inline-flex", alignItems: "center", flexShrink: 0,
				color: T.text3, textDecoration: "none",
			},
			statRow: { display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", fontSize: 12, color: T.text3 },
			stat: { display: "inline-flex", gap: 3, alignItems: "center", textDecoration: "none", color: "inherit" },
			statB: { fontWeight: 600, color: T.text2 },
			statSep: { color: T.text4 },
			desc: { fontSize: 14, lineHeight: 1.45, color: T.text2, display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", height: "2.9em", overflow: "hidden", overflowWrap: "anywhere", margin: 0 },
			tags: { display: "flex", gap: 6, flexWrap: "wrap" },
			// v4's tag is an outline pill, not a filled one: the card already
			// carries one filled element (its install button) and nothing else
			// should read as a control.
			tag: { fontSize: 11, lineHeight: 1.4, padding: "3px 6px", borderRadius: 5, background: T.soft, color: T.text2, whiteSpace: "nowrap", maxWidth: 110, overflow: "hidden", textOverflow: "ellipsis", flexShrink: 0 },
			// The two chips that answer questions (分类 / 安装方式) sit a shade
			// darker than the upstream tags beside them, so the footer reads as
			// "two facts, then whatever else the source said".
			tagKind: { background: T.soft, color: T.text, fontWeight: 500 },
			// `#12` — the place in the current ranking. Tabular figures so a
			// column of ranks lines up, muted so it never competes with 分类.
			rank: {
				fontWeight: 600, color: T.text3, background: "transparent",
				fontVariantNumeric: "tabular-nums", letterSpacing: ".02em",
			},
			verified: {
				fontSize: 11, padding: "1px 7px", borderRadius: 999, fontWeight: 600,
				background: "rgba(22,95,255,0.12)", color: T.blue, whiteSpace: "nowrap", flexShrink: 0,
			},
			deprecated: {
				fontSize: 11, padding: "1px 7px", borderRadius: 999, fontWeight: 600,
				background: "rgba(255,125,0,0.14)", color: T.amber, whiteSpace: "nowrap", flexShrink: 0,
			},
			warnLine: { fontSize: 11, lineHeight: 1.5, color: T.amber },
			installed: {
				fontSize: 11, padding: "1px 7px", borderRadius: 999, fontWeight: 600,
				background: "rgba(0,180,42,0.12)", color: T.green,
			},
			// The card's preview strip: real repository pictures, scrolled by
			// hand at each image's own aspect ratio. The nav buttons float over
			// the strip's edges, so inline styles cannot express them.
			mediaRow: { position: "relative", minWidth: 0 },
			mediaBlock: { display: "grid", gap: 0, minWidth: 0 },
			mediaStrip: {
				display: "flex", gap: 8, alignItems: "stretch", overflowX: "auto",
				scrollSnapType: "x mandatory", paddingBottom: 2, minWidth: 0,
				scrollbarWidth: "none",
			},
			mediaSlide: {
				flexShrink: 0, borderRadius: 10, overflow: "hidden", scrollSnapAlign: "start",
				border: `1px solid ${T.line2}`, background: T.soft, display: "block",
			},
			mediaImg: { width: "100%", height: "100%", objectFit: "cover", display: "block" },
			// v4's scroll indicator: a 3px track with a thumb that tracks the
			// strip, so "there are more pictures to the right" is visible
			// without spending a row of the card on a scrollbar.
			mediaBar: { height: 3, borderRadius: 99, background: T.soft2, marginTop: 8, overflow: "hidden" },
			mediaBarThumb: {
				display: "block", height: "100%", borderRadius: 99, background: T.text4,
				transition: "transform .12s ease",
			},
			mediaNav: {
				position: "absolute", top: "50%", transform: "translateY(-60%)", zIndex: 2,
				width: 24, height: 24, padding: 0, borderRadius: "50%", cursor: "pointer",
				display: "grid", placeItems: "center", fontSize: 15, lineHeight: 1,
				border: `1px solid ${T.line}`, background: T.cardBg, color: T.text2,
				boxShadow: "0 1px 4px rgba(0,0,0,0.14)",
			},
			// v4 shows the transport as one small chip and keeps the exact
			// command for the detail panel: a card is a summary, and a wall of
			// monospace on every card is not a summary. `title` still answers
			// "what would this run" without leaving the card.
			compat: { marginTop: 2, minWidth: 0 },
			compatCode: {
				display: "inline-block", padding: "3px 8px", borderRadius: 6,
				border: `1px solid ${T.line}`, background: T.soft, color: T.text3,
				fontSize: 11.5, lineHeight: 1.4,
				fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
			},
			// v4 draws no rule between a card's content and its footer: the tags
			// and the two icon buttons simply share the last line.
			cardFt: {
				display: "flex", gap: 8, alignItems: "center", justifyContent: "space-between",
				marginTop: 2,
			},
			iconBtn: {
				padding: "4px 6px", borderRadius: 6, display: "grid", placeItems: "center",
				cursor: "pointer", fontSize: 12, lineHeight: 1,
				border: "none", background: "transparent", color: T.text3,
			},
			// ---- detail panel (v4: one white sheet, facts as plain rows) ----
			overlay: {
				position: "fixed", inset: 0, zIndex: 50, display: "grid", placeItems: "center",
				background: "rgba(0,0,0,0.40)", padding: 28, overflow: "auto",
			},
			detailPanel: {
				width: "min(680px, 100%)", maxHeight: "100%", overflow: "auto",
				display: "grid", gap: 14, padding: 22,
				borderRadius: 16, border: `1px solid ${T.line}`,
				background: T.cardBg, color: T.text,
				boxShadow: "0 24px 64px rgba(0,0,0,0.14)",
			},
			// v4's panel head is not a separate band: it shares the sheet's
			// background and padding, so the whole panel reads as one surface.
			detailHead: { display: "grid", gap: 10 },
			detailIdentity: { display: "flex", gap: 12, alignItems: "flex-start", minWidth: 0 },
			detailTitle: { fontWeight: 700, fontSize: 21, lineHeight: 1.3, minWidth: 0 },
			detailSub: { fontSize: 13, color: T.text3, marginTop: 2 },
			detailTitleRow: { display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", minWidth: 0 },
			detailDesc: {
				fontSize: 13.5, lineHeight: 1.65, margin: 0, whiteSpace: "pre-wrap", color: T.text2,
				// Same reason as `desc`: the panel is narrower than the page,
				// and one long URL must not widen it.
				overflowWrap: "normal",
			},
			detailBody: { display: "grid", gap: 16 },
			// Facts sit directly on the sheet as label/value rows — no tinted
			// box, because the GitHub box below is the one block that earns a
			// background.
			detailFacts: { display: "grid", gap: 6, fontSize: 12.5 },
			detailRow: { display: "flex", gap: 12 },
			detailKey: { color: T.text3, minWidth: 76, flexShrink: 0 },
			detailValue: { color: T.text2, minWidth: 0, wordBreak: "break-all" },
			detailVal: { minWidth: 0, wordBreak: "break-word", color: T.text2 },
			detailLinks: { display: "flex", gap: 8, flexWrap: "wrap" },
			linkChip: {
				padding: "5px 12px", borderRadius: 999, fontSize: 12, textDecoration: "none",
				border: `1px solid ${T.line}`, color: T.text2, background: T.cardBg,
			},
			detailActions: {
				display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap",
				paddingTop: 14, borderTop: `1px solid ${T.line2}`,
			},
			cmdBox: {
				display: "grid", gap: 4, padding: "10px 12px", borderRadius: 8,
				border: `1px solid ${T.line}`, background: T.soft,
			},
			// The box's label row: the caption on the left, the copy button
			// pushed to the right edge of the same line.
			cmdHead: { display: "flex", alignItems: "center", gap: 8 },
			cmd: {
				fontSize: 12, color: T.text2, userSelect: "all",
				fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
				wordBreak: "break-all",
			},
			ghBox: {
				display: "grid", gap: 10, padding: 14, borderRadius: 12,
				border: `1px solid ${T.line}`, background: T.soft,
			},
			ghHead: { fontWeight: 600, fontSize: 11, color: T.text3, letterSpacing: 0.6 },
			ghRepo: { fontWeight: 600, fontSize: 14, color: T.brand, textDecoration: "none" },
			ghStats: { display: "flex", gap: 20, flexWrap: "wrap" },
			// v4 stacks each GitHub number over its label.
			ghStat: { display: "flex", flexDirection: "column", gap: 2, fontSize: 13 },
			ghStatNum: { fontWeight: 700, fontSize: 15, color: T.text },
			ghStatLab: { color: T.text3, fontSize: 11 },
			message: { fontSize: 13, color: T.text2 },
			error: { fontSize: 13, color: T.red },
			// 运行日志 — the host's own record of what the plugin did. It is read
			// line by line when something went wrong and folded away the rest of
			// the time, so it hangs under the head rather than owning a tab.
			logBox: {
				border: `1px solid ${T.line}`, borderRadius: 8, background: T.cardBg,
				padding: "10px 12px", marginBottom: 12,
			},
			logHead: {
				display: "flex", gap: 12, alignItems: "center",
				justifyContent: "space-between", marginBottom: 6,
			},
			logTitle: { fontSize: 12.5, color: T.text2, fontWeight: 600 },
			logBody: {
				maxHeight: 220, overflowY: "auto", fontSize: 11.5, lineHeight: 1.7,
				color: T.text2, fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
				whiteSpace: "pre-wrap", wordBreak: "break-word",
			},
			hint: { fontSize: 12, color: T.text3 },
			// v4's `.note`: the page's closing footnote, ruled off from the
			// content above it.
			note: {
				marginTop: 28, paddingTop: 14, borderTop: `1px solid ${T.line}`,
				fontSize: 12, color: T.text3, lineHeight: 1.7,
			},
		};

		/** Small toggle switch mirroring the Skills Manager group switches. */
		function Switch({ on, disabled, onToggle, title }) {
			return createElement("button", {
				type: "button", title, role: "switch",
				"aria-checked": on ? "true" : "false",
				disabled,
				onClick: (event) => { event.stopPropagation(); onToggle(); },
				style: {
					width: 38, height: 21, flexShrink: 0, cursor: disabled ? "default" : "pointer",
					borderRadius: 999, border: "none", padding: 2, position: "relative",
					background: on ? T.brand : "rgba(128,128,128,0.45)", transition: "background 120ms ease",
				},
			}, createElement("span", {
				style: {
					display: "block", width: 17, height: 17, borderRadius: "50%", background: "#fff",
					transform: on ? "translateX(17px)" : "translateX(0)", transition: "transform 120ms ease",
				},
			}));
		}

	/** 「检查」那一行怎么读：一句结论 + 第一个不通过的项 + 耗时 + 时刻。 */
	function healthLine(health) {
		const at = typeof health?.at === "string" ? health.at.slice(11, 19) : "";
		const bad = (health?.checks || []).find((check) => check && check.ok === false);
		const detail = bad?.detail ? `：${bad.detail}` : health?.toolCount ? ` · ${health.toolCount} 个工具` : "";
		// The host has always timed the handshake (`ms` on the verdict); leaving it
		// off the line hid the one number that answers 「它慢不慢」.
		const ms = typeof health?.ms === "number" && Number.isFinite(health.ms) && health.ms >= 0 ? health.ms : null;
		const took = ms === null ? "" : ` · ${ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`}`;
		return `检查${health?.ok ? "健康" : "不健康"}${detail}${took}${at ? ` · ${at}` : ""}`;
	}

					/**
					 * 本次进入界面按过「检查」的行。
					 *
					 * 一条体检结论说的是「这一刻能不能用」，不是这台服务器的属性：把它带过
					 * 一次刷新，用户下次打开面板看到的就是上一班岗的旧答案。所以结论只
					 * 跟随当前页面会话——关掉/刷新页面即清空，且必须由本会话亲手点出来。
					 */
					var checkedThisSession = new Set();
					/** 只留下本会话点过「检查」的那几行的结论，其余一律不带。 */
					function keepSessionHealth(rows) {
						return rows.map((row) => {
							if (!row || !row.health || checkedThisSession.has(row.name)) return row;
							const { health, ...rest } = row;
							return rest;
						});
					}

					/**
					 * 本页的语言。
					 *
					 * 面板自己的文案是中文，所以它要的是「读者读得懂的语言」，不是
					 * 「插件作者的语言」。优先读 `<html lang>`，其次浏览器语言——宿主
					 * 没有给插件暴露语言设置，这两处已经是页面上最可靠的信号。
					 */
					function pageLanguage() {
						const doc = typeof document !== "undefined" ? document.documentElement : null;
						const fromDoc = doc && typeof doc.lang === "string" ? doc.lang : "";
						const fromNav = typeof navigator !== "undefined" && typeof navigator.language === "string"
							? navigator.language
							: "";
						return (fromDoc || fromNav || "en").toLowerCase();
					}
					/** 译文按「语言 + 原句」为键：同一句话换个说法，就是一个新键。 */
					function aboutKey(lang, text) {
						return `${lang}\u0000${text}`;
					}
					/** 本页已经问过翻译的句子，避免同一句话在一次会话里反复 POST。 */
					var requestedAbout = new Set();
					/**
					 * 把每行的用途说明换成本页语言。
					 *
					 * 只动 `source: "server"` 的那句（服务器自己写的散文）：其余两种是
					 * 本插件生成的「工具：…」和启动命令，翻译它们只会把事实弄糊。原文
					 * 保留在 `about.original`，行上的 tooltip 仍然能给出原始措辞。
					 */
					function localizeRows(rows, translations, lang) {
						const list = Array.isArray(rows) ? rows : [];
						const map = translations && typeof translations === "object" ? translations : {};
						return list.map((row) => {
							const about = row && row.about;
							if (!about || about.source !== "server" || typeof about.text !== "string") return row;
							const text = map[aboutKey(lang, about.text)];
							if (typeof text !== "string" || text === "" || text === about.text) return row;
							return { ...row, about: { ...about, text, original: about.text } };
						});
					}


        /* lucide-react
ISC License

Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part of Feather (MIT). All other copyright (c) for Lucide are held by Lucide Contributors 2022.

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

simple-icons
# CC0 1.0 Universal

## Statement of Purpose

The laws of most jurisdictions throughout the world automatically confer exclusive Copyright and Related Rights (defined below) upon the creator and subsequent owner(s) (each and all, an “owner”) of an original work of authorship and/or a database (each, a “Work”).

Certain owners wish to permanently relinquish those rights to a Work for the purpose of contributing to a commons of creative, cultural and scientific works (“Commons”) that the public can reliably and without fear of later claims of infringement build upon, modify, incorporate in other works, reuse and redistribute as freely as possible in any form whatsoever and for any purposes, including without limitation commercial purposes. These owners may contribute to the Commons to promote the ideal of a free culture and the further production of creative, cultural and scientific works, or to gain reputation or greater distribution for their Work in part through the use and efforts of others.

For these and/or other purposes and motivations, and without any expectation of additional consideration or compensation, the person associating CC0 with a Work (the “Affirmer”), to the extent that he or she is an owner of Copyright and Related Rights in the Work, voluntarily elects to apply CC0 to the Work and publicly distribute the Work under its terms, with knowledge of his or her Copyright and Related Rights in the Work and the meaning and intended legal effect of CC0 on those rights.

1. Copyright and Related Rights. A Work made available under CC0 may be protected by copyright and related or neighboring rights (“Copyright and Related Rights”). Copyright and Related Rights include, but are not limited to, the following:
    1. the right to reproduce, adapt, distribute, perform, display, communicate, and translate a Work;
    2. moral rights retained by the original author(s) and/or performer(s);
    3. publicity and privacy rights pertaining to a person’s image or likeness depicted in a Work;
    4. rights protecting against unfair competition in regards to a Work, subject to the limitations in paragraph 4(i), below;
    5. rights protecting the extraction, dissemination, use and reuse of data in a Work;
    6. database rights (such as those arising under Directive 96/9/EC of the European Parliament and of the Council of 11 March 1996 on the legal protection of databases, and under any national implementation thereof, including any amended or successor version of such directive); and
    7. other similar, equivalent or corresponding rights throughout the world based on applicable law or treaty, and any national implementations thereof.

2. Waiver. To the greatest extent permitted by, but not in contravention of, applicable law, Affirmer hereby overtly, fully, permanently, irrevocably and unconditionally waives, abandons, and surrenders all of Affirmer’s Copyright and Related Rights and associated claims and causes of action, whether now known or unknown (including existing as well as future claims and causes of action), in the Work (i) in all territories worldwide, (ii) for the maximum duration provided by applicable law or treaty (including future time extensions), (iii) in any current or future medium and for any number of copies, and (iv) for any purpose whatsoever, including without limitation commercial, advertising or promotional purposes (the “Waiver”). Affirmer makes the Waiver for the benefit of each member of the public at large and to the detriment of Affirmer’s heirs and successors, fully intending that such Waiver shall not be subject to revocation, rescission, cancellation, termination, or any other legal or equitable action to disrupt the quiet enjoyment of the Work by the public as contemplated by Affirmer’s express Statement of Purpose.

3. Public License Fallback. Should any part of the Waiver for any reason be judged legally invalid or ineffective under applicable law, then the Waiver shall be preserved to the maximum extent permitted taking into account Affirmer’s express Statement of Purpose. In addition, to the extent the Waiver is so judged Affirmer hereby grants to each affected person a royalty-free, non transferable, non sublicensable, non exclusive, irrevocable and unconditional license to exercise Affirmer’s Copyright and Related Rights in the Work (i) in all territories worldwide, (ii) for the maximum duration provided by applicable law or treaty (including future time extensions), (iii) in any current or future medium and for any number of copies, and (iv) for any purpose whatsoever, including without limitation commercial, advertising or promotional purposes (the “License”). The License shall be deemed effective as of the date CC0 was applied by Affirmer to the Work. Should any part of the License for any reason be judged legally invalid or ineffective under applicable law, such partial invalidity or ineffectiveness shall not invalidate the remainder of the License, and in such case Affirmer hereby affirms that he or she will not (i) exercise any of his or her remaining Copyright and Related Rights in the Work or (ii) assert any associated claims and causes of action with respect to the Work, in either case contrary to Affirmer’s express Statement of Purpose.

4. Limitations and Disclaimers.
    1. No trademark or patent rights held by Affirmer are waived, abandoned, surrendered, licensed or otherwise affected by this document.
    2. Affirmer offers the Work as-is and makes no representations or warranties of any kind concerning the Work, express, implied, statutory or otherwise, including without limitation warranties of title, merchantability, fitness for a particular purpose, non infringement, or the absence of latent or other defects, accuracy, or the present or absence of errors, whether or not discoverable, all to the greatest extent permissible under applicable law.
    3. Affirmer disclaims responsibility for clearing rights of other persons that may apply to the Work or any use thereof, including without limitation any person’s Copyright and Related Rights in the Work. Further, Affirmer disclaims responsibility for obtaining any necessary consents, permissions or other rights required for any use of the Work.
    4. Affirmer understands and acknowledges that Creative Commons is not a party to this document and has no duty or obligation with respect to this CC0 or use of the Work.

For more information, please see <https://creativecommons.org/publicdomain/zero/1.0/>.

@fontsource-variable/inter
Copyright 2016 The Inter Project Authors (https://github.com/rsms/inter) Inter-Italic[opsz,wght].ttf: Copyright 2016 The Inter Project Authors (https://github.com/rsms/inter)

This Font Software is licensed under the SIL Open Font License, Version 1.1.
This license is copied below, and is also available with a FAQ at:
http://scripts.sil.org/OFL


-----------------------------------------------------------
SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007
-----------------------------------------------------------

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded,
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as stand-alone text files, human-readable headers or
in the appropriate machine-readable metadata fields within text or
binary files as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
Copyright Holder. This restriction only applies to the primary font name as
presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
Copyright Holder(s) and the Author(s) or with their explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created
using the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM
OTHER DEALINGS IN THE FONT SOFTWARE.
 */
const marketMarks = {"Github":["#fff","data:image/svg+xml;base64,PHN2ZyB2aWV3Qm94PSIwIDAgMjQgMjQiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyIgd2lkdGg9IjI4IiBoZWlnaHQ9IjI4Ij48cGF0aCBkPSJNMTIgLjI5N2MtNi42MyAwLTEyIDUuMzczLTEyIDEyIDAgNS4zMDMgMy40MzggOS44IDguMjA1IDExLjM4NS42LjExMy44Mi0uMjU4LjgyLS41NzcgMC0uMjg1LS4wMS0xLjA0LS4wMTUtMi4wNC0zLjMzOC43MjQtNC4wNDItMS42MS00LjA0Mi0xLjYxQzQuNDIyIDE4LjA3IDMuNjMzIDE3LjcgMy42MzMgMTcuN2MtMS4wODctLjc0NC4wODQtLjcyOS4wODQtLjcyOSAxLjIwNS4wODQgMS44MzggMS4yMzYgMS44MzggMS4yMzYgMS4wNyAxLjgzNSAyLjgwOSAxLjMwNSAzLjQ5NS45OTguMTA4LS43NzYuNDE3LTEuMzA1Ljc2LTEuNjA1LTIuNjY1LS4zLTUuNDY2LTEuMzMyLTUuNDY2LTUuOTMgMC0xLjMxLjQ2NS0yLjM4IDEuMjM1LTMuMjItLjEzNS0uMzAzLS41NC0xLjUyMy4xMDUtMy4xNzYgMCAwIDEuMDA1LS4zMjIgMy4zIDEuMjMuOTYtLjI2NyAxLjk4LS4zOTkgMy0uNDA1IDEuMDIuMDA2IDIuMDQuMTM4IDMgLjQwNSAyLjI4LTEuNTUyIDMuMjg1LTEuMjMgMy4yODUtMS4yMy42NDUgMS42NTMuMjQgMi44NzMuMTIgMy4xNzYuNzY1Ljg0IDEuMjMgMS45MSAxLjIzIDMuMjIgMCA0LjYxLTIuODA1IDUuNjI1LTUuNDc1IDUuOTIuNDIuMzYuODEgMS4wOTYuODEgMi4yMiAwIDEuNjA2LS4wMTUgMi44OTYtLjAxNSAzLjI4NiAwIC4zMTUuMjEuNjkuODI1LjU3QzIwLjU2NSAyMi4wOTIgMjQgMTcuNTkyIDI0IDEyLjI5N2MwLTYuNjI3LTUuMzczLTEyLTEyLTEyIiBmaWxsPSIjMTQxNjFkIj48L3BhdGg+PC9zdmc+"],"Figma":["#fff","data:image/svg+xml;base64,PHN2ZyB2aWV3Qm94PSIwIDAgMjQgMjQiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyIgd2lkdGg9IjI4IiBoZWlnaHQ9IjI4Ij48Zz48cGF0aCBkPSJNMTIgMEg4YTQgNCAwIDAgMCAwIDhoNCIgZmlsbD0iI2YyNGUxZSI+PC9wYXRoPjxwYXRoIGQ9Ik0xMiAwaDRhNCA0IDAgMCAxIDAgOGgtNCIgZmlsbD0iI2ZmNzI2MiI+PC9wYXRoPjxwYXRoIGQ9Ik0xMiA4SDhhNCA0IDAgMCAwIDAgOGg0IiBmaWxsPSIjYTI1OWZmIj48L3BhdGg+PGNpcmNsZSBjeD0iMTYiIGN5PSIxMiIgcj0iNCIgZmlsbD0iIzFhYmNmZSI+PC9jaXJjbGU+PHBhdGggZD0iTTEyIDE2SDhhNCA0IDAgMSAwIDQgNFoiIGZpbGw9IiMwYWNmODMiPjwvcGF0aD48L2c+PC9zdmc+"],"Context":["#16b4680d","data:image/svg+xml;base64,PHN2ZyB2aWV3Qm94PSIwIDAgMjQgMjQiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyIgd2lkdGg9IjI4IiBoZWlnaHQ9IjI4Ij48ZyBmaWxsPSIjMTZiNDY4Ij48cGF0aCB0cmFuc2Zvcm09InRyYW5zbGF0ZSgwIDApIiBkPSJNMiA1IDIyIDB2NUwyIDEweiI+PC9wYXRoPjxwYXRoIHRyYW5zZm9ybT0idHJhbnNsYXRlKDAgNikiIGQ9Ik0yIDUgMjIgMHY1TDIgMTB6Ij48L3BhdGg+PHBhdGggdHJhbnNmb3JtPSJ0cmFuc2xhdGUoMCAxMikiIGQ9Ik0yIDUgMjIgMHY1TDIgMTB6Ij48L3BhdGg+PC9nPjwvc3ZnPg=="],"Notion":["#fff","data:image/svg+xml;base64,PHN2ZyB2aWV3Qm94PSIwIDAgMjQgMjQiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyIgd2lkdGg9IjI4IiBoZWlnaHQ9IjI4Ij48cGF0aCBkPSJNNC40NTkgNC4yMDhjLjc0Ni42MDYgMS4wMjYuNTYgMi40MjguNDY2bDEzLjIxNS0uNzkzYy4yOCAwIC4wNDctLjI4LS4wNDYtLjMyNkwxNy44NiAxLjk2OGMtLjQyLS4zMjYtLjk4MS0uNy0yLjA1NS0uNjA3TDMuMDEgMi4yOTVjLS40NjYuMDQ2LS41Ni4yOC0uMzc0LjQ2NnptLjc5MyAzLjA4djEzLjkwNGMwIC43NDcuMzczIDEuMDI3IDEuMjE0Ljk4bDE0LjUyMy0uODRjLjg0MS0uMDQ2LjkzNS0uNTYuOTM1LTEuMTY3VjYuMzU0YzAtLjYwNi0uMjMzLS45MzMtLjc0OC0uODg3bC0xNS4xNzcuODg3Yy0uNTYuMDQ3LS43NDcuMzI3LS43NDcuOTMzem0xNC4zMzcuNzQ1Yy4wOTMuNDIgMCAuODQtLjQyLjg4OGwtLjcuMTR2MTAuMjY0Yy0uNjA4LjMyNy0xLjE2OC41MTQtMS42MzUuNTE0LS43NDggMC0uOTM1LS4yMzQtMS40OTUtLjkzM2wtNC41NzctNy4xODZ2Ni45NTJMMTIuMjEgMTlzMCAuODQtMS4xNjguODRsLTMuMjIyLjE4NmMtLjA5My0uMTg2IDAtLjY1My4zMjctLjc0NmwuODQtLjIzM1Y5Ljg1NEw3LjgyMiA5Ljc2Yy0uMDk0LS40Mi4xNC0xLjAyNi43OTMtMS4wNzNsMy40NTYtLjIzMyA0Ljc2NCA3LjI3OXYtNi40NGwtMS4yMTUtLjEzOWMtLjA5My0uNTE0LjI4LS44ODcuNzQ3LS45MzN6TTEuOTM2IDEuMDM1bDEzLjMxLS45OGMxLjYzNC0uMTQgMi4wNTUtLjA0NyAzLjA4Mi43bDQuMjQ5IDIuOTg2Yy43LjUxMy45MzQuNjUzLjkzNCAxLjIxM3YxNi4zNzhjMCAxLjAyNi0uMzczIDEuNjM0LTEuNjggMS43MjZsLTE1LjQ1OC45MzRjLS45OC4wNDctMS40NDgtLjA5My0xLjk2Mi0uNzQ3bC0zLjEyOS00LjA2Yy0uNTYtLjc0Ny0uNzkzLTEuMzA2LS43OTMtMS45NlYyLjY2N2MwLS44MzkuMzc0LTEuNTQgMS40NDctMS42MzJ6IiBmaWxsPSIjMTQxNjFkIj48L3BhdGg+PC9zdmc+"],"Brave":["#fb4c210d","data:image/svg+xml;base64,PHN2ZyB2aWV3Qm94PSIwIDAgMjQgMjQiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyIgd2lkdGg9IjI4IiBoZWlnaHQ9IjI4Ij48cGF0aCBkPSJNMTUuNjggMGwyLjA5NiAyLjM4czEuODQtLjUxMiAyLjcwOS4zNThjLjg2OC44NyAxLjU4NCAxLjYzOCAxLjU4NCAxLjYzOGwtLjU2MiAxLjM4MS43MTUgMi4wNDdzLTIuMTA0IDcuOTgtMi4zNSA4Ljk1NWMtLjQ4NiAxLjkxOS0uODE4IDIuNjYtMi4xOTggMy42MzMtMS4zOC45NzItMy44ODQgMi42Ni00LjI5MyAyLjkxNi0uNDA5LjI1Ni0uOTIuNjkyLTEuMzguNjkyLS40NiAwLS45Ny0uNDM2LTEuMzgtLjY5MmExODUuNzk2IDE4NS43OTYgMCAwMS00LjI5My0yLjkxNmMtMS4zOC0uOTczLTEuNzEyLTEuNzE0LTIuMTk3LTMuNjMzLS4yNDctLjk3NS0yLjM1MS04Ljk1NS0yLjM1MS04Ljk1NWwuNzE1LTIuMDQ3LS41NjItMS4zODFzLjcxNi0uNzY4IDEuNTg1LTEuNjM4Yy44NjgtLjg3IDIuNzA4LS4zNTggMi43MDgtLjM1OEw4LjMyMSAwaDcuMzZ6bS0zLjY3OSAxNC45MzZjLS4xNCAwLTEuMDM4LjMxNy0xLjc1OC42OS0uNzIuMzczLTEuMjQyLjYzNy0xLjQwOS43NDItLjE2Ny4xMDQtLjA2NS4zMDEuMDg3LjQwOS4xNTIuMTA3IDIuMTk0IDEuNjkgMi4zOTMgMS44NjYuMTk4LjE3NS40ODkuNDY0LjY4Ny40NjQuMTk4IDAgLjQ5LS4yOS42ODgtLjQ2NC4xOTgtLjE3NSAyLjI0LTEuNzU5IDIuMzkyLTEuODY2LjE1Mi0uMTA4LjI1NC0uMzA1LjA4Ny0uNDEtLjE2Ny0uMTA0LS42ODktLjM2OC0xLjQxLS43NDEtLjcyLS4zNzMtMS42MTctLjY5LTEuNzU3LS42OXptMC0xMS4yNzhzLS40MDkuMDAxLTEuMDIyLjIwNi0xLjI3OC40Ni0xLjU4NC40NmMtLjMwNyAwLTIuNTgxLS40MzQtMi41ODEtLjQzNFM0LjExOSA3LjE1MiA0LjExOSA3Ljg0OWMwIC42OTcuMzM5Ljg4MS42OCAxLjI0M2wyLjAyIDIuMTQ5Yy4xOTIuMjAzLjU5LjUxMS4zNTYgMS4wNjYtLjIzNS41NTUtLjU4IDEuMjYtLjE5NiAxLjk3Ny4zODQuNzE2IDEuMDQyIDEuMTk0IDEuNDY0IDEuMTE1LjQyMS0uMDggMS40MTItLjU5OCAxLjc3Ni0uODM0LjM2NC0uMjM3IDEuNTE4LTEuMTkgMS41MTgtMS41NTQgMC0uMzY1LTEuMTkzLTEuMDItMS40MTMtMS4xNjgtLjIyLS4xNS0xLjIyNi0uNzI1LTEuMjQ3LS45NS0uMDItLjIyNy0uMDEyLS4yOTMuMjg0LS44NTEuMjk3LS41NTkuODMxLTEuMzA0Ljc0Mi0xLjgtLjA4OS0uNDk1LS45NS0uNzUzLTEuNTY1LS45ODYtLjYxNS0uMjMyLTEuNzk5LS42NzEtMS45NDctLjc0LS4xNDgtLjA2OC0uMTEtLjEzMy4zMzktLjE3NS40NDgtLjA0MyAxLjcxOS0uMjEyIDIuMjkyLS4wNTIuNTczLjE2IDEuNTUyLjQwMyAxLjYzMi41MzIuMDc5LjEzLjE0OS4xMzQuMDY3LjU3OS0uMDgxLjQ0NS0uNSAyLjU4MS0uNTQxIDIuOTYtLjA0LjM4LS4xMi42My4yODguNzI0LjQwOS4wOTQgMS4wOTcuMjU2IDEuMzMzLjI1NnMuOTI0LS4xNjIgMS4zMzMtLjI1NmMuNDA4LS4wOTMuMzI5LS4zNDQuMjg4LS43MjMtLjA0LS4zOC0uNDYtMi41MTYtLjU0MS0yLjk2MS0uMDgyLS40NDUtLjAxMi0uNDUuMDY3LS41NzkuMDgtLjEyOSAxLjA1OS0uMzcyIDEuNjMyLS41MzIuNTczLS4xNiAxLjg0NS4wMDkgMi4yOTIuMDUyLjQ0OS4wNDIuNDg3LjEwNy4zMzkuMTc1LS4xNDguMDY5LTEuMzMyLjUwOC0xLjk0Ny43NC0uNjE1LjIzMy0xLjQ3Ni40OS0xLjU2NS45ODYtLjA5LjQ5Ni40NDUgMS4yNDEuNzQyIDEuOC4yOTcuNTU4LjMwNC42MjQuMjg0Ljg1LS4wMi4yMjYtMS4wMjYuODAyLTEuMjQ3Ljk1LS4yMi4xNS0xLjQxMy44MDQtMS40MTMgMS4xNjkgMCAuMzY0IDEuMTU0IDEuMzE3IDEuNTE4IDEuNTU0LjM2NC4yMzYgMS4zNTUuNzU1IDEuNzc2LjgzNC40MjIuMDc5IDEuMDgtLjQgMS40NjQtMS4xMTUuMzg0LS43MTYuMDM5LTEuNDIyLS4xOTUtMS45NzctLjIzNS0uNTU1LjE2My0uODYzLjM1NS0xLjA2NmwyLjAyLTIuMTQ5Yy4zNDEtLjM2Mi42OC0uNTQ2LjY4LTEuMjQzIDAtLjY5Ny0yLjY5NS0zLjk2LTIuNjk1LTMuOTZzLTIuMjc0LjQzNi0yLjU4LjQzNmMtLjMwNyAwLS45NzItLjI1Ni0xLjU4NS0uNDYxLS42MTMtLjIwNS0xLjAyMi0uMjA2LTEuMDIyLS4yMDZ6IiBmaWxsPSIjZmI0YzIxIj48L3BhdGg+PC9zdmc+"],"Supabase":["#27b67f0d","data:image/svg+xml;base64,PHN2ZyB2aWV3Qm94PSIwIDAgMjQgMjQiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyIgd2lkdGg9IjI4IiBoZWlnaHQ9IjI4Ij48cGF0aCBmaWxsPSIjM2VjZjhlIiBkPSJNMTMgMCAxIDE0aDEyeiI+PC9wYXRoPjxwYXRoIGZpbGw9IiMyNGI2N2UiIGQ9Ik0xMSAyNCAyMyAxMEgxMXoiPjwvcGF0aD48L3N2Zz4="],"Slack":["#6432740d","data:image/svg+xml;base64,PHN2ZyB2aWV3Qm94PSIwIDAgMjQgMjQiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyIgd2lkdGg9IjI4IiBoZWlnaHQ9IjI4Ij48ZyBmaWxsPSIjMzZjNWYwIiB0cmFuc2Zvcm09InJvdGF0ZSgwIDEyIDEyKSI+PHJlY3QgeD0iMCIgeT0iNi4yIiB3aWR0aD0iMTEuNCIgaGVpZ2h0PSI1LjIiIHJ4PSIyLjYiPjwvcmVjdD48cGF0aCBkPSJNMTEuNCA1LjNIOC44YTIuNiAyLjYgMCAxIDEgMi42LTIuNloiPjwvcGF0aD48L2c+PGcgZmlsbD0iIzJlYjY3ZCIgdHJhbnNmb3JtPSJyb3RhdGUoOTAgMTIgMTIpIj48cmVjdCB4PSIwIiB5PSI2LjIiIHdpZHRoPSIxMS40IiBoZWlnaHQ9IjUuMiIgcng9IjIuNiI+PC9yZWN0PjxwYXRoIGQ9Ik0xMS40IDUuM0g4LjhhMi42IDIuNiAwIDEgMSAyLjYtMi42WiI+PC9wYXRoPjwvZz48ZyBmaWxsPSIjZWNiMjJlIiB0cmFuc2Zvcm09InJvdGF0ZSgxODAgMTIgMTIpIj48cmVjdCB4PSIwIiB5PSI2LjIiIHdpZHRoPSIxMS40IiBoZWlnaHQ9IjUuMiIgcng9IjIuNiI+PC9yZWN0PjxwYXRoIGQ9Ik0xMS40IDUuM0g4LjhhMi42IDIuNiAwIDEgMSAyLjYtMi42WiI+PC9wYXRoPjwvZz48ZyBmaWxsPSIjZTAxZTVhIiB0cmFuc2Zvcm09InJvdGF0ZSgyNzAgMTIgMTIpIj48cmVjdCB4PSIwIiB5PSI2LjIiIHdpZHRoPSIxMS40IiBoZWlnaHQ9IjUuMiIgcng9IjIuNiI+PC9yZWN0PjxwYXRoIGQ9Ik0xMS40IDUuM0g4LjhhMi42IDIuNiAwIDEgMSAyLjYtMi42WiI+PC9wYXRoPjwvZz48L3N2Zz4="],"Linear":["#5e61ec0d","data:image/svg+xml;base64,PHN2ZyB2aWV3Qm94PSIwIDAgMjQgMjQiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyIgd2lkdGg9IjI4IiBoZWlnaHQ9IjI4Ij48cGF0aCBkPSJNMi44ODYgNC4xOEExMS45ODIgMTEuOTgyIDAgMCAxIDExLjk5IDBDMTguNjI0IDAgMjQgNS4zNzYgMjQgMTIuMDA5YzAgMy42NC0xLjYyIDYuOTAzLTQuMTggOS4xMDVMMi44ODcgNC4xOFpNMS44MTcgNS42MjZsMTYuNTU2IDE2LjU1NmMtLjUyNC4zMy0xLjA3NS42Mi0xLjY1Ljg2NkwuOTUxIDcuMjc3Yy4yNDctLjU3NS41MzctMS4xMjYuODY2LTEuNjVaTS4zMjIgOS4xNjNsMTQuNTE1IDE0LjUxNWMtLjcxLjE3Mi0xLjQ0My4yODItMi4xOTUuMzIyTDAgMTEuMzU4YTEyIDEyIDAgMCAxIC4zMjItMi4xOTVabS0uMTcgNC44NjIgOS44MjMgOS44MjRhMTIuMDIgMTIuMDIgMCAwIDEtOS44MjQtOS44MjRaIiBmaWxsPSIjNWU2MWVjIj48L3BhdGg+PC9zdmc+"],"Docker":["#1882ed0d","data:image/svg+xml;base64,PHN2ZyB2aWV3Qm94PSIwIDAgMjQgMjQiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyIgd2lkdGg9IjI4IiBoZWlnaHQ9IjI4Ij48cGF0aCBkPSJNMTMuOTgzIDExLjA3OGgyLjExOWEuMTg2LjE4NiAwIDAwLjE4Ni0uMTg1VjkuMDA2YS4xODYuMTg2IDAgMDAtLjE4Ni0uMTg2aC0yLjExOWEuMTg1LjE4NSAwIDAwLS4xODUuMTg1djEuODg4YzAgLjEwMi4wODMuMTg1LjE4NS4xODVtLTIuOTU0LTUuNDNoMi4xMThhLjE4Ni4xODYgMCAwMC4xODYtLjE4NlYzLjU3NGEuMTg2LjE4NiAwIDAwLS4xODYtLjE4NWgtMi4xMThhLjE4NS4xODUgMCAwMC0uMTg1LjE4NXYxLjg4OGMwIC4xMDIuMDgyLjE4NS4xODUuMTg1bTAgMi43MTZoMi4xMThhLjE4Ny4xODcgMCAwMC4xODYtLjE4NlY2LjI5YS4xODYuMTg2IDAgMDAtLjE4Ni0uMTg1aC0yLjExOGEuMTg1LjE4NSAwIDAwLS4xODUuMTg1djEuODg3YzAgLjEwMi4wODIuMTg1LjE4NS4xODZtLTIuOTMgMGgyLjEyYS4xODYuMTg2IDAgMDAuMTg0LS4xODZWNi4yOWEuMTg1LjE4NSAwIDAwLS4xODUtLjE4NUg4LjFhLjE4NS4xODUgMCAwMC0uMTg1LjE4NXYxLjg4N2MwIC4xMDIuMDgzLjE4NS4xODUuMTg2bS0yLjk2NCAwaDIuMTE5YS4xODYuMTg2IDAgMDAuMTg1LS4xODZWNi4yOWEuMTg1LjE4NSAwIDAwLS4xODUtLjE4NUg1LjEzNmEuMTg2LjE4NiAwIDAwLS4xODYuMTg1djEuODg3YzAgLjEwMi4wODQuMTg1LjE4Ni4xODZtNS44OTMgMi43MTVoMi4xMThhLjE4Ni4xODYgMCAwMC4xODYtLjE4NVY5LjAwNmEuMTg2LjE4NiAwIDAwLS4xODYtLjE4NmgtMi4xMThhLjE4NS4xODUgMCAwMC0uMTg1LjE4NXYxLjg4OGMwIC4xMDIuMDgyLjE4NS4xODUuMTg1bS0yLjkzIDBoMi4xMmEuMTg1LjE4NSAwIDAwLjE4NC0uMTg1VjkuMDA2YS4xODUuMTg1IDAgMDAtLjE4NC0uMTg2aC0yLjEyYS4xODUuMTg1IDAgMDAtLjE4NC4xODV2MS44ODhjMCAuMTAyLjA4My4xODUuMTg1LjE4NW0tMi45NjQgMGgyLjExOWEuMTg1LjE4NSAwIDAwLjE4NS0uMTg1VjkuMDA2YS4xODUuMTg1IDAgMDAtLjE4NC0uMTg2aC0yLjEyYS4xODYuMTg2IDAgMDAtLjE4Ni4xODZ2MS44ODdjMCAuMTAyLjA4NC4xODUuMTg2LjE4NW0tMi45MiAwaDIuMTJhLjE4NS4xODUgMCAwMC4xODQtLjE4NVY5LjAwNmEuMTg1LjE4NSAwIDAwLS4xODQtLjE4NmgtMi4xMmEuMTg1LjE4NSAwIDAwLS4xODQuMTg1djEuODg4YzAgLjEwMi4wODIuMTg1LjE4NS4xODVNMjMuNzYzIDkuODljLS4wNjUtLjA1MS0uNjcyLS41MS0xLjk1NC0uNTEtLjMzOC4wMDEtLjY3Ni4wMy0xLjAxLjA4Ny0uMjQ4LTEuNy0xLjY1My0yLjUzLTEuNzE2LTIuNTY2bC0uMzQ0LS4xOTktLjIyNi4zMjdjLS4yODQuNDM4LS40OS45MjItLjYxMiAxLjQzLS4yMy45Ny0uMDkgMS44ODIuNDAzIDIuNjYxLS41OTUuMzMyLTEuNTUuNDEzLTEuNzQ0LjQySC43NTFhLjc1MS43NTEgMCAwMC0uNzUuNzQ4IDExLjM3NiAxMS4zNzYgMCAwMC42OTIgNC4wNjJjLjU0NSAxLjQyOCAxLjM1NSAyLjQ4IDIuNDEgMy4xMjQgMS4xOC43MjMgMy4xIDEuMTM3IDUuMjc1IDEuMTM3Ljk4My4wMDMgMS45NjMtLjA4NiAyLjkzLS4yNjZhMTIuMjQ4IDEyLjI0OCAwIDAwMy44MjMtMS4zODljLjk4LS41NjcgMS44Ni0xLjI4OCAyLjYxLTIuMTM2IDEuMjUyLTEuNDE4IDEuOTk4LTIuOTk3IDIuNTUzLTQuNGguMjIxYzEuMzcyIDAgMi4yMTUtLjU0OSAyLjY4LTEuMDA5LjMwOS0uMjkzLjU1LS42NS43MDctMS4wNDZsLjA5OC0uMjg4WiIgZmlsbD0iIzE4ODJlZCI+PC9wYXRoPjwvc3ZnPg=="],"Gitlab":["#fc61290d","data:image/svg+xml;base64,PHN2ZyB2aWV3Qm94PSIwIDAgMjQgMjQiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyIgd2lkdGg9IjI4IiBoZWlnaHQ9IjI4Ij48cGF0aCBkPSJtMjMuNjAwNCA5LjU5MjctLjAzMzctLjA4NjJMMjAuMy45ODE0YS44NTEuODUxIDAgMCAwLS4zMzYyLS40MDUuODc0OC44NzQ4IDAgMCAwLS45OTk3LjA1MzkuODc0OC44NzQ4IDAgMCAwLS4yOS40Mzk5bC0yLjIwNTUgNi43NDhINy41Mzc1bC0yLjIwNTctNi43NDhhLjg1NzMuODU3MyAwIDAgMC0uMjktLjQ0MTIuODc0OC44NzQ4IDAgMCAwLS45OTk3LS4wNTM3Ljg1ODUuODU4NSAwIDAgMC0uMzM2Mi40MDQ5TC40MzMyIDkuNTAxNWwtLjAzMjUuMDg2MmE2LjA2NTcgNi4wNjU3IDAgMCAwIDIuMDExOSA3LjAxMDVsLjAxMTMuMDA4Ny4wMy4wMjEzIDQuOTc2IDMuNzI2NCAyLjQ2MiAxLjg2MzMgMS40OTk1IDEuMTMyMWExLjAwODUgMS4wMDg1IDAgMCAwIDEuMjE5NyAwbDEuNDk5NS0xLjEzMjEgMi40NjE5LTEuODYzMyA1LjAwNi0zLjc0ODkuMDEyNS0uMDFhNi4wNjgyIDYuMDY4MiAwIDAgMCAyLjAwOTQtNy4wMDN6IiBmaWxsPSIjZmM2MTI5Ij48L3BhdGg+PC9zdmc+"],"Vercel":["#fff","data:image/svg+xml;base64,PHN2ZyB2aWV3Qm94PSIwIDAgMjQgMjQiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyIgd2lkdGg9IjI4IiBoZWlnaHQ9IjI4Ij48cGF0aCBkPSJNMjQgMjIuNTI1SDBsMTItMjEuMDUgMTIgMjEuMDV6IiBmaWxsPSIjMTQxNjFkIj48L3BhdGg+PC9zdmc+"],"Anthropic":["#d777530d","data:image/svg+xml;base64,PHN2ZyB2aWV3Qm94PSIwIDAgMjQgMjQiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyIgd2lkdGg9IjI4IiBoZWlnaHQ9IjI4Ij48cGF0aCBkPSJNMTcuMzA0MSAzLjU0MWgtMy42NzE4bDYuNjk2IDE2LjkxOEgyNFptLTEwLjYwODIgMEwwIDIwLjQ1OWgzLjc0NDJsMS4zNjkzLTMuNTUyN2g3LjAwNTJsMS4zNjkzIDMuNTUyOGgzLjc0NDJMMTAuNTM2MyAzLjU0MDlabS0uMzcxMiAxMC4yMjMyIDIuMjkxNC01Ljk0NTYgMi4yOTE0IDUuOTQ1NloiIGZpbGw9IiNkNzc3NTMiPjwvcGF0aD48L3N2Zz4="],"Googlemaps":["#25a46d0d","data:image/svg+xml;base64,PHN2ZyB2aWV3Qm94PSIwIDAgMjQgMjQiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyIgd2lkdGg9IjI4IiBoZWlnaHQ9IjI4Ij48cGF0aCBkPSJNMTkuNTI3IDQuNzk5YzEuMjEyIDIuNjA4LjkzNyA1LjY3OC0uNDA1IDguMTczLTEuMTAxIDIuMDQ3LTIuNzQ0IDMuNzQtNC4wOTggNS42MTQtLjYxOS44NTgtMS4yNDQgMS43NS0xLjY2OSAyLjcyNy0uMTQxLjMyNS0uMjYzLjY1OC0uMzgzLjk5Mi0uMTIxLjMzMy0uMjI0LjY3My0uMzQgMS4wMDgtLjEwOS4zMTQtLjIzNi42ODQtLjYyNy42ODdoLS4wMDdjLS40NjYtLjAwMS0uNTc5LS41My0uNjk1LS44ODctLjI4NC0uODc0LS41ODEtMS43MTMtMS4wMTktMi41MjUtLjUxLS45NDQtMS4xNDUtMS44MTctMS43OS0yLjY3MUwxOS41MjcgNC43OTl6TTguNTQ1IDcuNzA1bC0zLjk1OSA0LjcwN2MuNzI0IDEuNTQgMS44MjEgMi44NjMgMi44NzEgNC4xOC4yNDcuMzEuNDk0LjYyMi43MzcuOTM2bDQuOTg0LTUuOTI1LS4wMjkuMDFjLTEuNzQxLjYwMS0zLjY5MS0uMjkxLTQuMzkyLTEuOTg3YTMuMzc3IDMuMzc3IDAgMCAxLS4yMDktLjcxNmMtLjA2My0uNDM3LS4wNzctLjc2MS0uMDA0LTEuMTk4bC4wMDEtLjAwN3pNNS40OTIgMy4xNDlsLS4wMDMuMDA0Yy0xLjk0NyAyLjQ2Ni0yLjI4MSA1Ljg4LTEuMTE3IDguNzdsNC43ODUtNS42ODktLjA1OC0uMDUtMy42MDctMy4wMzV6TTE0LjY2MS40MzZsLTMuODM4IDQuNTYzYS4yOTUuMjk1IDAgMCAxIC4wMjctLjAxYzEuNi0uNTUxIDMuNDAzLjE1IDQuMjIgMS42MjYuMTc2LjMxOS4zMjMuNjgzLjM3NyAxLjA0NS4wNjguNDQ2LjA4NS43NzMuMDEyIDEuMjJsLS4wMDMuMDE2IDMuODM2LTQuNTYxQTguMzgyIDguMzgyIDAgMCAwIDE0LjY3LjQzOWwtLjAwOS0uMDAzek05LjQ2NiA1Ljg2OEwxNC4xNjIuMjg1bC0uMDQ3LS4wMTJBOC4zMSA4LjMxIDAgMCAwIDExLjk4NiAwYTguNDM5IDguNDM5IDAgMCAwLTYuMTY5IDIuNzY2bC0uMDE2LjAxOCAzLjY2NSAzLjA4NHoiIGZpbGw9IiMyNWE0NmQiPjwvcGF0aD48L3N2Zz4="],"Redis":["#db33260d","data:image/svg+xml;base64,PHN2ZyB2aWV3Qm94PSIwIDAgMjQgMjQiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyIgd2lkdGg9IjI4IiBoZWlnaHQ9IjI4Ij48cGF0aCBkPSJNMjIuNzEgMTMuMTQ1Yy0xLjY2IDIuMDkyLTMuNDUyIDQuNDgzLTcuMDM4IDQuNDgzLTMuMjAzIDAtNC4zOTctMi44MjUtNC40OC01LjEyLjcwMSAxLjQ4NCAyLjA3MyAyLjY4NSA0LjIxNCAyLjYzIDQuMTE3LS4xMzMgNi45NC0zLjg1MiA2Ljk0LTcuMjM5IDAtNC4wNS0zLjAyMi02Ljk3Mi04LjI2OC02Ljk3Mi0zLjc1MiAwLTguNCAxLjQyOC0xMS40NTUgMy42ODVDMi41OSA2LjkzNyAzLjg4NSA5Ljk1OCA0LjM1IDkuNjI2YzIuNjQ4LTEuOTA0IDQuNzQ4LTMuMTMgNi43ODQtMy43NDRDOC4xMiA5LjI0NC44ODYgMTcuMDUgMCAxOC40MjVjLjEgMS4yNjEgMS42NiA0LjY0OCAyLjQyNCA0LjY0OC4yMzIgMCAuNDMxLS4xMzMuNjY0LS4zNjVhMTAwLjQ5IDEwMC40OSAwIDAgMCA1LjU0LTYuNzY1Yy4yMjIgMy4xMDQgMS43NDggNi44OTggNi4wMTQgNi44OTggMy44MTkgMCA3LjYwNC0yLjc1NiA5LjMzLTguOTY1LjItLjc2NC0uNzMtMS4zNjEtMS4yNjEtLjczem0tNC4zNDktNS4wMTNjMCAxLjk1OS0xLjkyNiAyLjkyMi0zLjY4NSAyLjkyMi0uOTQxIDAtMS42NjQtLjI0Ny0yLjIzNS0uNTY4IDEuMDUxLTEuNTkyIDIuMDkyLTMuMjI1IDMuMjEtNC45NzMgMS45NzIuMzM0IDIuNzEgMS40MyAyLjcxIDIuNjE5eiIgZmlsbD0iI2RiMzMyNiI+PC9wYXRoPjwvc3ZnPg=="],"Stripe":["#6558f50d","data:image/svg+xml;base64,PHN2ZyB2aWV3Qm94PSIwIDAgMjQgMjQiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyIgd2lkdGg9IjI4IiBoZWlnaHQ9IjI4Ij48cGF0aCBkPSJNMTMuOTc2IDkuMTVjLTIuMTcyLS44MDYtMy4zNTYtMS40MjYtMy4zNTYtMi40MDkgMC0uODMxLjY4My0xLjMwNSAxLjkwMS0xLjMwNSAyLjIyNyAwIDQuNTE1Ljg1OCA2LjA5IDEuNjMxbC44OS01LjQ5NEMxOC4yNTIuOTc1IDE1LjY5NyAwIDEyLjE2NSAwIDkuNjY3IDAgNy41ODkuNjU0IDYuMTA0IDEuODcyIDQuNTYgMy4xNDcgMy43NTcgNC45OTIgMy43NTcgNy4yMThjMCA0LjAzOSAyLjQ2NyA1Ljc2IDYuNDc2IDcuMjE5IDIuNTg1LjkyIDMuNDQ1IDEuNTc0IDMuNDQ1IDIuNTgzIDAgLjk4LS44NCAxLjU0NS0yLjM1NCAxLjU0NS0xLjg3NSAwLTQuOTY1LS45MjEtNi45OS0yLjEwOWwtLjkgNS41NTVDNS4xNzUgMjIuOTkgOC4zODUgMjQgMTEuNzE0IDI0YzIuNjQxIDAgNC44NDMtLjYyNCA2LjMyOC0xLjgxMyAxLjY2NC0xLjMwNSAyLjUyNS0zLjIzNiAyLjUyNS01LjczMiAwLTQuMTI4LTIuNTI0LTUuODUxLTYuNTk0LTcuMzA1aC4wMDN6IiBmaWxsPSIjNjU1OGY1Ij48L3BhdGg+PC9zdmc+"],"Cloudflare":["#fa81000d","data:image/svg+xml;base64,PHN2ZyB2aWV3Qm94PSIwIDAgMjQgMjQiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyIgd2lkdGg9IjI4IiBoZWlnaHQ9IjI4Ij48cGF0aCBkPSJNMTYuNTA4OCAxNi44NDQ3Yy4xNDc1LS41MDY4LjA5MDgtLjk3MDctLjE1NTMtMS4zMTU0LS4yMjQ2LS4zMTY0LS42MDQ1LS40OTktMS4wNjE1LS41MjA1bC04LjY1OTItLjExMjNhLjE1NTkuMTU1OSAwIDAgMS0uMTMzMy0uMDcxM2MtLjAyODMtLjA0Mi0uMDM1MS0uMDk4Ni0uMDIxLS4xNTUzLjAyNzgtLjA4NC4xMTIzLS4xNDg0LjIwMzYtLjE1NjJsOC43MzU5LS4xMTIzYzEuMDM1MS0uMDQ4OSAyLjE2MDEtLjg4NjggMi41NTM3LTEuOTEzNmwuNDk5LTEuMzAxM2MuMDIxNS0uMDU2MS4wMjkzLS4xMTI4LjAxNDctLjE2OC0uNTYyNS0yLjU0NjMtMi44MzUtNC40NDUzLTUuNTQ5OS00LjQ0NTMtMi41MDM5IDAtNC42Mjg0IDEuNjE3Ny01LjM4NzYgMy44NjE0LS40OTI3LS4zNjU4LTEuMTE4Ny0uNTYyNS0xLjc5NC0uNDk5LTEuMjAyNi4xMTktMi4xNjY1IDEuMDgzLTIuMjg2MSAyLjI4NTYtLjAyODMuMzEtLjAwNjkuNjEyOC4wNjM1Ljg5NEMxLjU2ODMgMTMuMTcxIDAgMTQuNzc1NCAwIDE2Ljc1MmMwIC4xNzQ4LjAxNDIuMzUxNS4wMzUyLjUyNzMuMDE0MS4wODMuMDg0NC4xNDc1LjE2ODkuMTQ3NWgxNS45ODE0Yy4wOTA5IDAgLjE3NTgtLjA2NDUuMjAzMi0uMTU1M2wuMTItLjQyNjh6bTIuNzU2OC01LjU2MzRjLS4wNzcxIDAtLjE2MTEgMC0uMjM4My4wMTEyLS4wNTY2IDAtLjEwNTQuMDQxNS0uMTI3LjA5NzZsLS4zMzc4IDEuMTc0NGMtLjE0NzUuNTA2OC0uMDkxOC45NzA3LjE1NDMgMS4zMTY0LjIyNTYuMzE2NC42MDU1LjQ5OCAxLjA2MjUuNTE5NWwxLjg0MzcuMTEzM2MuMDU1NyAwIC4xMDU1LjAyNjMuMTMyOS4wNzAzLjAyODMuMDQzLjAzNTEuMTA3NC4wMjE0LjE1NjItLjAyODMuMDg0LS4xMTMyLjE0ODUtLjIwNC4xNTUzbC0xLjkyMS4xMTIzYy0xLjA0MS4wNDg4LTIuMTU4Mi44ODY3LTIuNTUyNyAxLjkxNGwtLjE0MDYuMzU4NWMtLjAyODMuMDcxMy4wMjE1LjE0MTYuMDk4Ni4xNDE2aDYuNTk3N2MuMDc3MSAwIC4xNDc0LS4wNDg5LjE2OS0uMTI2LjExMjItLjQwODIuMTc1Ny0uODM3LjE3NTctMS4yODAzIDAtMi42MDI1LTIuMTI1LTQuNzI3LTQuNzM0NC00LjcyNyIgZmlsbD0iI2ZhODEwMCI+PC9wYXRoPjwvc3ZnPg=="],"Sentry":["#4839570d","data:image/svg+xml;base64,PHN2ZyB2aWV3Qm94PSIwIDAgMjQgMjQiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyIgd2lkdGg9IjI4IiBoZWlnaHQ9IjI4Ij48cGF0aCBkPSJNMTMuOTEgMi41MDVjLS44NzMtMS40NDgtMi45NzItMS40NDgtMy44NDQgMEw2LjkwNCA3LjkyYTE1LjQ3OCAxNS40NzggMCAwIDEgOC41MyAxMi44MTFoLTIuMjIxQTEzLjMwMSAxMy4zMDEgMCAwIDAgNS43ODQgOS44MTRsLTIuOTI2IDUuMDZhNy42NSA3LjY1IDAgMCAxIDQuNDM1IDUuODQ4SDIuMTk0YS4zNjUuMzY1IDAgMCAxLS4yOTgtLjUzNGwxLjQxMy0yLjQwMmE1LjE2IDUuMTYgMCAwIDAtMS42MTQtLjkxM0wuMjk2IDE5LjI3NWEyLjE4MiAyLjE4MiAwIDAgMCAuODEyIDIuOTk5IDIuMjQgMi4yNCAwIDAgMCAxLjA4Ni4yODhoNi45ODNhOS4zMjIgOS4zMjIgMCAwIDAtMy44NDUtOC4zMThsMS4xMS0xLjkyMmExMS40NyAxMS40NyAwIDAgMSA0Ljk1IDEwLjI0aDUuOTE1YTE3LjI0MiAxNy4yNDIgMCAwIDAtNy44ODUtMTUuMjhsMi4yNDQtMy44NDVhLjM3LjM3IDAgMCAxIC41MDQtLjEzYy4yNTUuMTQgOS43NSAxNi43MDggOS45MjggMTYuOWEuMzY1LjM2NSAwIDAgMS0uMzI3LjU0M2gtMi4yODdjLjAyOS42MTIuMDI5IDEuMjIzIDAgMS44MzFoMi4yOTdhMi4yMDYgMi4yMDYgMCAwIDAgMS45MjItMy4zMXoiIGZpbGw9IiM0ODM5NTciPjwvcGF0aD48L3N2Zz4="],"Openai":["#0d957b0d","data:image/svg+xml;base64,PHN2ZyB2aWV3Qm94PSIwIDAgMjQgMjQiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyIgd2lkdGg9IjI4IiBoZWlnaHQ9IjI4Ij48cGF0aCBkPSJNMjIuMjgxOSA5LjgyMTFhNS45ODQ3IDUuOTg0NyAwIDAgMC0uNTE1Ny00LjkxMDggNi4wNDYyIDYuMDQ2MiAwIDAgMC02LjUwOTgtMi45QTYuMDY1MSA2LjA2NTEgMCAwIDAgNC45ODA3IDQuMTgxOGE1Ljk4NDcgNS45ODQ3IDAgMCAwLTMuOTk3NyAyLjkgNi4wNDYyIDYuMDQ2MiAwIDAgMCAuNzQyNyA3LjA5NjYgNS45OCA1Ljk4IDAgMCAwIC41MTEgNC45MTA3IDYuMDUxIDYuMDUxIDAgMCAwIDYuNTE0NiAyLjkwMDFBNS45ODQ3IDUuOTg0NyAwIDAgMCAxMy4yNTk5IDI0YTYuMDU1NyA2LjA1NTcgMCAwIDAgNS43NzE4LTQuMjA1OCA1Ljk4OTQgNS45ODk0IDAgMCAwIDMuOTk3Ny0yLjkwMDEgNi4wNTU3IDYuMDU1NyAwIDAgMC0uNzQ3NS03LjA3Mjl6bS05LjAyMiAxMi42MDgxYTQuNDc1NSA0LjQ3NTUgMCAwIDEtMi44NzY0LTEuMDQwOGwuMTQxOS0uMDgwNCA0Ljc3ODMtMi43NTgyYS43OTQ4Ljc5NDggMCAwIDAgLjM5MjctLjY4MTN2LTYuNzM2OWwyLjAyIDEuMTY4NmEuMDcxLjA3MSAwIDAgMSAuMDM4LjA1MnY1LjU4MjZhNC41MDQgNC41MDQgMCAwIDEtNC40OTQ1IDQuNDk0NHptLTkuNjYwNy00LjEyNTRhNC40NzA4IDQuNDcwOCAwIDAgMS0uNTM0Ni0zLjAxMzdsLjE0Mi4wODUyIDQuNzgzIDIuNzU4MmEuNzcxMi43NzEyIDAgMCAwIC43ODA2IDBsNS44NDI4LTMuMzY4NXYyLjMzMjRhLjA4MDQuMDgwNCAwIDAgMS0uMDMzMi4wNjE1TDkuNzQgMTkuOTUwMmE0LjQ5OTIgNC40OTkyIDAgMCAxLTYuMTQwOC0xLjY0NjR6TTIuMzQwOCA3Ljg5NTZhNC40ODUgNC40ODUgMCAwIDEgMi4zNjU1LTEuOTcyOFYxMS42YS43NjY0Ljc2NjQgMCAwIDAgLjM4NzkuNjc2NWw1LjgxNDQgMy4zNTQzLTIuMDIwMSAxLjE2ODVhLjA3NTcuMDc1NyAwIDAgMS0uMDcxIDBsLTQuODMwMy0yLjc4NjVBNC41MDQgNC41MDQgMCAwIDEgMi4zNDA4IDcuODcyem0xNi41OTYzIDMuODU1OEwxMy4xMDM4IDguMzY0IDE1LjExOTIgNy4yYS4wNzU3LjA3NTcgMCAwIDEgLjA3MSAwbDQuODMwMyAyLjc5MTNhNC40OTQ0IDQuNDk0NCAwIDAgMS0uNjc2NSA4LjEwNDJ2LTUuNjc3MmEuNzkuNzkgMCAwIDAtLjQwNy0uNjY3em0yLjAxMDctMy4wMjMxbC0uMTQyLS4wODUyLTQuNzczNS0yLjc4MThhLjc3NTkuNzc1OSAwIDAgMC0uNzg1NCAwTDkuNDA5IDkuMjI5N1Y2Ljg5NzRhLjA2NjIuMDY2MiAwIDAgMSAuMDI4NC0uMDYxNWw0LjgzMDMtMi43ODY2YTQuNDk5MiA0LjQ5OTIgMCAwIDEgNi42ODAyIDQuNjZ6TTguMzA2NSAxMi44NjNsLTIuMDItMS4xNjM4YS4wODA0LjA4MDQgMCAwIDEtLjAzOC0uMDU2N1Y2LjA3NDJhNC40OTkyIDQuNDk5MiAwIDAgMSA3LjM3NTctMy40NTM3bC0uMTQyLjA4MDVMOC43MDQgNS40NTlhLjc5NDguNzk0OCAwIDAgMC0uMzkyNy42ODEzem0xLjA5NzYtMi4zNjU0bDIuNjAyLTEuNDk5OCAyLjYwNjkgMS40OTk4djIuOTk5NGwtMi41OTc0IDEuNDk5Ny0yLjYwNjctMS40OTk3WiIgZmlsbD0iIzBkOTU3YiI+PC9wYXRoPjwvc3ZnPg=="],"Postgresql":["#3871980d","data:image/svg+xml;base64,PHN2ZyB2aWV3Qm94PSIwIDAgMjQgMjQiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyIgd2lkdGg9IjI4IiBoZWlnaHQ9IjI4Ij48cGF0aCBkPSJNMjMuNTU5NCAxNC43MjI4YS41MjY5LjUyNjkgMCAwIDAtLjA1NjMtLjExOTFjLS4xMzktLjI2MzItLjQ3NjgtLjM0MTgtMS4wMDc0LS4yMzIxLTEuNjUzMy4zNDExLTIuMjkzNS4xMzEyLTIuNTI1Ni0uMDE5MSAxLjM0Mi0yLjA0ODIgMi40NDUtNC41MjIgMy4wNDExLTYuODI5Ny4yNzE0LTEuMDUwNy43OTgyLTMuNTIzNy4xMjIyLTQuNzMxNmExLjU2NDEgMS41NjQxIDAgMCAwLS4xNTA5LS4yMzVDMjEuNjkzMS45MDg2IDE5LjgwMDcuMDI0OCAxNy41MDk5LjAwMDVjLTEuNDk0Ny0uMDE1OC0yLjc3MDUuMzQ2MS0zLjExNjEuNDc5NGE5LjQ0OSA5LjQ0OSAwIDAgMC0uNTE1OS0uMDgxNiA4LjA0NCA4LjA0NCAwIDAgMC0xLjMxMTQtLjEyNzhjLTEuMTgyMi0uMDE4NC0yLjIwMzguMjY0Mi0zLjA0OTguODQwNi0uODU3My0uMzIxMS00Ljc4ODgtMS42NDUtNy4yMjE5LjA3ODhDLjkzNTkgMi4xNTI2LjMwODYgMy44NzMzLjQzMDIgNi4zMDQzYy4wNDA5LjgxOC41MDY5IDMuMzM0IDEuMjQyMyA1Ljc0MzYuNDU5OCAxLjUwNjUuOTM4NyAyLjcwMTkgMS40MzM0IDMuNTgyLjU1My45OTQyIDEuMTI1OSAxLjU5MzMgMS43MTQzIDEuNzg5NS40NDc0LjE0OTEgMS4xMzI3LjE0NDEgMS44NTgxLS43Mjc5LjgwMTItLjk2MzUgMS41OTAzLTEuODI1OCAxLjk0NDYtMi4yMDY5LjQzNTEuMjM1NS45MDY0LjM2MjUgMS4zOS4zNzcyYS4wNTY5LjA1NjkgMCAwIDAgLjAwMDQuMDA0MSAxMS4wMzEyIDExLjAzMTIgMCAwIDAtLjI0NzIuMzA1NGMtLjMzODkuNDMwMi0uNDA5NC41MTk3LTEuNTAwMi43NDQzLS4zMTAyLjA2NC0xLjEzNDQuMjMzOS0xLjE0NjQuODExNS0uMDAyNS4xMjI0LjAzMjkuMjMwOS4wOTE5LjMyNjguMjI2OS40MjMxLjkyMTYuNjA5NyAxLjAxNS42MzMxIDEuMzM0NS4zMzM1IDIuNTA0NC4wOTIgMy4zNzE0LS42Nzg3LS4wMTcgMi4yMzEuMDc3NSA0LjQxNzQuMzQ1NCA1LjA4NzQuMjIxMi41NTI5Ljc2MTggMS45MDQ1IDIuNDY5MiAxLjkwNDMuMjUwNSAwIC41MjYzLS4wMjkxLjgyOTYtLjA5NDEgMS43ODE5LS4zODIxIDIuNTU1Ny0xLjE2OTYgMi44NTUtMi45MDU5LjE1MDMtLjg3MDcuNDAxNi0yLjg3NTMuNTM4OC00LjEwMTIuMDE2OS0uMDcwMy4wMzU3LS4xMjA3LjA1Ny0uMTM2Mi4wMDA3LS4wMDA1LjA2OTctLjA0NzEuNDI3Mi4wMzA3YS4zNjczLjM2NzMgMCAwIDAgLjA0NDMuMDA2OGwuMjUzOS4wMjIzLjAxNDkuMDAxYy44NDY4LjAzODQgMS45MTE0LS4xNDI2IDIuNTMxMi0uNDMwOC42NDM4LS4yOTg4IDEuODA1Ny0xLjAzMjMgMS41OTUxLTEuNjY5OHpNMi4zNzEgMTEuODc2NWMtLjc0MzUtMi40MzU4LTEuMTc3OS00Ljg4NTEtMS4yMTIzLTUuNTcxOS0uMTA4Ni0yLjE3MTQuNDE3MS0zLjY4MjkgMS41NjIzLTQuNDkyNyAxLjgzNjctMS4yOTg2IDQuODM5OC0uNTQwOCA2LjEwOC0uMTMtLjAwMzIuMDAzMi0uMDA2Ni4wMDYxLS4wMDk4LjAwOTQtMi4wMjM4IDIuMDQ0LTEuOTc1OCA1LjUzNi0xLjk3MDggNS43NDk1LS4wMDAyLjA4MjMuMDA2Ni4xOTg5LjAxNjIuMzU5My4wMzQ4LjU4NzMuMDk5NiAxLjY4MDQtLjA3MzUgMi45MTg0LS4xNjA5IDEuMTUwNC4xOTM3IDIuMjc2NC45NzI4IDMuMDg5Mi4wODA2LjA4NDEuMTY0OC4xNjMxLjI1MTguMjM3NC0uMzQ2OC4zNzE0LTEuMTAwNCAxLjE5MjYtMS45MDI1IDIuMTU3Ni0uNTY3Ny42ODI1LS45NTk3LjU1MTctMS4wODg2LjUwODctLjM5MTktLjEzMDctLjgxMy0uNTg3MS0xLjIzODEtMS4zMjIzLS40Nzk2LS44MzktLjk2MzUtMi4wMzE3LTEuNDE1NS0zLjUxMjZ6bTYuMDA3MiA1LjA4NzFjLS4xNzExLS4wNDI4LS4zMjcxLS4xMTMyLS40MzIyLS4xNzcyLjA4ODktLjAzOTQuMjM3NC0uMDkwMi40ODMzLS4xNDA5IDEuMjgzMy0uMjY0MSAxLjQ4MTUtLjQ1MDYgMS45MTQzLTEuMDAwMi4wOTkyLS4xMjYuMjExNi0uMjY4Ny4zNjczLS40NDI2YS4zNTQ5LjM1NDkgMCAwIDAgLjA3MzctLjEyOThjLjE3MDgtLjE1MTMuMjcyNC0uMTA5OS40MzY5LS4wNDE3LjE1Ni4wNjQ2LjMwNzguMjYuMzY5NS40NzUyLjAyOTEuMTAxNi4wNjE5LjI5NDUtLjA0NTIuNDQ0NC0uOTA0MyAxLjI2NTgtMi4yMjE2IDEuMjQ5NC0zLjE2NzYgMS4wMTI4em0yLjA5NC0zLjk4OC0uMDUyNS4xNDFjLS4xMzMuMzU2Ni0uMjU2Ny42ODgxLS4zMzM0IDEuMDAzLS42Njc0LS4wMDIxLTEuMzE2OC0uMjg3Mi0xLjgxMDUtLjgwMjQtLjYyNzktLjY1NTEtLjkxMzEtMS41NjY0LS43ODI1LTIuNTAwNC4xODI4LTEuMzA3OS4xMTUzLTIuNDQ2OC4wNzktMy4wNTg2LS4wMDUtLjA4NTctLjAwOTUtLjE2MDctLjAxMjItLjIxOTkuMjk1Ny0uMjYyMSAxLjY2NTktLjk5NjIgMi42NDI5LS43NzI0LjQ0NTkuMTAyMi43MTc2LjQwNTcuODMwNS45MjguNTg0NiAyLjcwMzguMDc3NCAzLjgzMDctLjMzMDIgNC43MzYzLS4wODQuMTg2Ni0uMTYzMy4zNjI5LS4yMzExLjU0NTR6bTcuMzYzNyA0LjU3MjVjLS4wMTY5LjE3NjgtLjAzNTguMzc2LS4wNjE4LjU5NTlsLS4xNDYuNDM4M2EuMzU0Ny4zNTQ3IDAgMCAwLS4wMTgyLjEwNzdjLS4wMDU5LjQ3NDctLjA1NC42NDg5LS4xMTUuODY5My0uMDYzNC4yMjkyLS4xMzUzLjQ4OTEtLjE3OTQgMS4wNTc1LS4xMSAxLjQxNDMtLjg3ODIgMi4yMjY3LTIuNDE3MiAyLjU1NjUtMS41MTU1LjMyNTEtMS43ODQzLS40OTY4LTIuMDIxMi0xLjIyMTdhNi41ODI0IDYuNTgyNCAwIDAgMC0uMDc2OS0uMjI2NmMtLjIxNTQtLjU4NTgtLjE5MTEtMS40MTE5LS4xNTc0LTIuNTU1MS4wMTY1LS41NjEyLS4wMjQ5LTEuOTAxMy0uMzMwMi0yLjY0NjIuMDA0NC0uMjkzMi4wMTA2LS41OTA5LjAxOS0uODkxOGEuMzUyOS4zNTI5IDAgMCAwLS4wMTUzLS4xMTI2IDEuNDkyNyAxLjQ5MjcgMCAwIDAtLjA0MzktLjIwOGMtLjEyMjYtLjQyODMtLjQyMTMtLjc4NjYtLjc3OTctLjkzNTEtLjE0MjQtLjA1OS0uNDAzOC0uMTY3Mi0uNzE3OC0uMDg2OS4wNjctLjI3Ni4xODMxLS41ODc1LjMwOS0uOTI0OWwuMDUyOS0uMTQyYy4wNTk1LS4xNi4xMzQtLjMyNTcuMjEzLS41MDEyLjQyNjUtLjk0NzYgMS4wMTA2LTIuMjQ1My4zNzY2LTUuMTc3Mi0uMjM3NC0xLjA5ODEtMS4wMzA0LTEuNjM0My0yLjIzMjQtMS41MDk4LS43MjA3LjA3NDYtMS4zNzk5LjM2NTQtMS43MDg4LjUzMjFhNS42NzE2IDUuNjcxNiAwIDAgMC0uMTk1OC4xMDQxYy4wOTE4LTEuMTA2NC40Mzg2LTMuMTc0MSAxLjczNTctNC40ODIzYTQuMDMwNiA0LjAzMDYgMCAwIDEgLjMwMzMtLjI3Ni4zNTMyLjM1MzIgMCAwIDAgLjE0NDctLjA2NDRjLjc1MjQtLjU3MDYgMS42OTQ1LS44NTA2IDIuODAyLS44MzI1LjQwOTEuMDA2Ny44MDE3LjAzMzkgMS4xNzQyLjA4MSAxLjkzOS4zNTQ0IDMuMjQzOSAxLjQ0NjggNC4wMzU5IDIuMzgyNy44MTQzLjk2MjMgMS4yNTUyIDEuOTMxNSAxLjQzMTIgMi40NTQzLTEuMzIzMi0uMTM0Ni0yLjIyMzQuMTI2OC0yLjY3OTcuNzc5LS45OTI2IDEuNDE4OS41NDMgNC4xNzI5IDEuMjgxMSA1LjQ5NjQuMTM1My4yNDI2LjI1MjIuNDUyMi4yODg5LjU0MTMuMjQwMy41ODI1LjU1MTUuOTcxMy43Nzg3IDEuMjU1Mi4wNjk2LjA4Ny4xMzcyLjE3MTQuMTg4NS4yNDUtLjQwMDguMTE1NS0xLjEyMDguMzgyNS0xLjA1NTIgMS43MTctLjAxMjMuMTU2My0uMDQyMy40NDY5LS4wODM0LjgxNDgtLjA0NjEuMjA3Ny0uMDcwMi40NjAzLS4wOTk0Ljc2NjJ6bS44OTA1LTEuNjIxMWMtLjA0MDUtLjgzMTYuMjY5MS0uOTE4NS41OTY3LTEuMDEwNWEyLjg1NjYgMi44NTY2IDAgMCAwIC4xMzUtLjA0MDYgMS4yMDIgMS4yMDIgMCAwIDAgLjEzNDIuMTAzYy41NzAzLjM3NjUgMS41ODIzLjQyMTMgMy4wMDY4LjEzNDQtLjIwMTYuMTc2OS0uNTE4OS4zOTk0LS45NTMzLjYwMTEtLjQwOTguMTkwMy0xLjA5NTcuMzMzLTEuNzQ3My4zNjM2LS43MTk3LjAzMzYtMS4wODU5LS4wODA3LTEuMTcyMS0uMTUxem0uNTY5NS05LjI3MTJjLS4wMDU5LjM1MDgtLjA1NDIuNjY5Mi0uMTA1NCAxLjAwMTctLjA1NS4zNTc2LS4xMTIuNzI3NC0uMTI2NCAxLjE3NjItLjAxNDIuNDM2OC4wNDA0Ljg5MDkuMDkzMiAxLjMzMDEuMTA2Ni44ODcuMjE2IDEuODAwMy0uMjA3NSAyLjcwMTRhMy41MjcyIDMuNTI3MiAwIDAgMS0uMTg3Ni0uMzg1NmMtLjA1MjctLjEyNzYtLjE2NjktLjMzMjYtLjMyNTEtLjYxNjItLjYxNTYtMS4xMDQxLTIuMDU3NC0zLjY4OTYtMS4zMTkzLTQuNzQ0Ni4zNzk1LS41NDI3IDEuMzQwOC0uNTY2MSAyLjE3ODEtLjQ2M3ptLjIyODQgNy4wMTM3YTEyLjM3NjIgMTIuMzc2MiAwIDAgMC0uMDg1My0uMTA3NGwtLjAzNTUtLjA0NDRjLjcyNjItMS4xOTk1LjU4NDItMi4zODYyLjQ1NzgtMy40Mzg1LS4wNTE5LS40MzE4LS4xMDA5LS44Mzk2LS4wODg1LTEuMjIyNi4wMTI5LS40MDYxLjA2NjYtLjc1NDMuMTE4NS0xLjA5MTEuMDYzOS0uNDE1LjEyODgtLjg0NDMuMTEwOS0xLjM1MDUuMDEzNC0uMDUzMS4wMTg4LS4xMTU4LjAxMTgtLjE5MDItLjA0NTctLjQ4NTUtLjU5OTktMS45MzgtMS43Mjk0LTMuMjUzLS42MDc2LS43MDczLTEuNDg5Ni0xLjQ5NzItMi42ODg5LTIuMDM5NS41MjUxLS4xMDY2IDEuMjMyOC0uMjAzNSAyLjAyNDQtLjE4NTkgMi4wNTE1LjA0NTYgMy42NzQ2LjgxMzUgNC44MjQyIDIuMjgyNGEuOTA4LjkwOCAwIDAgMSAuMDY2Ny4xMDAyYy43MjMxIDEuMzU1Ni0uMjc2MiA2LjI3NTEtMi45ODY3IDEwLjU0MDV6bS04LjgxNjYtNi4xMTYyYy0uMDI1LjE3OTQtLjMwODkuNDIyNS0uNjIxMS40MjI1YS41ODIxLjU4MjEgMCAwIDEtLjA4MDktLjAwNTZjLS4xODczLS4wMjYtLjM3NjUtLjE0NC0uNTA1OS0uMzE1Ni0uMDQ1OC0uMDYwNS0uMTIwMy0uMTc4LS4xMDU1LS4yODQ0LjAwNTUtLjA0MDEuMDI2MS0uMDk4NS4wOTI1LS4xNDg4LjExODItLjA4OTQuMzUxOC0uMTIyNi42MDk2LS4wODY3LjMxNjMuMDQ0MS42NDI2LjE5MzguNjExMy40MTg2em03LjkzMDUtLjQxMTRjLjAxMTEuMDc5Mi0uMDQ5LjIwMS0uMTUzMS4zMTAyLS4wNjgzLjA3MTctLjIxMi4xOTYxLS40MDc5LjIyMzJhLjU0NTYuNTQ1NiAwIDAgMS0uMDc1LjAwNTJjLS4yOTM1IDAtLjU0MTQtLjIzNDQtLjU2MDctLjM3MTctLjAyNC0uMTc2NS4yNjQxLS4zMTA2LjU2MTEtLjM1Mi4yOTctLjA0MTQuNjExMS4wMDg4LjYzNTYuMTg1MXoiIGZpbGw9IiMzODcxOTgiPjwvcGF0aD48L3N2Zz4="],"N8n":["#fb49640d","data:image/svg+xml;base64,PHN2ZyB2aWV3Qm94PSIwIDAgMjQgMjQiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyIgd2lkdGg9IjI4IiBoZWlnaHQ9IjI4Ij48cGF0aCBkPSJNMjEuNDczNyA1LjY4NDJjLTEuMTc3MiAwLTIuMTY2My44MDUxLTIuNDQ2OCAxLjg5NDdoLTIuODk1NWMtMS4yMzUgMC0yLjI4OS44OTMtMi40OTIgMi4xMTFsLS4xMDM4LjYyM2ExLjI2MyAxLjI2MyAwIDAgMS0xLjI0NiAxLjA1NTVIMTEuMjg5Yy0uMjgwNS0xLjA4OTYtMS4yNjk2LTEuODk0Ny0yLjQ0NjgtMS44OTQ3cy0yLjE2NjMuODA1MS0yLjQ0NjcgMS44OTQ3SDQuOTczYy0uMjgwNS0xLjA4OTYtMS4yNjk2LTEuODk0Ny0yLjQ0NjgtMS44OTQ3QzEuMTMxMSA5LjQ3MzcgMCAxMC42MDQ3IDAgMTJzMS4xMzEgMi41MjYzIDIuNTI2MyAyLjUyNjNjMS4xNzcyIDAgMi4xNjYzLS44MDUxIDIuNDQ2OC0xLjg5NDdoMS40MjIzYy4yODA0IDEuMDg5NiAxLjI2OTYgMS44OTQ3IDIuNDQ2NyAxLjg5NDcgMS4xNzcyIDAgMi4xNjYzLS44MDUxIDIuNDQ2OC0xLjg5NDdoMS4wMDA4YTEuMjYzIDEuMjYzIDAgMCAxIDEuMjQ1OSAxLjA1NTVsLjEwMzguNjIzYy4yMDMgMS4yMTggMS4yNTcgMi4xMTEgMi40OTIgMi4xMTFoLjM2OTJjLjI4MDQgMS4wODk1IDEuMjY5NiAxLjg5NDcgMi40NDY4IDEuODk0NyAxLjM5NTIgMCAyLjUyNjMtMS4xMzEgMi41MjYzLTIuNTI2M3MtMS4xMzEtMi41MjYzLTIuNTI2My0yLjUyNjNjLTEuMTc3MiAwLTIuMTY2NC44MDUtMi40NDY4IDEuODk0N2gtLjM2OTJhMS4yNjMgMS4yNjMgMCAwIDEtMS4yNDYtMS4wNTU1bC0uMTAzNy0uNjIzQTIuNTIgMi41MiAwIDAgMCAxMy45NjA3IDEyYTIuNTIgMi41MiAwIDAgMCAuODIxLTEuNDc5NGwuMTAzOC0uNjIzYTEuMjYzIDEuMjYzIDAgMCAxIDEuMjQ1OS0xLjA1NTVoMi44OTU1Yy4yODA1IDEuMDg5NiAxLjI2OTYgMS44OTQ3IDIuNDQ2OCAxLjg5NDcgMS4zOTUyIDAgMi41MjYzLTEuMTMxIDIuNTI2My0yLjUyNjNzLTEuMTMxLTIuNTI2My0yLjUyNjMtMi41MjYzbTAgMS4yNjMyYTEuMjYzIDEuMjYzIDAgMCAxIDEuMjYzMSAxLjI2MzEgMS4yNjMgMS4yNjMgMCAwIDEtMS4yNjMxIDEuMjYzMiAxLjI2MyAxLjI2MyAwIDAgMS0xLjI2MzItMS4yNjMyIDEuMjYzIDEuMjYzIDAgMCAxIDEuMjYzMi0xLjI2MzFNMi41MjYzIDEwLjczNjhBMS4yNjMgMS4yNjMgMCAwIDEgMy43ODk1IDEyYTEuMjYzIDEuMjYzIDAgMCAxLTEuMjYzMiAxLjI2MzJBMS4yNjMgMS4yNjMgMCAwIDEgMS4yNjMyIDEyYTEuMjYzIDEuMjYzIDAgMCAxIDEuMjYzMS0xLjI2MzJtNi4zMTU4IDBBMS4yNjMgMS4yNjMgMCAwIDEgMTAuMTA1MyAxMmExLjI2MyAxLjI2MyAwIDAgMS0xLjI2MzIgMS4yNjMyQTEuMjYzIDEuMjYzIDAgMCAxIDcuNTc5IDEyYTEuMjYzIDEuMjYzIDAgMCAxIDEuMjYzMi0xLjI2MzJtMTAuMTA1MyAzLjc4OTVhMS4yNjMgMS4yNjMgMCAwIDEgMS4yNjMxIDEuMjYzMiAxLjI2MyAxLjI2MyAwIDAgMS0xLjI2MzEgMS4yNjMxIDEuMjYzIDEuMjYzIDAgMCAxLTEuMjYzMi0xLjI2MzEgMS4yNjMgMS4yNjMgMCAwIDEgMS4yNjMyLTEuMjYzMiIgZmlsbD0iI2ZiNDk2NCI+PC9wYXRoPjwvc3ZnPg=="],"Excalidraw":["#816bdf0d","data:image/svg+xml;base64,PHN2ZyB2aWV3Qm94PSIwIDAgMjQgMjQiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyIgd2lkdGg9IjI4IiBoZWlnaHQ9IjI4Ij48cGF0aCBkPSJNMjMuOTQyOCAxOS44MDU4YS4xOTYyLjE5NjIgMCAwIDAtLjE2NzktLjAzMzdjLTEuMjYtMS44NTUyLTIuODcyNy0zLjYxMDQtNC40MTg2LTUuMzE1MmwtLjI1MjEtLjI4NGMtLjAwMTYtLjA3MzItLjA2NjctLjEyMDctLjEzNDItLjE1MDQtLjAyODQtLjAyNzctLjA1NjItLjA1NTgtLjA4NDMtLjA4MzctLjA1MDUtLjEwMDUtLjE2ODUtLjE2NzMtLjI4NTgtLjEwMDUtLjQ3MDYuMjM0Ny0uOTA2OC41ODU1LTEuMzI3NC45MTk1LS41NTM2LjQzNDUtMS4xMDg1Ljg2OTUtMS42Mjk2IDEuMzU0YTUuMDU3NyA1LjA1NzcgMCAwIDAtLjU4NzkuNjE4NWMtLjA4NDIuMTE2OC0uMDE2OC4yMTcyLjA4NDMuMjY3Mi0uMzcwMS4zNjc3LS43NDAyLjczNi0xLjEwOSAxLjExOThhLjE4OTYuMTg5NiAwIDAgMC0uMDUwNi4xMzQyYzAgLjA1LjAzMzcuMS4wNjY4LjExNjhsLjY1NTkuNTAxMnYuMDE2OWMuOTIzNy45MTk0IDIuNTUzOCAyLjE3MjkgNC4yODQ0IDMuNTI2OC4yNTE1LjIwMS41MjA1LjQwMTQuNzcyNy42MDE3LjExNzMuMTM0Mi4yMzQ2LjI4NDcuMzM1Ny40MTgyLjA1MDYuMDY2Mi4xNjg1LjA4MzcuMjM1My4wMzMxLjAzMzcuMDMzNy4wODQzLjA2NjguMTE4LjEwMDVhLjIzOTUuMjM5NSAwIDAgMCAuMTAwNC4wMzM3LjE1MzQuMTUzNCAwIDAgMCAuMTM0OC0uMDY2OC4yMzcxLjIzNzEgMCAwIDAgLjAzMzEtLjEwMDRjLjAxNzUgMCAuMDE2OS4wMTY4LjAzMzcuMDE2OGEuMTkxNS4xOTE1IDAgMCAwIC4xMzQ4LS4wNTA1bDMuMDU4LTMuMzI2NWMuMTE5OC0uMTE1OS4wMTM1LS4yNjY4LS4wMDA1LS4yNjcyem0tNy42Mjc3LS4xMzM2LTEuNTQ1OS0xLjE3MDQtLjE1MS0uMDk5OGMtLjAzMzctLjAxNjktLjA2NzQtLjA1MDYtLjEwMTEtLjA2NjhsLS4xMTc0LS4xMDA1Yy42NTk3LS42NTkgMS4zMjk3LTEuMzA3NCAxLjk5OTYtMS45NTU3LS40ODc0LjQ4NDQtMS40NjIyIDEuOTA1Ny0xLjI2MDYgMi4zNzMzLjAwMjMgMCAuMDE4Ni4wNDE5LjA2NzQuMDg0Mi4zNzA0LjMxMS43Mzk4LjYyMzIgMS4xMDkuOTM1N3ptNC4wOTk3IDMuMTI2MS0xLjI3Ny0uOTdhMjYuOTA1NiAyNi45MDU2IDAgMCAwLTEuNTc5NS0xLjUwNDRjLjY4OS41MTgxIDEuMjc2OS45Njk0IDEuMzYxMSAxLjA1My42NzIyLjU4NS42Mzc5LjQ4NSAxLjA5MjIuODY5NmwuNTU0Mi40MDA4Yy0uMDczNS4xMDMtLjE1MS4xNDc3LS4xNTEuMTUxem0uMzM1Ny4yNTAzLS4wMzM3LS4wMTY4Yy4wNTA2LS4wMzMxLjEwMTEtLjA2NjguMTUxNy0uMTE2OHpNLjU4ODUgMy40NzUxYy4wMzMxLjIxNzIuMDg0My40MzQ0LjExNzQuNjM1NC4yMDE1IDEuMTAzLjQwMzEgMi4xMDYxLjc3MjYgMi44NTgzbC4xNTE2LjU2OGMuMDUwNi4yMTczLjEzNDIuNDg1LjIxODUuNTUxOS44NTY4Ljc1MjEgMi4xNjc0IDEuODcxNCAzLjU3ODUgMi45NDE5YS4xNzc1LjE3NzUgMCAwIDAgLjIxODUgMHMwIC4wMTYyLjAxNjguMDE2MmEuMTUyOC4xNTI4IDAgMCAwIC4xMTguMDUwNi4xOTEyLjE5MTIgMCAwIDAgLjEzNDEtLjA1MDZjMS43OTgtMS45ODg3IDMuMTQxOC0zLjYyNjcgNC4wOTk3LTQuOTk3NC4wNjc0LS4wNjY4LjA4NDMtLjE2NzMuMDg0My0uMjUxLjA2NjgtLjA2NjguMTE3My0uMTUwNC4xODQ3LS4yMDA0LjA2NjgtLjA2NjguMDY2OC0uMTg0IDAtLjIzNDZsLS4wMTY4LS4wMTYzYzAtLjAzMy0uMDE2OS0uMDgzNi0uMDUwNi0uMTAwNS0uNDItLjQwMDctLjcyMi0uNjg0OC0xLjA0MTYtLjk4NTZBOTMuNTU0NiA5My41NTQ2IDAgMCAxIDYuODIyIDEuOTg3NmMtLjAxNjktLjAxNjktLjAzMzctLjAzMzctLjA2NzQtLjAzMzctLjMzNTgtLjExNjgtMS4wMjQ4LS4yMzQxLTEuODgxNy0uMzg0NUMzLjU5NiAxLjM1MjcgMS44NjUgMS4wNTE5LjMwMjcuNTgzYzAgMC0uMTAxMSAwLS4xMTguMDE2OUwuMTM0OC42NTA1Qy4wNDk4LjcxMzkuMDIyMi43MDU4IDAgLjcxNjcuMDE3LjgxNzIuMDE3Ljg4NC4wNTA2IDEuMDAxM2MwIC4wMzMxLjA2NzMuMzAwOS4wNjczLjMzNHptNy4xOTA5IDQuNzgwMi0uMDMzNy4wMzM3YS4wMzYyLjAzNjIgMCAwIDEgLjAzMzctLjAzMzd6TTYuNTUzIDIuMjM4Yy4xMDEuMTAwNS41MjExLjUwMTkuNjIxNi41ODU1LS40MzY5LS4yMDEtMS41Mjg0LS43MDIyLTIuMDMzMy0uODY5NS41MDQzLjEwMDUgMS4xOTMzLjIwMSAxLjQxMTcuMjg0Wk0uNzkwMSAxLjQwMjdjLjI1MjEuNDM0NC40NTM3IDEuOTM4OC42NTUzIDMuNDA5NS0uMTE4LS40NjgyLS4yMDE2LS45MzU3LS4zMDI3LTEuMzcwOEMuOTkxNyAyLjY3My44NCAxLjk4NzYuNjM4NSAxLjM4NThjLjEyMzIgMCAuMTUxNi4wMjEyLjE1MTYuMDE2OXptLS4yODU4LS4zNjgzYzAtLjAxNjIgMC0uMDMzLS4wMTY5LS4wMzMuMDg0MyAwIC4xMzQyLjAxNjguMjAxNi4wNDk5LjAwMDYuMDA1Ny0uMTQ0OC0uMDE2OS0uMTg0Ny0uMDE2OXpNMjMuNjczOC44MTcyYy4wMTY5LS4wNjYyLS4zMzU4LS4zNjctLjIxODQtLjM4NDUuMjUyNy0uMDE2My4yNTI3LS40MDA4IDAtLjQwMDgtLjMzNTguMDE2OS0uNjg4NC4wOTk5LTEuMDA4LjE1MDQtLjU4NzguMTE2OC0xLjE5MjYuMjM0MS0xLjc4MS4zNjcxLTEuMzI3LjI4NDYtMi42Mzc1LjU4NTUtMy45NDgxLjkzNy0uNDAzMi4xMTY3LS44NTcuMjAwMy0xLjI0MzIuNDAwNy0uMTM0OC4wNjY4LS4xMTguMjAwNC0uMDUwNi4yODQtLjAzMzcuMDE2OS0uMDUwNS4wMTY5LS4wODQyLjAzMzctLjExNzQuMDE2OS0uMjE4NS4wMzM3LS4zMzU4LjA1LS4xMDExLjAxNjgtLjE1MTYuMTAwNC0uMTM0OC4yMDEgMCAuMDE2Mi4wMTY5LjA0OTkuMDE2OS4wNjYxLS43MDU5LjkzNjMtMS40OTU0IDEuOTIyNi0yLjM1MjMgMi45NzU3LS44NC45Njk0LTEuNzMwNiAxLjk4OTMtMi42MjEyIDMuMDQyNC0yLjgzOTYgMy4zMDk2LTYuMDQ4NyA3LjA3MDUtOS41OTM2IDEwLjM4YS4xNjEzLjE2MTMgMCAwIDAgMCAuMjM0MWMuMDE2OS4wMTYzLjAzMzcuMDMzMS4wNTA2LjAzMzEtLjA1MDYuMDUwNi0uMTAxMS4wODQzLS4xNTE3LjEzMzYtLjAzMzcuMDMzNy0uMDUwNS4wNjY4LS4wNTA1LjEwMDVhLjM2NC4zNjQgMCAwIDAtLjA2NjguMDgzN2MtLjA2NzQuMDY2Ny0uMDY3NC4xODM1LjAxNjkuMjM0LjA2NjcuMDY2Mi4xODQ3LjA2NjIuMjM0Ni0uMDE2OC4wMTc1LS4wMTY5LjAxNzUtLjAzMzcuMDMzNy0uMDMzN2EuMjY0OC4yNjQ4IDAgMCAxIC4zNzAxIDBjLjIwMTYuMjE3OC40MDMyLjQzNS41ODguNjE4NmwtLjQyMDEtLjM1MDhjLS4wNjc0LS4wNjY4LS4xODQ3LS4wNS0uMjM0Ny4wMTY4LS4wNjguMDY2Mi0uMDUxMS4xODM1LjAxNjMuMjM0bDQuNDY5MSAzLjcyNzNjLjAzMzcuMDMzNy4wNjc0LjAzMzcuMTE4LjAzMzcuMDUwNSAwIC4wODQyLS4wMTY5LjExNzMtLjA1MDZsLjEwMS0uMDk5OWMuMDE3LjAxNjMuMDUuMDE2My4wNjY5LjAxNjMuMDUwNSAwIC4wODQyLS4wMTYzLjExOC0uMDUgNi4wNDg2LTYuMDUwNSAxMC45MjE2LTEwLjYxNDEgMTYuNDk5Ny0xNC42OTI3LjA1LS4wMzMxLjA2NjgtLjEuMDY2OC0uMTUwNS4wNjc0IDAgLjExOC0uMDUuMTUxLS4xMTY3IDEuMDI1NC0zLjEyNTUgMS4yMjctNS45MDA3IDEuMjkzOC03LjI3MDkgMC0uMDU3OS4wMTY5LS4wMzcxLjAxNjktLjA2NjguMDE2OC0uMDMzNy4wMTY4LS4wNTA1LjAxNjgtLjA1MDVhLjk3ODQuOTc4NCAwIDAgMC0uMDY2OC0uNjE4NnptLTEwLjgyIDQuOTE0NGMuMjY4NC0uMzAwOC41Mzc0LS42MTg2LjgwNjQtLjkwMjYtMS43MzA2IDIuMjczNC00LjYwMzMgNS43NjY1LTguNjcgOS45Mjg4QzcuNzYyNiAxMS42OTkgMTAuNTUxNyA4LjU0IDEyLjg1NCA1LjczMTZaTTUuMTQxNCAyMy40NjYyYy0uMDE2Mi0uMDE2OC0uMDE2Mi0uMDE2OCAwLS4wMTY4em0yLjUwMzMtMi4xNTZjLjEzNDgtLjE1MDUuMjY5NS0uMjg0LjQyMDYtLjQzNDUgMCAwIDAgLjAxNjMuMDE2OC4wMTYzLS4yMjM2LjE5NzgtLjQzMzQuNDE4Mi0uNDM3NC40MTgyem0uNjg5Ni0uNjY4NmMuMDk5NC0uMDk5My4xNC0uMTcyNC4yODUyLS4zMTc3Ljk5MTctMS4wMTkzIDIuMDE2NC0yLjAzOTMgMy4wNTgtMy4wNzU1bC4wMTY5LS4wMTY4Yy4yNTIxLS4yMDA0LjU1NDItLjQxNzcuODIzMi0uNjE4NmEyMjguMDYyNyAyMjguMDYyNyAwIDAgMC00LjE4MzMgNC4wMjg2em02LjUxODctMTYuNzMyYy0uNTU0My43MTktMS4xNzU5IDEuNjcxNi0xLjY5NyAyLjQyMzgtMS42NDYzIDIuMzczMy02LjkzOTMgOC4xNzM1LTcuMDU2NiA4LjI3NEExMTg5LjY0NzMgMTE4OS42NDczIDAgMCAxIDEuMjYgMTkuMjA0bC0uMTAwNS4xMDA1Yy0uMDg0My0uMTAwNS0uMDg0My0uMjUxLjAxNjgtLjMzNDYgNy40NzYtNy4wMDM3IDEyLjAxMzItMTIuODM3IDEzLjg0NS0xNS4zOTQ0LS4wNTA2LjExNjctLjA4NDMuMjE2Ni0uMTY4NS4zMzR6bTIuOTA2NCAzLjQyNjljLS42NzE2LS4zODUxLS45OTA1LS45ODY5LS44MDY0LTEuNTcxMmwuMDUwNi0uMjAxYS43NzUzLjc3NTMgMCAwIDEgLjA4NDItLjE2NjZjLjE4NDgtLjMwMS40NTM4LS41NTE4Ljc1NjQtLjcwMjMuMDE2MyAwIC4wMzMxIDAgLjA1LS4wMTY4LS4wMTY5LS4wMzM3LS4wMTY5LS4wODM3LS4wMTY5LS4xMzM2LjAxNjktLjEwMDUuMDg0My0uMTY3My4yMDE2LS4xNjczLjIwMTYgMCAuODIzOC4xODQxIDEuMDU5LjM4NDUuMDY2OS4wNS4xMzQzLjExNjguMjAxNy4xODM2LjA4NDIuMTAwNC4yMTg0LjI2NzcuMjg1Mi40MDEzLjAzMzcuMDE2OS4wNjc0LjE4NDEuMTE4LjI2NzguMDMzNi4xMzM2LjA2NjcuMjg0LjA1MDUuNDE3Ni0uMDE2OS4wMTY5IDAgLjExNjctLjAxNjkuMTE2N2ExLjYwNTUgMS42MDU1IDAgMCAxLS4yMTg0LjYxODZjLS4wMzA3LjAzMDcuMDA2NC4wMTE5LS4wNTA1LjA2NjgtLjA4NDMuMTM0Mi0uMjAxNi4yNTEtLjMxOS4zMzQ2LS4zODY5LjI2NzItLjgyMzguMzUwOC0xLjI2MDYuMjM0LS4xMTA1LS4wNDczLS4xNjcyLS4wNjY3LS4xNjg1LS4wNjY3em00LjM2OTIgMS40MDM5YzAgLjAxNjgtLjAxNjguMDQ5OSAwIC4wNjY3LS4wMzM3IDAtLjA1MDUuMDE2OS0uMDg0Mi4wMzM3LTEuMzI3NC45Njg5LTIuNjIxMiAxLjk4ODgtMy45MTUgMy4wMjU2IDEuMTA5LS45ODY4IDIuMjE4LTEuOTg5NCAzLjM3NzYtMi45NzU2LjMzNTgtLjMwMDkuNTcxMS0uNjg1NC42Mzc5LTEuMTE5OWwuMTY4NS0xLjAwM3YtLjAzMzJjLjA4NDItLjIwMS40MDMyLS4xMTczLjM1MjYuMS0uMDA0Mi0uMDAxMi0uMTczMS43OTUtLjUzNzQgMS45MDU3eiIgZmlsbD0iIzgxNmJkZiI+PC9wYXRoPjwvc3ZnPg=="],"Perplexity":["#1288880d","data:image/svg+xml;base64,PHN2ZyB2aWV3Qm94PSIwIDAgMjQgMjQiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyIgd2lkdGg9IjI4IiBoZWlnaHQ9IjI4Ij48cGF0aCBkPSJNMjIuMzk3NyA3LjA4OTZoLTIuMzEwNlYuMDY3NmwtNy41MDk0IDYuMzU0MlYuMTU3N2gtMS4xNTU0djYuMTk2Nkw0LjQ5MDQgMHY3LjA4OTZIMS42MDIzdjEwLjM5NzZoMi44ODgyVjI0bDYuOTMyLTYuMzU5MXY2LjIwMDVoMS4xNTU0di02LjA0NjlsNi45MzE4IDYuMTgwN3YtNi40ODc5aDIuODg4MlY3LjA4OTZ6bS0zLjQ2NTctNC41MzF2NC41MzFoLTUuMzU1bDUuMzU1LTQuNTMxem0tMTMuMjg2Mi4wNjc2IDQuODY5MSA0LjQ2MzRINS42NDU4VjIuNjI2MnpNMi43NTc2IDE2LjMzMlY4LjI0NWg3Ljg0NzZsLTYuMTE0OSA2LjExNDd2MS45NzIzSDIuNzU3NnptMi44ODgyIDUuMDQwNHYtMy44ODUyaC4wMDAxdi0yLjY0ODhsNS43NzYzLTUuNzc2NHY3LjAxMTFsLTUuNzc2NCA1LjI5OTN6bTEyLjcwODYuMDI0OC01Ljc3NjYtNS4xNTA5VjkuMDYxOGw1Ljc3NjYgNS43NzY2djYuNTU4OHptMi44ODgyLTUuMDY1MmgtMS43MzN2LTEuOTcyM0wxMy4zOTQ4IDguMjQ1aDcuODQ3OHY4LjA4N3oiIGZpbGw9IiMxMjg4ODgiPjwvcGF0aD48L3N2Zz4="]};
const marketIcons = {"plug":[["path",{"d":"M12 22v-5","key":"1ega77"}],["path",{"d":"M9 8V2","key":"14iosj"}],["path",{"d":"M15 8V2","key":"18g5xt"}],["path",{"d":"M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z","key":"osxo6l"}]],"grid":[["rect",{"width":"7","height":"7","x":"3","y":"3","rx":"1","key":"1g98yp"}],["rect",{"width":"7","height":"7","x":"14","y":"3","rx":"1","key":"6d4xhi"}],["rect",{"width":"7","height":"7","x":"14","y":"14","rx":"1","key":"nxv5o0"}],["rect",{"width":"7","height":"7","x":"3","y":"14","rx":"1","key":"1bb6yr"}]],"list":[["path",{"d":"M3 12h.01","key":"nlz23k"}],["path",{"d":"M3 18h.01","key":"1tta3j"}],["path",{"d":"M3 6h.01","key":"1rqtza"}],["path",{"d":"M8 12h13","key":"1za7za"}],["path",{"d":"M8 18h13","key":"1lx6n3"}],["path",{"d":"M8 6h13","key":"ik3vkj"}]],"left":[["path",{"d":"m15 18-6-6 6-6","key":"1wnfg3"}]],"right":[["path",{"d":"m9 18 6-6-6-6","key":"mthhwq"}]],"search":[["circle",{"cx":"11","cy":"11","r":"8","key":"4ej97u"}],["path",{"d":"m21 21-4.3-4.3","key":"1qie3q"}]],"refresh":[["path",{"d":"M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8","key":"v9h5vc"}],["path",{"d":"M21 3v5h-5","key":"1q7to0"}],["path",{"d":"M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16","key":"3uifl3"}],["path",{"d":"M8 16H3v5","key":"1cv678"}]],"layers":[["path",{"d":"M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z","key":"zw3jo"}],["path",{"d":"M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12","key":"1wduqc"}],["path",{"d":"M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17","key":"kqbvx6"}]],"heart":[["path",{"d":"M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z","key":"c3ymky"}]],"more":[["circle",{"cx":"12","cy":"12","r":"1","key":"41hilf"}],["circle",{"cx":"19","cy":"12","r":"1","key":"1wjl8i"}],["circle",{"cx":"5","cy":"12","r":"1","key":"1pcz8c"}]],"diagnostics":[["path",{"d":"M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2","key":"169zse"}]],"database":[["ellipse",{"cx":"12","cy":"5","rx":"9","ry":"3","key":"msslwz"}],["path",{"d":"M3 5V19A9 3 0 0 0 21 19V5","key":"1wlel7"}],["path",{"d":"M3 12A9 3 0 0 0 21 12","key":"mv7ke4"}]],"sparkle":[["path",{"d":"M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z","key":"4pj2yx"}],["path",{"d":"M20 3v4","key":"1olli1"}],["path",{"d":"M22 5h-4","key":"1gvqau"}],["path",{"d":"M4 17v2","key":"vumght"}],["path",{"d":"M5 18H3","key":"zchphs"}]],"hot":[["path",{"d":"M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z","key":"96xj49"}]],"arrow":[["path",{"d":"M5 12h14","key":"1ays0h"}],["path",{"d":"m12 5 7 7-7 7","key":"xquz4c"}]],"add":[["path",{"d":"M5 12h14","key":"1ays0h"}],["path",{"d":"M12 5v14","key":"s699le"}]],"check":[["path",{"d":"M20 6 9 17l-5-5","key":"1gmf2c"}]],"update":[["circle",{"cx":"12","cy":"12","r":"10","key":"1mglay"}],["path",{"d":"m16 12-4-4-4 4","key":"177agl"}],["path",{"d":"M12 16V8","key":"1sbj14"}]],"star":[["path",{"d":"M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z","key":"r04s7s"}]],"sort":[["path",{"d":"m21 16-4 4-4-4","key":"f6ql7i"}],["path",{"d":"M17 20V4","key":"1ejh1v"}],["path",{"d":"m3 8 4-4 4 4","key":"11wl7u"}],["path",{"d":"M7 4v16","key":"1glfcx"}]],"settings":[["path",{"d":"M20 7h-9","key":"3s1dr2"}],["path",{"d":"M14 17H5","key":"gfn3mx"}],["circle",{"cx":"17","cy":"17","r":"3","key":"18b49y"}],["circle",{"cx":"7","cy":"7","r":"3","key":"dfmy0x"}]],"warning":[["circle",{"cx":"12","cy":"12","r":"10","key":"1mglay"}],["line",{"x1":"12","x2":"12","y1":"8","y2":"12","key":"1pkeuh"}],["line",{"x1":"12","x2":"12.01","y1":"16","y2":"16","key":"4dfq90"}]],"verified":[["path",{"d":"M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z","key":"3c2336"}],["path",{"d":"m9 12 2 2 4-4","key":"dzmm74"}]],"tasks":[["path",{"d":"m3 17 2 2 4-4","key":"1jhpwq"}],["path",{"d":"m3 7 2 2 4-4","key":"1obspn"}],["path",{"d":"M13 6h8","key":"15sg57"}],["path",{"d":"M13 12h8","key":"h98zly"}],["path",{"d":"M13 18h8","key":"oe0vm4"}]],"moon":[["path",{"d":"M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z","key":"a7tn18"}]],"sun":[["circle",{"cx":"12","cy":"12","r":"4","key":"4exip2"}],["path",{"d":"M12 2v2","key":"tus03m"}],["path",{"d":"M12 20v2","key":"1lh1kg"}],["path",{"d":"m4.93 4.93 1.41 1.41","key":"149t6j"}],["path",{"d":"m17.66 17.66 1.41 1.41","key":"ptbguv"}],["path",{"d":"M2 12h2","key":"1t8f8n"}],["path",{"d":"M20 12h2","key":"1q8mjw"}],["path",{"d":"m6.34 17.66-1.41 1.41","key":"1m8zz5"}],["path",{"d":"m19.07 4.93-1.41 1.41","key":"1shlcs"}]]};
const coverArt = ["data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyODAgMTc2Ij48ZGVmcz4KPGZpbHRlciBpZD0ic2hhZG93IiB4PSItODAlIiB5PSItODAlIiB3aWR0aD0iMjgwJSIgaGVpZ2h0PSIyODAlIj48ZmVEcm9wU2hhZG93IGR4PSIwIiBkeT0iOCIgc3RkRGV2aWF0aW9uPSI4IiBmbG9vZC1jb2xvcj0iIzI0MzA3NCIgZmxvb2Qtb3BhY2l0eT0iLjIiLz48L2ZpbHRlcj4KPGxpbmVhckdyYWRpZW50IGlkPSJ3IiB4Mj0iNTAlIiB5Mj0iMTAwJSI+PHN0b3Agc3RvcC1jb2xvcj0iI2ZmZiIvPjxzdG9wIG9mZnNldD0iMSIgc3RvcC1jb2xvcj0iI2YxZjVmZiIvPjwvbGluZWFyR3JhZGllbnQ+CjxsaW5lYXJHcmFkaWVudCBpZD0idSIgeDI9IjgwJSIgeTI9IjEwMCUiPjxzdG9wIHN0b3AtY29sb3I9IndoaXRlIiBzdG9wLW9wYWNpdHk9Ii45NSIvPjxzdG9wIG9mZnNldD0iMSIgc3RvcC1jb2xvcj0id2hpdGUiIHN0b3Atb3BhY2l0eT0iLjM4Ii8+PC9saW5lYXJHcmFkaWVudD4KPGxpbmVhckdyYWRpZW50IGlkPSJiIiB4Mj0iMTAwJSIgeTI9IjgwJSI+PHN0b3Agc3RvcC1jb2xvcj0iIzg3YWZmZiIvPjxzdG9wIG9mZnNldD0iMSIgc3RvcC1jb2xvcj0iIzM4NWJmZSIvPjwvbGluZWFyR3JhZGllbnQ+CjxsaW5lYXJHcmFkaWVudCBpZD0idiIgeDI9IjgwJSIgeTI9IjEwMCUiPjxzdG9wIHN0b3AtY29sb3I9IiM5YWE2ZmYiLz48c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiM3Mjc4ZjgiLz48L2xpbmVhckdyYWRpZW50Pgo8cGF0dGVybiBpZD0iZ3JpZCIgd2lkdGg9IjUyIiBoZWlnaHQ9IjI4IiBwYXR0ZXJuVW5pdHM9InVzZXJTcGFjZU9uVXNlIj48cGF0aCBkPSJNMCAwIDUyIDI4TTAgMjggNTIgMCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjNjY4OWVhIiBzdHJva2Utd2lkdGg9Ii42NSIgb3BhY2l0eT0iLjM0Ii8+PC9wYXR0ZXJuPgo8cGF0dGVybiBpZD0iZG90cyIgd2lkdGg9IjEzIiBoZWlnaHQ9IjEzIiBwYXR0ZXJuVW5pdHM9InVzZXJTcGFjZU9uVXNlIj48Y2lyY2xlIGN4PSIyIiBjeT0iMiIgcj0iLjk1IiBmaWxsPSIjYzM4MjY2IiBvcGFjaXR5PSIuMzgiLz48L3BhdHRlcm4+PC9kZWZzPjxyZWN0IHdpZHRoPSIyODAiIGhlaWdodD0iMTc2IiBmaWxsPSJ1cmwoI2dyaWQpIi8+CjxwYXRoIGQ9Ik0tMTAgMTE2IDE0OCAzMCAyNTAgODUgMTA3IDE2M00yNyA0NSAyMDYgMTQzIDI5MCA5OCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSJ3aGl0ZSIgc3Ryb2tlLXdpZHRoPSIxLjQiLz4KPGcgZmlsbD0iIzc2OTRmZiIgc3Ryb2tlPSJ3aGl0ZSIgc3Ryb2tlLXdpZHRoPSIyIj48Y2lyY2xlIGN4PSI0NCIgY3k9Ijg3IiByPSI0Ii8+PGNpcmNsZSBjeD0iODYiIGN5PSI1MyIgcj0iNCIvPjxjaXJjbGUgY3g9IjI1MSIgY3k9Ijg1IiByPSI0Ii8+PGNpcmNsZSBjeD0iMjA3IiBjeT0iMTQzIiByPSI0Ii8+PGNpcmNsZSBjeD0iOTAiIGN5PSIxNDMiIHI9IjQiLz48L2c+CjxnIGZpbHRlcj0idXJsKCNzaGFkb3cpIj48ZyB0cmFuc2Zvcm09InRyYW5zbGF0ZSgxNDUgMTE2KSBtYXRyaXgoLjgzIC40MyAtLjgzIC40MyAwIDApIj48cmVjdCB4PSItNTUiIHk9Ii01NSIgd2lkdGg9IjExMCIgaGVpZ2h0PSIxMTAiIHJ4PSIyMyIgZmlsbD0iIzhhYWFmNiIgdHJhbnNmb3JtPSJ0cmFuc2xhdGUoNCA0KSIvPjxyZWN0IHg9Ii01NSIgeT0iLTU1IiB3aWR0aD0iMTEwIiBoZWlnaHQ9IjExMCIgcng9IjIzIiBmaWxsPSIjYThjMmZmIiBzdHJva2U9IndoaXRlIiBzdHJva2Utb3BhY2l0eT0iLjkiIHN0cm9rZS13aWR0aD0iMS41Ii8+PC9nPjxnIHRyYW5zZm9ybT0idHJhbnNsYXRlKDE0NSA5OCkgbWF0cml4KC44MyAuNDMgLS44MyAuNDMgMCAwKSI+PHJlY3QgeD0iLTU1IiB5PSItNTUiIHdpZHRoPSIxMTAiIGhlaWdodD0iMTEwIiByeD0iMjMiIGZpbGw9IiMzZDU5ZWMiIHRyYW5zZm9ybT0idHJhbnNsYXRlKDggOCkiLz48cmVjdCB4PSItNTUiIHk9Ii01NSIgd2lkdGg9IjExMCIgaGVpZ2h0PSIxMTAiIHJ4PSIyMyIgZmlsbD0idXJsKCNiKSIgc3Ryb2tlPSJ3aGl0ZSIgc3Ryb2tlLW9wYWNpdHk9Ii45IiBzdHJva2Utd2lkdGg9IjEuNSIvPjwvZz48ZyB0cmFuc2Zvcm09InRyYW5zbGF0ZSgxNDUgNzIpIG1hdHJpeCguODMgLjQzIC0uODMgLjQzIDAgMCkiPjxyZWN0IHg9Ii01NSIgeT0iLTU1IiB3aWR0aD0iMTEwIiBoZWlnaHQ9IjExMCIgcng9IjIzIiBmaWxsPSIjYzdkN2ZkIiB0cmFuc2Zvcm09InRyYW5zbGF0ZSg4IDgpIi8+PHJlY3QgeD0iLTU1IiB5PSItNTUiIHdpZHRoPSIxMTAiIGhlaWdodD0iMTEwIiByeD0iMjMiIGZpbGw9InVybCgjdykiIHN0cm9rZT0id2hpdGUiIHN0cm9rZS1vcGFjaXR5PSIuOSIgc3Ryb2tlLXdpZHRoPSIxLjUiLz48L2c+CjxnIHRyYW5zZm9ybT0idHJhbnNsYXRlKDE0NSA3MSkgbWF0cml4KC45NiAuNDMgLS44NiAuNTQgMCAwKSI+PHBhdGggZD0iTTEyIC4yOTdjLTYuNjMgMC0xMiA1LjM3My0xMiAxMiAwIDUuMzAzIDMuNDM4IDkuOCA4LjIwNSAxMS4zODUuNi4xMTMuODItLjI1OC44Mi0uNTc3IDAtLjI4NS0uMDEtMS4wNC0uMDE1LTIuMDQtMy4zMzguNzI0LTQuMDQyLTEuNjEtNC4wNDItMS42MUM0LjQyMiAxOC4wNyAzLjYzMyAxNy43IDMuNjMzIDE3LjdjLTEuMDg3LS43NDQuMDg0LS43MjkuMDg0LS43MjkgMS4yMDUuMDg0IDEuODM4IDEuMjM2IDEuODM4IDEuMjM2IDEuMDcgMS44MzUgMi44MDkgMS4zMDUgMy40OTUuOTk4LjEwOC0uNzc2LjQxNy0xLjMwNS43Ni0xLjYwNS0yLjY2NS0uMy01LjQ2Ni0xLjMzMi01LjQ2Ni01LjkzIDAtMS4zMS40NjUtMi4zOCAxLjIzNS0zLjIyLS4xMzUtLjMwMy0uNTQtMS41MjMuMTA1LTMuMTc2IDAgMCAxLjAwNS0uMzIyIDMuMyAxLjIzLjk2LS4yNjcgMS45OC0uMzk5IDMtLjQwNSAxLjAyLjAwNiAyLjA0LjEzOCAzIC40MDUgMi4yOC0xLjU1MiAzLjI4NS0xLjIzIDMuMjg1LTEuMjMuNjQ1IDEuNjUzLjI0IDIuODczLjEyIDMuMTc2Ljc2NS44NCAxLjIzIDEuOTEgMS4yMyAzLjIyIDAgNC42MS0yLjgwNSA1LjYyNS01LjQ3NSA1LjkyLjQyLjM2LjgxIDEuMDk2LjgxIDIuMjIgMCAxLjYwNi0uMDE1IDIuODk2LS4wMTUgMy4yODYgMCAuMzE1LjIxLjY5LjgyNS41N0MyMC41NjUgMjIuMDkyIDI0IDE3LjU5MiAyNCAxMi4yOTdjMC02LjYyNy01LjM3My0xMi0xMi0xMiIgZmlsbD0iIzFjMjU0MiIgdHJhbnNmb3JtPSJ0cmFuc2xhdGUoLTM1IC0zNSkgc2NhbGUoMi45MTcpIi8+PC9nPjwvZz4KPGcgdHJhbnNmb3JtPSJ0cmFuc2xhdGUoNTcgNjMpIHJvdGF0ZSgtMTIpIiBmaWx0ZXI9InVybCgjc2hhZG93KSI+PHJlY3QgeD0iLTE4IiB5PSItMTgiIHdpZHRoPSIzNiIgaGVpZ2h0PSIzNiIgcng9IjEwIiBmaWxsPSJ1cmwoI3cpIiBzdHJva2U9IiNmZmYiLz48cGF0aCBkPSJNLTUgLTdWNU0tNSAwUTYgMCA2LTYiIGZpbGw9Im5vbmUiIHN0cm9rZT0iIzQ4NjhlYyIgc3Ryb2tlLXdpZHRoPSIyIi8+PGcgZmlsbD0id2hpdGUiIHN0cm9rZT0iIzQ4NjhlYyIgc3Ryb2tlLXdpZHRoPSIyIj48Y2lyY2xlIGN4PSItNSIgY3k9IjciIHI9IjIuNiIvPjxjaXJjbGUgY3g9Ii01IiBjeT0iLTgiIHI9IjIuNiIvPjxjaXJjbGUgY3g9IjYiIGN5PSItNyIgcj0iMi42Ii8+PC9nPjwvZz4KPGcgdHJhbnNmb3JtPSJ0cmFuc2xhdGUoMjE5IDQzKSByb3RhdGUoMTQpIiBmaWx0ZXI9InVybCgjc2hhZG93KSI+PHJlY3QgeD0iLTE2IiB5PSItMTYiIHdpZHRoPSIzMiIgaGVpZ2h0PSIzMiIgcng9IjkiIGZpbGw9InVybCgjYikiIHN0cm9rZT0iI2ZmZiIvPjxwYXRoIGQ9Ik0tNSAtNSAtMTAgMCAtNSA1IE01IC01IDEwIDAgNSA1IE0yIC04IC0yIDgiIGZpbGw9Im5vbmUiIHN0cm9rZT0iI2ZmZiIgc3Ryb2tlLXdpZHRoPSIyIiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiLz48L2c+PC9zdmc+","data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyODAgMTc2Ij48ZGVmcz4KPGZpbHRlciBpZD0ic2hhZG93IiB4PSItODAlIiB5PSItODAlIiB3aWR0aD0iMjgwJSIgaGVpZ2h0PSIyODAlIj48ZmVEcm9wU2hhZG93IGR4PSIwIiBkeT0iOCIgc3RkRGV2aWF0aW9uPSI4IiBmbG9vZC1jb2xvcj0iIzI0MzA3NCIgZmxvb2Qtb3BhY2l0eT0iLjIiLz48L2ZpbHRlcj4KPGxpbmVhckdyYWRpZW50IGlkPSJ3IiB4Mj0iNTAlIiB5Mj0iMTAwJSI+PHN0b3Agc3RvcC1jb2xvcj0iI2ZmZiIvPjxzdG9wIG9mZnNldD0iMSIgc3RvcC1jb2xvcj0iI2YxZjVmZiIvPjwvbGluZWFyR3JhZGllbnQ+CjxsaW5lYXJHcmFkaWVudCBpZD0idSIgeDI9IjgwJSIgeTI9IjEwMCUiPjxzdG9wIHN0b3AtY29sb3I9IndoaXRlIiBzdG9wLW9wYWNpdHk9Ii45NSIvPjxzdG9wIG9mZnNldD0iMSIgc3RvcC1jb2xvcj0id2hpdGUiIHN0b3Atb3BhY2l0eT0iLjM4Ii8+PC9saW5lYXJHcmFkaWVudD4KPGxpbmVhckdyYWRpZW50IGlkPSJiIiB4Mj0iMTAwJSIgeTI9IjgwJSI+PHN0b3Agc3RvcC1jb2xvcj0iIzg3YWZmZiIvPjxzdG9wIG9mZnNldD0iMSIgc3RvcC1jb2xvcj0iIzM4NWJmZSIvPjwvbGluZWFyR3JhZGllbnQ+CjxsaW5lYXJHcmFkaWVudCBpZD0idiIgeDI9IjgwJSIgeTI9IjEwMCUiPjxzdG9wIHN0b3AtY29sb3I9IiM5YWE2ZmYiLz48c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiM3Mjc4ZjgiLz48L2xpbmVhckdyYWRpZW50Pgo8cGF0dGVybiBpZD0iZ3JpZCIgd2lkdGg9IjUyIiBoZWlnaHQ9IjI4IiBwYXR0ZXJuVW5pdHM9InVzZXJTcGFjZU9uVXNlIj48cGF0aCBkPSJNMCAwIDUyIDI4TTAgMjggNTIgMCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjNjY4OWVhIiBzdHJva2Utd2lkdGg9Ii42NSIgb3BhY2l0eT0iLjM0Ii8+PC9wYXR0ZXJuPgo8cGF0dGVybiBpZD0iZG90cyIgd2lkdGg9IjEzIiBoZWlnaHQ9IjEzIiBwYXR0ZXJuVW5pdHM9InVzZXJTcGFjZU9uVXNlIj48Y2lyY2xlIGN4PSIyIiBjeT0iMiIgcj0iLjk1IiBmaWxsPSIjYzM4MjY2IiBvcGFjaXR5PSIuMzgiLz48L3BhdHRlcm4+PC9kZWZzPjxyZWN0IHdpZHRoPSIyODAiIGhlaWdodD0iMTc2IiBmaWxsPSJ1cmwoI2RvdHMpIi8+CjxwYXRoIGQ9Ik0tNCAxMTZDOTAgMTYwIDU4IDcgMTM4IDUwUzIzOCAxNzQgMjkzIDQzIiBzdHJva2U9IiNmYjg3NjEiIHN0cm9rZS13aWR0aD0iMS43IiBmaWxsPSJub25lIi8+CjxwYXRoIGQ9Im04IDM3IDY4IDM0LTE3IDM0LTY4LTM0eiIgZmlsbD0iI2ZmZDg4ZSIgb3BhY2l0eT0iLjUiLz48Y2lyY2xlIGN4PSIyMzYiIGN5PSIzNiIgcj0iMTciIGZpbGw9IiNmZjlmNzgiIG9wYWNpdHk9Ii40MyIvPgo8ZyB0cmFuc2Zvcm09InRyYW5zbGF0ZSgxNDggODUpIHJvdGF0ZSgxMSkiIGZpbHRlcj0idXJsKCNzaGFkb3cpIj4KPHJlY3QgeD0iLTUyIiB5PSItNTIiIHdpZHRoPSIxMDgiIGhlaWdodD0iMTA4IiByeD0iMjQiIGZpbGw9IiNlY2I4YTQiLz4KPHJlY3QgeD0iLTU0IiB5PSItNTYiIHdpZHRoPSIxMDgiIGhlaWdodD0iMTA4IiByeD0iMjQiIGZpbGw9InVybCgjdykiIHN0cm9rZT0iI2ZmZiIgc3Ryb2tlLXdpZHRoPSIyIi8+CjxnIHRyYW5zZm9ybT0idHJhbnNsYXRlKC0yNiAtNDEpIHNjYWxlKC44MikiPjxwYXRoIGZpbGw9IiNGMjRFMUUiIGQ9Ik0wIDBoMTZ2MzJIMGExNiAxNiAwIDAgMSAwLTMyIiB0cmFuc2Zvcm09InRyYW5zbGF0ZSgxNikiLz48cGF0aCBmaWxsPSIjRkY3MjYyIiBkPSJNMzIgMGgxNmExNiAxNiAwIDAgMSAwIDMySDMyeiIvPjxwYXRoIGZpbGw9IiNBMjU5RkYiIGQ9Ik0xNiAzMmgxNnYzMkgxNmExNiAxNiAwIDAgMSAwLTMyIi8+PGNpcmNsZSBjeD0iNDgiIGN5PSI0OCIgcj0iMTYiIGZpbGw9IiMxQUJDRkUiLz48cGF0aCBmaWxsPSIjMEFDRjgzIiBkPSJNMTYgNjRoMTZ2MTZhMTYgMTYgMCAxIDEtMTYtMTYiLz48L2c+PC9nPgo8ZyB0cmFuc2Zvcm09InRyYW5zbGF0ZSgxNDggODUpIHJvdGF0ZSgxMSkiIGZpbGw9IndoaXRlIiBzdHJva2U9IiNmZTdiNTIiIHN0cm9rZS13aWR0aD0iMS42Ij48cmVjdCB4PSItNjIiIHk9Ii02NCIgd2lkdGg9IjEyNCIgaGVpZ2h0PSIxMjQiIGZpbGw9Im5vbmUiLz48cmVjdCB4PSItNjUuNSIgeT0iLTY3LjUiIHdpZHRoPSI3IiBoZWlnaHQ9IjciLz48cmVjdCB4PSI1OC41IiB5PSItNjcuNSIgd2lkdGg9IjciIGhlaWdodD0iNyIvPjxyZWN0IHg9Ii02NS41IiB5PSI1Ni41IiB3aWR0aD0iNyIgaGVpZ2h0PSI3Ii8+PHJlY3QgeD0iNTguNSIgeT0iNTYuNSIgd2lkdGg9IjciIGhlaWdodD0iNyIvPjwvZz4KPHBhdGggZD0iTTE5OCAxMDMgMjM4IDExOSAyMTkgMTI0IDIxMiAxNDRaIiBmaWxsPSIjZmE3NDQ0IiBzdHJva2U9IndoaXRlIiBzdHJva2Utd2lkdGg9IjMuNSIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCIgZmlsdGVyPSJ1cmwoI3NoYWRvdykiLz4KPHBhdGggZD0ibTUyIDQxIDIyIDgtOSA0LTQgMTBaIiBmaWxsPSIjOWM3M2ZhIiBzdHJva2U9IndoaXRlIiBzdHJva2Utd2lkdGg9IjIiIHN0cm9rZS1saW5lam9pbj0icm91bmQiLz48L3N2Zz4="];
const interFont = "data:font/woff2;base64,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";
        function UiIcon({ name, size = 18 }) {
            if (marketIcons[name]) return createElement("svg", {width:size,height:size,viewBox:"0 0 24 24",
                stroke:name==="verified"?"white":"currentColor", strokeWidth:1.85, strokeLinecap:"round",strokeLinejoin:"round",
                fill:name==="verified"?"#4974fa":["hot","sparkle","star"].includes(name)?"currentColor":"none", "aria-hidden":true,
                style:{display:"block",flexShrink:0}}, marketIcons[name].map(([type,props])=>createElement(type,props)));
            const paths = {

                trash: "M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7",
                upload: "M12 16V3m-5 5 5-5 5 5 M4 15v5h16v-5",
                info: "M12 11v5 M12 8h.01 M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0",

                pen: "m4 16 12-12 4 4L8 20H4v-4 M14 6l4 4",
                media: "M3 5h18v14H3z M10 9l5 3-5 3Z",
                document: "M5 3h10l4 4v14H5z M8 10h8 M8 14h8 M8 17h5",
                accessibility: "M12 4h.01 M5 8l7 2 7-2 M12 10v5m0 0-4 6m4-6 4 6",
                code: "m8 6-6 6 6 6 M16 6l6 6-6 6 M14 3l-4 18",
            };
            return createElement("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true, style: { display: "block", flexShrink: 0 } }, createElement("path", { d: paths[name] }));
        }

        // Known product glyphs supplement catalogue-provided icons. Unknown
        // resources use the neutral connector glyph rather than random colors.
        // Bounded 64px raster snapshots of publisher artwork. Runtime never visits those origins.
        const MCP_PUBLISHER_ARTWORK = Object.freeze({
            // https://0sand1s.co.uk/apple-icon.png?apple-icon.1ux5zn8vdq_zk.png
            cis: "data:image/png;base64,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",
            // https://0si.ai/static/favicon-96.png
            disclosures: "data:image/png;base64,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",
            // https://3dtexel.com/wp-content/uploads/2026/10/3dtexel-favicon-v2-192x192.png
            texel: "data:image/png;base64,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",
            // https://www.4everland.org/icons/64x64-icon.png
            hosting: "data:image/png;base64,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",
            // https://1325.ai/favicon.png
            business: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAACW+SURBVHhehZsHdKPndaYZryw7msreC9hAAuydBAtIECwAewEb2HsDe+ewTu+aGU0vGk2fkSXFkm3ZjixFa2fjImvt47ikrHyU5s3aiRPvWSebnH32fN8PkCAlJ3POPRiAwI//fe9733u/7//hss8/lf0B6ewPyORAYBYHQ3JwVeXhGqrHPbwA94hCPNSleEWX4x1TjU+8Bb8UKwHpHQTpegjNGyTcMEKkcZyokmm0ZfPEVi4RW7lMfPUK8TWrxNeukli/TpJlg6T6deX/9RvyMb5uncS6Nfk8ybJJonzcIKFuXYlaEavEVx0itmIJrXmWqOIpIgrHCM0fJiSnj+DMTgLSWvFNasQnvk6ep1d0BZ5RpfL8D6r0vOCfxQu+aRwMypRxICCdfQFpuOwPyFCAB2dL8AdD9biF5eMeYcBDXYxndBle2iq842rxTWrCP61NAlcJ4IVjqIuniS6bJ0YArl0nqfEIyS3HSbGeIK3tNOkdZ8noPEdW93kZOvn4IrqeF8nqeZHMLvvrPeK1C/I15fVzZHSeJ6PzLOkdZ0htPUVyywmSGg4TX7uGtvIQ0aZ5IosmCM0fITinj4CMDvxSrfgmNuETX493TBXukgSDJOFAcC4HVTm4CpyChMAMXAT4A0E5HAjRc0ClgHeLNOIRVYKHyLq22gl8O0HZPajyh4k0ThFlnkdTuUxc7QYJDYclaHHCut4L5PS/RO7gZfKGr6EfvkH+yHUKbNcxjN2wx00MNiUKbDfsj+L5Dfm8YPSG/Jx+6Dp5g9fI6b+CrueSPH5K60kSG48QX7OGtmIJdcksYYYxQvIGCNJ1E5Dejl+yQoJInme0GY/IItzCCqSqXUPzlWQHZ+NyIDiH/U7ghWTcJfgyvGKq8Y6vk4yKzAdmdRGcO0CYQch9Dm3lMrG16yQ2HSOl9RTpnefJ7rtM3tA19KM3MYzdpnDyZYxTShTN3KV49hV73LPHffm8aEbEXYpmXsY4rYRh6mUMk3coGLstj5c3dJ3s/stkdF0gtfW0VFtc7TrR5YtEFs8QVjAqSRDnGZDaim9iI95SCdV4aRQSPCKMuIYX4BaWh6sqF5cDqnz228F7CPCRxbhHm/GUslfAi5r3z+ggKLsXlX6YCHv2Y6tXSWg4Qor1DOkd58nquUTO4DXyR2+SP36bQgn6HkUC5NwDShceYlp4gGnxoRILj7b/L58/oGThvnxf0dx9jLP3MM68Io8jjqe33SRv+LokWXyfUFxiwxFiq9eIKlsgsnia0IIRQnL6CcjswD/Fik9iA15xtXhrq/CIMuOuLpY4BV7XsDxchNmJ8AgvkDXvHmXGU1OBV2wN3gkWfJOb8U8X2e8mOLef0IJRIopniK5YkuwnNR0jte0smd0XpUzFCYqMFUzewTgtMv6AkvmHlC4+pHTpISYRiw8oW3pE+fITypcfUyYel55gXnpCyfJjSpYeUrz4UKrDOHsfw8wrGKbuSBIEubkDVxUVtJ0msfkocXUbshRFKYQXjktjlqWQ1oafNMZ6fGJrJC73aJNUgvAFgVsSILMfaVQMQ1MmzUNIxyepGV9H9nW9hOQNEV44QWTpLJrKQ8QLx245QVr7OYWAgavoR25IAgyTtyUBMvsis0uCgEeYlh9jXn5M+fJTKleeUrHyhPJDz2SYDj2ldPmJEkuPKJ5/ID9vmL1HwcxdSWqB7Ra5Q9ek2lI7zpJsPU6C5TCx1StEmxcIN04Skm8nIL1dUUGCRRIgSkGUtofAGVko/UASINudyL5GZL8Sb/Hm+Hol+7L2uwnO6UeVP0K4cQq1eR5t1Qpx9Zskt5wmzSH/gatSAUKquwkoFgSIbB96QvnKEwm8UjyubhMgwizjKaalxxQvPqB4XlFCoVDB5B30Y7fkd+h6X5Lfm2I9rZRBzZr0gogipQyCs/sIyOzcKgOHCry05bLE3aUfGHBxzr5ifFV4ipoR8k9pkdkP1PUSnDdIqMEmvyDavIi2apW4+g2Sm0/JExEKyB5QSkBvuyVP1jgtjO2+BCLkLwioXH1K5eoTGVVrzyhffUz5ymMqVp5SvSb+9oyKlWeyLEyLj2T5yFKYtpfBLgKSrWdIaDhGbK3iA+L8wgpshOQqZuif1qp0hMQG2c18BD5tOR7RJdLwXdzDlX7v5qh94ZhxdfgkNeKX0qoQkC0IGCLUMEZk8SyasiW01YoCkppObZVAtt0DdhAgFDAvav4hlYeeUL/6mNqVJ9Stv0r12hPq1p5QuybAP6FW/H39KdWrTzEvPsIsiFt4KA1UqKlgwu4BogS2CDgljTimZtVuhDOyJQaLlphlb4kpLQoBQgUxNXhqK6UXuKuLcBFtQWTfLbpM/kGaX7wFX1H/qQoBwv2D84YJNUwQUTKLpnyZmOo1SUBi83FS287sMMF82y3FBKfuUjxzD9PCQyqWHlK99JDpU8948dprdK4/o2xRAH1KzfIzeg4/4/Ktt1g69xrVyw8lSeIzpfOiTd6j0G6CwmMkAX2XSOs4R7KjE9SsyhJQlypGKAY1MbCJ4chftEShgoR6fLZUUIaHpgQXD9H21Cbc7fKXLcPu/n5pbfIAigIEAeOyA6jLFpQSqNsgsekoKa2nyex6Ufbo/OHrGGy3KJwQCrgj26B+SqjgEYOb9/npDz4E/pV33nqV+w/v8/DBPR7fv8t7f/BAvv4XP/4hPZsPMc49wjh3H9P8PTkfyHnATkDO4FWyei+SISbElhNbJhglCLB3ApV+kGBBgPAB0Q1SmvFJtMhR2TemWpaBe3QpLsL8XIUcNNsECLkoBtgqD+AoASGt8KJpxQQrV5QhSMwBrSfJ6jpPTt8likevUTJxk6LJ2+TY7mBeeMDi+Ufce+U+T29f4ksPL/CT9x9xaHUd6+gaTcMbNAytMzC2zNceXeDVOxd468nLXLnzhPbDj8iZuEvB1F2MU3cwjN0if/SG9BqdGKc7zpLacpz4+k20VYekAqJKZ4mQBAzJdYLiA23SDMVaQZaBULksgzJchBm4RZu26l9Mft6CKYcCMjsJyu5TFFBgI8I4jdokRuClLQLE7C+yYei/SNvkZawTl7HM3mHzxbs8vHOTM6fO0DR4iHjTOC1tQ1h0SXR2TxFfNklyxQxJ5dMUVI3RWddEnM5KXv00Y/OHuXfrCpdvvoJl6Z4sraLxGxSNXSd34DL5PS+S0XqKxMajsh3HVh2SCzF1yRThhjFZAsHZ2wqQBMgysMgykARoynBx1L9c8Njbn09iIz7JLfYSEAT0EpTr6AJTRJbOyUFITIKJlsOkthwjp/MMxq7TvPnmN/j5X/yMtx9f58iRI+gb5wgxjKIyjGFsXWV8aoPM0kEG5s8zfPwB5vn7VC7ep3vtZUZmT1LYeZzMxg1l2Cq2MTAyx2svX+b0lYdU2K5TPXyJquGLFPeeI1X4j1h81a8TV7mMxjyHumRaLtIcBEgFpDsIaJQEiAl3iwC3KJMkQIyKW/0/URmAtgjQ9RKUN4CqYBR18aSUmai3mOoVEuo3yGg5RnrbaWr6T/DzH3yV//uL79LTP4VKP4a2eIIc62EKRq4yfPQVakcuYBi8gmHkGmNHbmNZfSDH3o6NV2hbuErh5F1MwvjGrqGzHpG+E1fQzdn1Bb7y6DZ/8OxLnDxxm9LuU+S2nSDFsklc9QraskWiTHNyHA4z2HYSID2gxU6A6Aa1ctjz1JRvEyBmf6UD1MtaETOA7ALpHQRm9RCUO0CIfoSIogniymaJrZiXsktr3CCp8TiGrhPcuXiE4cZaJi1llDfNkmlZpWDoEsaJW5hm7jC8do3M9tMUjl6TZmYeu8LkCaXGe9dvUTP5Eobx2xRP3pFEGKZewTB6nbSGNTIKrHz15jri33tf/ToVnUfIbTsu9xdipPyXiCqdIbJoknCDTY7Dn1BAklICW/OAJEBMRbsUICenZHsbTG/fIiBYPyzlpS2dJr9+CV39MpmWdQytG1w/uUJ5dReh8ZWU5pmZXjiJfuQahtFr5Axdp2XpFo0T52TLLBy9TqHthpwbOpeu0bp6l+a5yxSOXCbPdhvj5MuYpq5TM3mJlpnz9M6fodV2jIGBSb5+Y5Vn1y9i6DhJVssRUurXiK9yyH+KCOMEYWJBlNuvtEHpAa3bBEgTVBZHkgBXxwygETOAMgSJNqgQYN0iQIzCIfohaTDhRVOkVswyPLDC3PQx7p5ewNrQhn9SK/rqCfIblmke2KBj8Rq6fmVPoH/lCrmtR8nuvUChJOY6eUNXSe44x/Lxy3zxjddpnDxD8+wlOubO0TB5mqqxcxgHzpDVdoyEykW6eibIDA1jptHM3NJxYqrXSalbJbZikWjTDJHFU0oLLBiWy3a5Hshox09Mg6INJm2PxLINCg9wdZSAgwDRBcTAICdBhYCgrC5CcnqJyB9EUzhKctkU+RXjvPnwCfDvvPHiPDl5LWTVzJPbcpj8tqOk1K8zvHiewuFLmMcv0zZ5Wk5sOf2X0Q1ckeqomLpG7dRlDh9a4qdvX2NkfImSSTFHXCGz7yWSWk+T3HiUhLoNGm1nae1bItfYhlqdwfpIJ2Vd62gqloktn0ddOi2zLxQqtsrEDpEifycCEhUD9BE4YyqcCTDj4WiDoj6kETbin9pCUHobqqwuwnJ6UesFAUOkmcaoskxx+9J1/v5P3+blYwtUdayR27JORtMm6c1HiLNsYug8RtfcBZonTpHTsklm5xnqpq/TdegGI5s3GFi9hmXmMn1D01iKi2kcPkp613lSWo7LzpJmPUF6+xmyus/RM3eWlOoFchqW0RiGyEw3sDk/RUz5ArGVi7IsxfZYmGF0q/6F/IWRi0TKFrhrPaC0QTkFmpVl8C4fEM4pHFR0gkBdN2G5fWgLh0kzj5NgmqG3dxpbRTbVxWVYhw6T0XiY/NbD5LYeIa9DtLNVXrlykXfeuEfT4BrD6zfoWr5KzdRlDEMvEdd0guqhExSWd/F5/zzSzDbabEfJ6jxLptha6z5HgvU0zVPnKW5fQ1u+QEr9Cql1KwQmWZiwVjPSP462aIJ4s1DAGGH5w6hk/XcTmNkh9wQCUlvwS27EV3aAGkmAl7ZCJt7FI1JRwA4C7D4g1gNiQSQOFJ7TQ3T+ANGGIaKNwwTrR5kcGqayoJDgpEZ6u20sL67TOnKYnomjdE+dpGnkCOdXZ3nj3CzVfZtkdJ0nte0USc3K9JbXuknHyDphWV2os6yE64fJbVjCOnlaEpDceoa83jO0jx8jpnyRpJpDJNaskFB7iFjTFOnpxbz7yhFOn7xMunkcrXEUjdih1g8Qmt1DSGYHgaIDpDbLjRFfeweQ+x3aCrkecHFXCxPcJkCUgWesKAML/snNhMgSaCdU14Uqp5cw/QDqwhHUBcMsDHSSlmYmx9RHd0cfxQ0TaCsXiK9aRFuxgLpsiYpKKwkpRbQOrpHTdkRudac3HyWl5QR98+dIr5kjWmSwYo6Eijm5qVFgPUST7SSxjUdpsB0ns0EsdJZJqlslzbJCTsMC5qYZRpqb+c3ffMC///aX1DdOSQLUBUOocvvsBtghjdxPGLrcE3AQUCkJcNeYxCRYgrvdB7zEatA+DgcmWghKbiQotYWA9FYCszolAer8AWKNo5hrbVyc7aCjpp7ahn6qqjuIN/QSVTCsnIhhlDTTKEZDOW4qPfH53fSOb6LvPIm66jANY2cwtS0Skm+T0hYbrDFil6lyCU3FIQosU3zxC4946fxFsuumqepaoqxjHnPrDKWNk5RZbJhLGri5Nsq5E8dJLLaRWDpOlGFInqcwbtH/xTa52A/wtXcAOevEVNo9QBAg9sdkKxQEVOAdW4VfXA2+8XVyaPBLbsE/1SrbSbCui3B9H5n5PXzz62/Db/+Mxd520g0d1NZY0ep7iSudIM48hdY0S3nTBJn5TYSlNRGW3UN8sY3u8aNMrF6id2yD+NIJ8puXKek+QsWAyPZJ6oaO0TJ2kuHRWR6fnuDmuo3qzgUSqheJqVwgxjyDutBGTOEQquR6OipKaahtxDe9G3XRCJEFg4Tn9ROa3UVQhkP+TXYFKMthSYCmXK6B7ASIBZHoBGI/sELZRpY+IKbCJjlEyK0x4QW5PSTldXD14mX+54++zHDXINUNNtpb+4jKHyCrapqsKnH1ZpK6phEis7uIyO0nuXSczOpZBntH+av377E8PYVl+BiNI8eo7D9GQfthdE3rVPRt0jqyjr5yiLI8PdHxBkqa5yizzhJbNEJ4/jAa4whJ5gnCdZ10Wiw01DTiGd9AmL6fECn/LnmugWlWAtKapQE61gCiBToIEFuACgFyRWjeUoGPvR06dwNx6UmV2U5Edifq3B6ikytoyIrl0rKNid5hOiztJOf3oDHYSC8dZ2xqnfbOcfKrbbT2LdA/tk79wGE6e8Y52ltBnaUPVdEM6uIpQgsn0VkWsQysYW5fJrxgBHVmC1kZBewPzCIwpZkk0wi17dMUWSZRF42TYJ4gRt9Db1Mj1ZXC3RtQZXcTkt1NUFaHMv0J+aeI9if2AUT2RQfYJsBN7geIzcHdBGir5LQkP5TYgH9yE0FpLQSntxKc0SFDk21FG5XO5nAr//x3P+HB+SNsTM8yu3CEzdkJ/sc7t7hxbAFTwySm1mXSK+epaZunotzCfg8NXU1txBUOyLqt7VqitucQSeVTqLL7CUrvILu4jfSsUgIT6ojI7iIgo0sucEoaJrG0jpFZNkKCvpfZribMZgvBqa1E5nah0nUTlCHanxX/1Kat7PuK2UbMALHC6JXsezgT4CBBMCOWir4xNcr2kfCBJKGCZvxFS0xrkwQIJaTktrBkm+Lf/uHPePbSJpO9PQz3DNBmsbJgNfPouI3phSPklo3R0T7NVHcXmoRSNLEF3Dy+yNuPrtPVO0FR8zxhondndBKR00NQziB6UwdRGfUEZXahKRwhtcxGcnE/mvw+THU2LizZWBnq5wunppnu6iQpt41IXSehWZ2EZLQRlG6VyvG3Xxfwja2RO0GixBUDNMvLfy6uYkfYSQVKO7SXgWMoclwgEVeFU4UK2lDr2knI78ZobKEhPQGdNhVVVAEB4XpUEdnEh0aTHxfL/cMD/PSD/8rP//t7PDi1xOWTx3nxyCqnpnp47fQEV46vUt81T0PXPI29y+jqZ6lsW2J9cYVEYw+m1jnquhep65yjoWOKBuswlvpejo8O8JPXVoB/491nD0jPrEOd3UmkroOwzDbZvQR4YX7C0EX2t9ufIn+BWfEAOwFiLFZWhhXKUOQwQzkaN8iOEJhqJTSjFVVGKxFZHaTo24lNqSRFV4dG14w2u5WE7CaydeXo0o1UpyTx8z95k1/8+I+YazZTbiglXJ2Jl08UQYFapvt7uHfxJI3dCxTUT9EzvMSjs6u8f+8EJ5ampCGmVdiv9mT3EaXvx1QzzMbMDPfXu3n79ik2FjYoMHYTk9tJcIaofTH5KaOvY/HjGH5EicvsaxTVbylAhLIy3KkCT3ExQbhnggX/pCYCU5sJSBHRQqSujeDUFklGcr6Qr6i/bqKyu4nP7iAxt4MsvRVrThbdmbEkanNQx5cSGV9CpDafwPAMPusaR0pqEZszNk6tLrIyN01fbTmrXRW01DVxeH6GsxtLnF5b4vjyHMcXp5jpbaUmP5u8iDBSQ8KJy6xDkyOmyXaidO2EprcQIEZfufhxGJ8Ab78oIi/+lkjMkoAtEqJKcLUTIOpEfFDpCAoBUk7SFBsJTmshKKUJY80gSQXCFNtJNfZQ2zZNU+ccjULW3fP0Dy8z0j/J5OAok+PL6CtsJBQPo9X3k1rYTVvnCKO2Kbr7xsnOq2C/fxZu3lqGm6oJDsvAOySLyooWOps76Glpo7a8luysYvJ1Rpoqa0nPqiA0zSrLUpRnYGoLIanNhCQ3EpAopF8jV35y9JWtz6R4nhgAI424uInrAiIcBOxQQaUkQNaPuMwsS8GCR5zSdrp7R/nJN25TX91AQLKVmrou/vp7z/iHv/gjfvPxf+O3f/sh//6rH/Obv/sh//uXP+bbf/gMvamXjPJxmrvn+O43vwL/52P4zUfw24/5+7/8HrPT83iE5tFnqaK0pJ7s3Ep+/uHX+OXH3+dXH3+fX/78e/zqo2/zjx99mz//9hvkFyu+FJguHpvl+C6ln1CPv6z9anzilOwrna7UDl5cGivExU1cGQov3CJB/FF6wVYZiAWSfbtcklBHU0sft8+v8b0vXeb7X7lKWWmFLImMvHr6G0wMWSsZba9lsqeRQWsl9y+u8a+//nPeuHueiJR6jDVD/Ow7X+bXf/UBs6M95Gak01RTzofvf5F//V8/oqKum0J9CV3WDqpqOvinv/4Oz26dYWN6gKPzw2xO9bM23sNsXwsxmbVyTlFKswk/CV70/Vp8xc6PML4Y0dnK8RLKji6VV4RE9uW1QXlhVNww4FCBJEFcJVZUIMdjuyEKJXjG1HB0spOXFlq5uDLA9798lcL8IlkmwQnVvLDPl889v589v3+Az/ze54gMDuaH33qDP/ve22Qnp+GhNrO8uML/+/VP6WmpxcXlv7Bnny8uLntJ1sbwTx9/wMs3LhOl1dFaXcW4bZLf/uID8jPTcXF5juee289nnz/I554/wAv7A/GLLZfAxayilKgFXzHB2tf9DuMTU65ntAkvUQLyHgGjcnXYmYCdLVFRgRyP7UqQnhBXTXBEFi4uexhsqeIHb18lL9eAh7YaVWojgZpCAiOz8YvQERqZyjuvXuHXH3+HmtIiXH3jpSTPnzjMj95/RmRYFF7BaQTHGgnUFODrr+H7773Ke19+TGCEDne/OK5fOM1f/egdIkM1BAYnoo7OxMs/ngPecfiGZ+MbU6bMKaLfJwjXr1Panrz44XD9Mtw1pTL78tYfu/x3Xh4XJDjMUL1zLlAYFDKqkDJyV+Xw3D4VIx0NfO+LF8jLLcIjppbgdGGMDQQl1UvJXTy1yT989D6Hp3r4/AsBBCdUokq3EhatIzggWBIVnFxHWFYLfokW0nIq+dufvc+T2xfwCNcToDHy9rNb/PCbr3PjzBo//Nab/Pjbb/Hm4xu0t/fhFVmIb2yl/Kxc7CTU73J9e8/XiGQqfV+CDy+U8t8iwEGCfNFpMvTQbBuiwxO8tGX4qo284JPOQJuFbz09QV5uMR4xNQSnWwlOa8Yr3oK1tZs/fe8eH334JX7w7iMWbEMEJVTJTQpftQF3/3gC4soJzbQSpuskIKmBW1fP8y+/+ABrQyP7w0pJ0Tfwkz9+nX/8+Dv85Ydf4tmtk9y7tMH3//Aef/Pha8yNj0iA/kkW/OwXPkXmfeTAo2x5KT1fgBe1X7x1X4Bys5Qel/2q/B0EiDJwEwoQb7YPR84keGjM+GhK2RucR19LA++9skZerlESEJrZSlBqk1yCRiUVoQmLpNKo5xuvX+Uf//xdRobH8EkSc0MzQUk1qNKb5GZLUFoz506f5F/+7rvcOLuCu38SAckNJGZV8oWbJ3n97nmi1NF85rmDfOY5V7y9gjm/MckHb71ESVkTbpoaxfEl+Gr7IKdIX2R/K6Gi9u3mt4MAEfIOMXljpEKCoyM4l8K2EkzsDSmgp7Ger99cQp9XxEFNNe6xFnlZTcwH4jj73EJxec6d0MAQvvv2Lf7w1StEpNXL1VqYTtlpCk5t4tzJI/zzR+/x2u2TePtG4hNVJJUhbmdz+cxB9h/wY49rKJ6B8XgHxfO5fYGEqyL56u0NVsf7cFVX4CcXOtV4xSrgtyc+u/Sl/BXwHhEKeHGD2BYBu1XgPCKL+hE3FLjZFeAdY2KPykBHfQ1vXZ5Gl11ERGo942Mz5BU1SgcOTq4lINZEcIyRPW7hnDk0yo/evUdaXq3cqBSyD0lr5uyxTX7146/wxp2T+PmF4RaYRkhyDYFJjRhMrVSVVhCiziJAU0RgrJnAWBN+0QaCVAm8fNTGydkePKLN+MSJdq2AF+Gh3QVeJFPc9WrPvki4uCnUZV+IfgcBDhU4DNFxAHEtXU5RWpMkYK+qEGtNFV84ayMzy0hcupnvPFxjdawLD3UJYWKTM7OJ0PQG3MPyubA5JVtmiq5CXngV5XLu6Ap/+8EXePXmcbz9Itnvl0xAXIUsCTdNNRuL8/zqZ+9gNDXiFVulHC+jCc+YSnQ5Zl67OMtsdz2u4Ua8xbATW77d8hzgBXC1c/aVu8MEeKkAZwI+zRCdSZAH1ZTKEtinEqNoOfcO96HLEp8v4NREC29cnMU2aCM+rxV1RjMhqQ2UV1r55rNzPL10CH91PoEpDZxYW+Sn777Ms2tHCAqKxN03joj4EiJSxaKqRV7ANBgr+eg7z7hyeoPwlBoCky0EJFlIyW/i6qlNXjs/TrmhgD1BufjEKt1K+pRWXO4vleHAIO95FokV9wfawR8MyRd3iuo5KCJkmwSHEpQbJ7dJcBDgJQkopKnCzN31TnQZuXw+qICs9DweHhvgG3c3efXmGS6cOMLVk2u89+AYf/zqWYoNhTzvnYFtcJAfvf0S337zKl99eIHXb57ia48u8rVHl3j3tRu8dfcccVk18ibuY4s2Pv6Tx7x+6yTH11c5d2yTL92/xNu3VploK8fNJwb3UD1e8tyUEhXn6FCA4voKeEf2RYikHwzJw0XcJywJCFZe3F0On6YE8WX7Qg2UFRVzcryBxMRMKcO9PkkkxSdzbKKdZ+dn+OrtVb5yc43LG+Pk6rLZ6xEtv7S/rYW3bh/myeV1vnjrGF9++SRv3jrGF28f4yv3TvP0pUNEJ5XK7z/gGclAq4W3bh/jm0/P8c6949w6MkpLRSEH3UPZ75OIR7gBzyiRIHvmpfTFrT87Xd/h/FL+ErO4VTYoW94s7UyCeINzKXiE7+wKiqMW4uqfyN4Dfhz0T8RT3FkensfzByP4/D5/VKEatJpEQsNjeGF/EM/vD8U7NBtv8b7ARFw9g/HyDcfdJxQ3LxVu3ipcPYI56B4sHz3D8vCOLsXVPxmXz/vh6hGCOjKWyMhYXD1D5Gt7PKJxD87CcafblkodmXcaeJzBC7ULrAK7i9h0lHeLixAvhuTL+nBWgpv4cOS2McqDi2V0UAZ7PTW4BWdJAsRrXqE5HPSN5/ddw/ncfpV8dPONx0uVJUnzEicXnMEB7yg+d0DFXrdw9ntG8PwBFfvcI9jnHs5ez0g8wvR4ac14RhTgHpjKHg81n90XIuMF90gO+iXgFpQp5S8lbidASc627B3AHeEAL26ZPxCkUwjYH6iowOEHzqXgXA6iOzgT4C5uP1flKUqJUoYnz0gjnmH5eIbm4hmaozyGF+CpNkrv8Ikx46sp5kCgjnJzLQkpBlyDMik2mPAPz8ZDlSOzL98fY5aEeUbk4xGai4cqG4+QLNxDdLipsiV4cU6ekYIA+/Amz+2T4B2u77qVfR0HgrJw2ReQiYgtEuzlIN/sxJxQgaIEJxU4zMW+dnDIz1NdgmdkkQIiSvzoogRPrQmvmDJ84srxFo6tNnL98AQ9Viv7gnJYGO4hKFZpWcJjZD3HiLvWTXhGF+MpvsMOzAFOPArwkgDH6/ZwuL1oweLR4fpKqecpBAQKAvzT7AToZGz5gb09HnAiwKECSUKEogJ5UnZvcLSeHSGAa80SvHesWJiU8/nQEsxVrSz21rEx0U+I1shgu5Wg+FI8xdpd9HO5hhdDjdidUlZynoJMYXYOMpzAy1+47Kr3HdK3q/tAUK6sfQFe/FrGTkCGnYRtP3C0RudS2BqXJRGFO/cQdhOgVYYmEVvgtWWkFjQRnlLJ/OQoR+eGuX5ikapyC4PtragSTHjElMuBxjHRiTKQx9CUKErYMjk7+XbgnwZ+t+wVAgQ+QUCmbLMKAf5p8kdT+8WL0hN0UiY7lKDaqQRZElINDl8w/k4ShJSF7PdFmqiva6Gqoo7G2lp+b48KtTaDXmsT9ZXVBMWKz2wT4AAvj+FUYg4CRPadM+84Nwf4g58AL8o826528UOxHQSksy9QxLYSHB8USnD2BIcSHCQIL5Ans2tqFCGMTwCQGxJakyTyYFA2e30S8AjN5oB/Kvu8YznonyaPI8pFLGUdwLfBCwU4zfXO8neo8lNa3e7MK+CF4tMlbpe9finyP0opKD+fkyrYmg8UJQgmP80YHWYkT2TX+kES4YgtgzTiEZ6Pe2iebHXuYXlyg0VshMoOIsxPAhdrD2Wo2QYunN7Je36X9P/DzIvaV8CLnwy67PFNRiEh1UkJGVulsFMJn+wO257gKIdP8QUnRch+LdulksEdoS7aUUIKaGF8Snv9z2pehhjpndxeTHvC8RU8ivE5wAvckoBtErbLQYQwCsekKNzToYTd5uhMgnJyohzECRvtgMUUqQB39OvfGU7qcezdOwjaPv6ng9+ZeQX4fwT+EwSI2OO7kwjZLnYpQUyLu4elT5KxXRqOev1kCJKUlibrWZAkwyHz7SWs7O9Otb4TvJKU7eyLPi8S55C8cHzF9Z3BC9xbBCgkfJoSHOXgaJGKEuTUaPcFx9phBwHO3mAPZ/DOUhYhX3P6m+NROdYnjU6EW+huuTuGHEfNb4N3YHIGv1cQ8IJ34hYBzkrYSYRjWhRK2LV4EiTYvUH6g/jlqfO8sCscoHYTsDt2f2630oTcpdNLArblvkP2EvwnZS/DN0muXl32eCfy+06xm4S9ftvmqKhhNxG5uIoTsK8h3GRmdp6sszK2JsrfEbv/vpVtO7ES/C6j2yH3rdiW/G7ZyxBYvRNwecErTv7HQcSnqWFHh5Ch/NJ8mwilLMTJuIaIUNSwu2M4hwPMboI+DbxzfbuGCCN29Pdt8PI30P9J1rdw+QgCEhDYFQK84njBK0ESIEpC1MZuEvbaSdgmQ/zqfCcRDjXIenQ6abkB6Xgeas/kLgIUUpyU4iBJTKAStAN8rn0pq9S5WFV+GvDdWReY9vqIrCuZF7hF/H+FCeEWHRm5ewAAAABJRU5ErkJggg==",
            // https://ssl.gstatic.com/ui/v1/icons/mail/rfr/gmail.ico
            gmail: "data:image/png;base64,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",
            // https://ssl.gstatic.com/docs/spreadsheets/favicon3.ico
            sheets: "data:image/png;base64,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",
        });
        const editorial = [
            ["Github","GitHub MCP","GitHub","管理代码仓库、议题和拉取请求。",["github:github/github-mcp-server","docker:mcp/github"]],
            ["Figma","Figma","Figma","读取设计稿，将组件和样式转为代码。",["remote:https://mcp.figma.com/mcp"]],
            ["Context","Context7","Upstash","按版本查询最新的库文档和代码示例，让回答与项目依赖保持一致。",["awesome:upstash/context7","docker:mcp/context7"]],
            ["Notion","Notion","Notion","搜索工作区，读取和编辑页面，整理项目文档与数据库。",["github:makenotion/notion-mcp-server","docker:mcp/notion"]],
            ["Brave","Brave Search","Brave","搜索网页、新闻和图片，获取带有原始链接的实时结果。",["github:brave/brave-search-mcp-server","docker:mcp/brave-search"]],
            ["Supabase","Supabase","Supabase","管理项目和数据库，执行 SQL 查询，检查迁移记录与服务日志。",["remote:https://mcp.supabase.com/mcp","awesome:supabase-community/supabase-mcp"]],
            ["Slack","Slack","Slack","浏览频道与消息，搜索历史讨论，汇总团队动态并发送回复。",["docker:mcp/slack"]],
            ["Linear","Linear","Linear","查询团队任务，创建和更新 Issue，跟踪项目进度与迭代计划。",["remote:https://mcp.linear.app/mcp","remote:https://mcp.linear.app/sse"]],
            ["Postgresql","PostgreSQL","PostgreSQL","查看数据表结构，通过只读查询探索 PostgreSQL 数据库。",["docker:mcp/postgres","docker:mcp/postgresql"]],
            ["Cloudflare","Cloudflare","Cloudflare","查看 Workers 部署状态，排查日志和边缘服务问题。",["github:cloudflare/mcp-server-cloudflare","remote:https://workers.mcp.cloudflare.com/mcp"]],
            ["Stripe","Stripe","Stripe","查询付款、客户和发票，辅助核对交易记录。",["remote:https://mcp.stripe.com","remote:https://mcp.stripe.com/mcp","docker:mcp/stripe"]],
        ];
        const catalogSourcesByPrefix = {github:"github-mcp",docker:"docker-catalog",remote:"awesome-remote",awesome:"awesome-list"};
        const editorialById = new Map(editorial.flatMap(entry=>entry[4].map(id=>[id,entry])));
        function editorialFor(item) {
            const entry = editorialById.get(item.id);
            if (!entry || item.source!==catalogSourcesByPrefix[item.id.split(":")[0]]) return null;
            return entry;
        }
        const interests = [
            ["git","代码仓库",/\b(?:git|github|gitlab|bitbucket|pull request)\b|代码仓库|拉取请求/i],
            ["design","设计",/\b(?:figma|design|sketch|ui|ux|canva|photoshop)\b|设计|绘图/i],
            ["database","数据库",/sql|数据库|\b(?:redis|supabase|mongo\w*|database|db)\b/i],
            ["test","测试与审查",/\b(?:test\w*|debug\w*|review|playwright|jest|cypress)\b|测试|调试|审查/i],
            ["office","办公文档",/\b(?:office|excel|word|docx?|xlsx?|pdf|pptx?|sheets|powerpoint|slides)\b|办公|文档|表格|演示文稿/i],
            ["knowledge","知识管理",/\b(?:notion|obsidian|knowledge|memory|notes?|wiki|rag)\b|知识|笔记|记忆/i],
            ["search","搜索与检索",/\b(?:search|research|tavily|brave|crawl\w*|scrap\w*)\b|搜索|检索|爬虫|调研/i],
            ["cloud","云与运维",/\b(?:cloud\w*|aws|azure|docker|kubernetes|devops|deploy\w*)\b|部署|运维|监控/i],
            ["communication","沟通协作",/\b(?:slack|discord|email|gmail|telegram|teams|jira|linear)\b|协作|消息|邮件|飞书|钉钉/i],
            ["finance","金融支付",/\b(?:stripe|finance|financial|stocks?|trading|payment\w*)\b|支付|金融|股票/i],
            ["data","数据分析",/\b(?:data|analytics|analysis|dashboard|charts?)\b|数据分析|数据与存储|图表/i],
            ["content","内容创作",/\b(?:writ\w*|content|image|video|audio|article|media|marketing)\b|写作|创作|视频|图像|营销|媒体/i],
            ["dev","开发编程",/\b(?:code|coding|dev|development|superpowers|python|typescript|javascript|react|frontend|backend|context7)\b|开发|编程|前端|后端/i],
            ["agent","自动化",/\b(?:agents?|automation|workflow\w*|browser)\b|自动化|智能体|工作流/i],
        ];
        function topicsFor(item) {
            const words = [item.title, item.name, item.proposedName, item.group, item.marketCategory, item.category, item.tags, item.topics, item.collection]
                .join(" ").replaceAll("_"," ");
            const keys = interests.filter(([,,pattern])=>pattern.test(words)).map(([key])=>key);
            if (keys.length) return keys.slice(0,4);
            const summary = String(item.summary || item.description || item.about?.text || "").slice(0,240);
            return interests.filter(([,,pattern])=>pattern.test(summary)).slice(0,2).map(([key])=>key);
        }

        const productsByPackage = new Map([
            ["@upstash/context7-mcp","Context"], ["@notionhq/notion-mcp-server","Notion"],
            ["@modelcontextprotocol/server-github","Github"], ["@modelcontextprotocol/server-slack","Slack"],
            ["@brave/brave-search-mcp-server","Brave"], ["@supabase/mcp-server-supabase","Supabase"],
        ]);
        function recommendationIdentity(item, skill) {
            if (skill) return (item.name || item.title || item.id)?.trim().toLowerCase();
            return item.endpointProduct || editorialById.get(item.catalogId)?.[0] || editorialFor(item)?.[0]
                || productsByPackage.get(item.package?.name) || item.catalogId || item.id;
        }
        function rankRecommendations(space, candidates, profile, installedRows, installedIds, now) {
            const skill = space === "skill";
            const installed = new Set(installedIds);
            const byName = new Map();
            const byId = new Map(candidates.map(item=>[item.id,item]));
            const weights = new Map();
            function add(keys, value, source) {
                for (const key of keys) {
                    const current = weights.get(key) || { total:0, strongest:0 };
                    current.total += value;
                    if (value > current.strongest) Object.assign(current,{ strongest:value, source });
                    weights.set(key,current);
                }
            }
            const decay = (at,days) => 2 ** (-Math.max(0,now-at)/(days*86400000));
            for (const event of profile.events) {
                const search = event.kind === "search";
                add(event.topics,(search ? 3 : 1.5)*decay(event.at,7),search ? "近期搜索" : "浏览记录");
            }
            for (const favorite of profile.favorites) add(favorite.topics,5,"收藏");
            for (const row of installedRows) {
                const id = skill ? row.marketId : row.catalogId;
                if (id) installed.add(id);
                const entry = byId.get(id) || row;
                for (const name of [row.name,row.serverName]) if (name) byName.set(name,entry);
            }
            for (const item of candidates) {
                if (item.installed) installed.add(item.id);
                if (item.favorite) add(topicsFor(item),5,"收藏");
                if (installed.has(item.id) && item.proposedName) byName.set(item.proposedName,item);
            }
            const inventory = new Set([...byName.values(), ...[...installed].map(id=>byId.get(id)).filter(Boolean)]);
            const weight = 2/Math.max(1,inventory.size);
            for (const item of inventory) add(topicsFor(item),weight,"已安装项目");
            for (const usage of profile.usage) {
                const item = byName.get(usage.name) || { name:usage.name };
                add(topicsFor(item),6*Math.log2(1+usage.count)*decay(usage.lastUsedAt,3),"近期调用");
            }
            const installedBrands = new Set([...inventory,...installedRows].map(item=>recommendationIdentity(item,skill)).filter(Boolean));
            const ranked = [];
            for (const [index,item] of candidates.entries()) {
                if (item.deprecated || !item.id) continue;
                const entry = skill ? null : editorialFor(item);
                const keys = weights.size ? topicsFor(item) : [];
                let score = 0, reason = "";
                for (const key of keys) {
                    const match = weights.get(key);
                    if (!match || match.total <= score) continue;
                    score = match.total;
                    reason = "根据" + match.source + "推荐 · " + interests.find(row=>row[0]===key)[1];
                }
                const quality = skill ? 1/(index+1) : entry ? 3-editorial.indexOf(entry)/10 : qualityOf(item,null)/650;
                const identity = recommendationIdentity(item,skill);
                if (installed.has(item.id) || installedBrands.has(identity)) continue;
                const tier = item.installable === false || item.browseRepository ? 1 : 0;
                ranked.push({item, reason, tier, score:quality + 4*Math.log2(1+score), identity});
            }
            ranked.sort((a,b)=>a.tier-b.tier || b.score-a.score);
            const seen = new Set();
            const picks = [];
            for (const row of ranked) {
                if (row.tier > 0 && picks.length >= 2) break;
                if (seen.has(row.identity)) continue;
                seen.add(row.identity);
                picks.push(row);
                if (picks.length === 24) break;
            }
            return picks;
        }

        function usePreferences(space, active, supported) {
            const [profile, setProfile] = useState({ usage:[], events:[], favorites:[] });
            const [failure, setFailure] = useState("");
            const queue = useRef(Promise.resolve());
            function request(action) {
                if (!supported) return;
                queue.current = queue.current.then(async () => {
                    const body = await api("/recommendations?space="+space, action ? { method:"POST", body:JSON.stringify(action) } : undefined);
                    if (!Array.isArray(body.events) || !Array.isArray(body.favorites) || (!action && !Array.isArray(body.usage))) {
                        throw new Error("推荐数据格式错误");
                    }
                    setProfile(prev=>({...prev,...body}));
                    setFailure("");
                }).catch(error=>setFailure("本地推荐"+(action?"保存":"读取")+"失败："+error.message));
                return queue.current;
            }
            useEffect(()=>{ if (active && supported) void request(); }, [active,supported]);
            return {
                profile, failure, supported, request,
                record(kind,item) {
                    const topics = topicsFor(item);
                    if (topics.length) void request({kind,topics});
                },
            };
        }
        function BrandTile({brand,size}) {
            const [background,src]=marketMarks[brand];
            return createElement("span",{className:"omkt-mark",style:{width:size,height:size,background}, "aria-hidden":true},
                createElement("img",{src,alt:"",width:Math.round(size*.63),height:Math.round(size*.63)}));
        }
        function ProductIcon({ item, size = 44, repositoryAvatar }) {
            const entry = editorialFor(item);
            if (entry) return createElement(BrandTile,{brand:entry[0],size});
            const name = String(item?.title || item?.name || "").toLowerCase();
            const tile = { width: size, height: size, flexShrink: 0, borderRadius: Math.round(size / 4), display: "grid", placeItems: "center", background: T.cardBg, border: `1px solid ${T.line2}`, color: T.brand, boxShadow: "0 2px 4px rgba(20,26,40,.06)" };
            let glyph;
            if (/^context.?7$/.test(name)) return createElement(BrandTile,{brand:"Context",size});
            else if (/^(github|github-mcp|github_mcp)/.test(name)) glyph = createElement("span", { style: { color: T.text } }, githubMark(size * .65));
            else if (/^brave[ -]search$/.test(name)) return createElement(BrandTile,{brand:"Brave",size});
            else if (/atlassian/.test(name)) glyph = createElement("svg", { width: size * .7, height: size * .7, viewBox: "0 0 32 32", "aria-hidden": true }, [
                createElement("path", { key: "a", fill: "#1679f7", d: "M18 2 31 30H18L11 15Z" }),
                createElement("path", { key: "b", fill: "#47afff", d: "m10 13 8 17H1Z" }),
            ]);
            else if (/anki/.test(name)) glyph = createElement("svg", { width: size * .78, height: size * .78, viewBox: "0 0 32 32", "aria-hidden": true }, [
                createElement("rect", { key: "bg", width: 32, height: 32, rx: 7, fill: "#4f92ff" }),
                createElement("path", { key: "star", fill: "white", d: "m16 4 3.5 8.2 8.5 1-6.5 6 1.8 8.8-7.3-4.6-7.3 4.6 1.8-8.8-6.5-6 8.5-1Z" }),
            ]);
            else if (/tavily/.test(name)) glyph = createElement("svg", { width: size * .7, height: size * .7, viewBox: "0 0 32 32", "aria-hidden": true }, [
                createElement("path", { key: "b", fill: "#476cff", d: "M18 1c0 11-2 13-13 13 11 0 13 2 13 13 0-11 2-13 13-13C20 14 18 12 18 1Z" }),
                createElement("path", { key: "r", fill: "#f53960", d: "M7 18c0 5-1 6-6 6 5 0 6 1 6 6 0-5 1-6 6-6-5 0-6-1-6-6Z" }),
            ]);
            const fallback = glyph ? createElement("span", { style: tile, "aria-hidden": true }, glyph) : null;
            return createElement(Avatar, { item, src: item?.icon, size, fallback, repositoryAvatar, artwork: Object.hasOwn(MCP_PUBLISHER_ARTWORK, item?.artworkKey) ? MCP_PUBLISHER_ARTWORK[item.artworkKey] : undefined });
        }

        function SearchField({ value, onChange, label, placeholder, style }) {
            return createElement("label", { className: "omkt-search", style: { ...styles.searchWrap, ...style } }, [
                createElement(UiIcon, { key: "icon", name: "search", size: 18 }),
                createElement("input", { key: "input", type: "search", className: "omkt-input", style: styles.searchInput, value, placeholder, "aria-label": label, onChange: event => onChange(event.target.value) }),
            ]);
        }

        // lucide-react 0.468.0 (ISC). Only bundled geometry can become SVG elements.
        const skillLucide = {"aarrowdown":["M3.5 13h6","m2 16 4.5-9 4.5 9","M18 7v9","m14 12 4 4 4-4"],"aarrowup":["M3.5 13h6","m2 16 4.5-9 4.5 9","M18 16V7","m14 11 4-4 4 4"],"alargesmall":["M21 14h-5","M16 16v-3.5a2.5 2.5 0 0 1 5 0V16","M4.5 13h6","m3 16 4.5-9 4.5 9"],"accessibility":[["circle",{"cx":"16","cy":"4","r":"1"}],"m18 19 1-7-6 1","m5 8 3-3 5.5 3-2.36 3.5","M4.24 14.5a5 5 0 0 0 6.88 6","M13.76 17.5a5 5 0 0 0-6.88-6"],"activity":["M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2"],"airvent":["M6 12H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2","M6 8h12","M18.3 17.7a2.5 2.5 0 0 1-3.16 3.83 2.53 2.53 0 0 1-1.14-2V12","M6.6 15.6A2 2 0 1 0 10 17v-5"],"airplay":["M5 17H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-1","m12 15 5 6H7Z"],"alarmclock":[["circle",{"cx":"12","cy":"13","r":"8"}],"M12 9v4l2 2","M5 3 2 6","m22 6-3-3","M6.38 18.7 4 21","M17.64 18.67 20 21"],"alarmclockcheck":[["circle",{"cx":"12","cy":"13","r":"8"}],"M5 3 2 6","m22 6-3-3","M6.38 18.7 4 21","M17.64 18.67 20 21","m9 13 2 2 4-4"],"alarmclockminus":[["circle",{"cx":"12","cy":"13","r":"8"}],"M5 3 2 6","m22 6-3-3","M6.38 18.7 4 21","M17.64 18.67 20 21","M9 13h6"],"alarmclockoff":["M6.87 6.87a8 8 0 1 0 11.26 11.26","M19.9 14.25a8 8 0 0 0-9.15-9.15","m22 6-3-3","M6.26 18.67 4 21","m2 2 20 20","M4 4 2 6"],"alarmclockplus":[["circle",{"cx":"12","cy":"13","r":"8"}],"M5 3 2 6","m22 6-3-3","M6.38 18.7 4 21","M17.64 18.67 20 21","M12 10v6","M9 13h6"],"alarmsmoke":["M11 21c0-2.5 2-2.5 2-5","M16 21c0-2.5 2-2.5 2-5","m19 8-.8 3a1.25 1.25 0 0 1-1.2 1H7a1.25 1.25 0 0 1-1.2-1L5 8","M21 3a1 1 0 0 1 1 1v2a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V4a1 1 0 0 1 1-1z","M6 21c0-2.5 2-2.5 2-5"],"album":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2","ry":"2"}],["polyline",{"points":"11 3 11 11 14 8 17 11 17 3"}]],"aligncenter":["M17 12H7","M19 18H5","M21 6H3"],"aligncenterhorizontal":["M2 12h20","M10 16v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-4","M10 8V4a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v4","M20 16v1a2 2 0 0 1-2 2h-2a2 2 0 0 1-2-2v-1","M14 8V7c0-1.1.9-2 2-2h2a2 2 0 0 1 2 2v1"],"aligncentervertical":["M12 2v20","M8 10H4a2 2 0 0 1-2-2V6c0-1.1.9-2 2-2h4","M16 10h4a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-4","M8 20H7a2 2 0 0 1-2-2v-2c0-1.1.9-2 2-2h1","M16 14h1a2 2 0 0 1 2 2v2a2 2 0 0 1-2 2h-1"],"alignendhorizontal":[["rect",{"width":"6","height":"16","x":"4","y":"2","rx":"2"}],["rect",{"width":"6","height":"9","x":"14","y":"9","rx":"2"}],"M22 22H2"],"alignendvertical":[["rect",{"width":"16","height":"6","x":"2","y":"4","rx":"2"}],["rect",{"width":"9","height":"6","x":"9","y":"14","rx":"2"}],"M22 22V2"],"alignhorizontaldistributecenter":[["rect",{"width":"6","height":"14","x":"4","y":"5","rx":"2"}],["rect",{"width":"6","height":"10","x":"14","y":"7","rx":"2"}],"M17 22v-5","M17 7V2","M7 22v-3","M7 5V2"],"alignhorizontaldistributeend":[["rect",{"width":"6","height":"14","x":"4","y":"5","rx":"2"}],["rect",{"width":"6","height":"10","x":"14","y":"7","rx":"2"}],"M10 2v20","M20 2v20"],"alignhorizontaldistributestart":[["rect",{"width":"6","height":"14","x":"4","y":"5","rx":"2"}],["rect",{"width":"6","height":"10","x":"14","y":"7","rx":"2"}],"M4 2v20","M14 2v20"],"alignhorizontaljustifycenter":[["rect",{"width":"6","height":"14","x":"2","y":"5","rx":"2"}],["rect",{"width":"6","height":"10","x":"16","y":"7","rx":"2"}],"M12 2v20"],"alignhorizontaljustifyend":[["rect",{"width":"6","height":"14","x":"2","y":"5","rx":"2"}],["rect",{"width":"6","height":"10","x":"12","y":"7","rx":"2"}],"M22 2v20"],"alignhorizontaljustifystart":[["rect",{"width":"6","height":"14","x":"6","y":"5","rx":"2"}],["rect",{"width":"6","height":"10","x":"16","y":"7","rx":"2"}],"M2 2v20"],"alignhorizontalspacearound":[["rect",{"width":"6","height":"10","x":"9","y":"7","rx":"2"}],"M4 22V2","M20 22V2"],"alignhorizontalspacebetween":[["rect",{"width":"6","height":"14","x":"3","y":"5","rx":"2"}],["rect",{"width":"6","height":"10","x":"15","y":"7","rx":"2"}],"M3 2v20","M21 2v20"],"alignjustify":["M3 12h18","M3 18h18","M3 6h18"],"alignleft":["M15 12H3","M17 18H3","M21 6H3"],"alignright":["M21 12H9","M21 18H7","M21 6H3"],"alignstarthorizontal":[["rect",{"width":"6","height":"16","x":"4","y":"6","rx":"2"}],["rect",{"width":"6","height":"9","x":"14","y":"6","rx":"2"}],"M22 2H2"],"alignstartvertical":[["rect",{"width":"9","height":"6","x":"6","y":"14","rx":"2"}],["rect",{"width":"16","height":"6","x":"6","y":"4","rx":"2"}],"M2 2v20"],"alignverticaldistributecenter":["M22 17h-3","M22 7h-5","M5 17H2","M7 7H2",["rect",{"x":"5","y":"14","width":"14","height":"6","rx":"2"}],["rect",{"x":"7","y":"4","width":"10","height":"6","rx":"2"}]],"alignverticaldistributeend":[["rect",{"width":"14","height":"6","x":"5","y":"14","rx":"2"}],["rect",{"width":"10","height":"6","x":"7","y":"4","rx":"2"}],"M2 20h20","M2 10h20"],"alignverticaldistributestart":[["rect",{"width":"14","height":"6","x":"5","y":"14","rx":"2"}],["rect",{"width":"10","height":"6","x":"7","y":"4","rx":"2"}],"M2 14h20","M2 4h20"],"alignverticaljustifycenter":[["rect",{"width":"14","height":"6","x":"5","y":"16","rx":"2"}],["rect",{"width":"10","height":"6","x":"7","y":"2","rx":"2"}],"M2 12h20"],"alignverticaljustifyend":[["rect",{"width":"14","height":"6","x":"5","y":"12","rx":"2"}],["rect",{"width":"10","height":"6","x":"7","y":"2","rx":"2"}],"M2 22h20"],"alignverticaljustifystart":[["rect",{"width":"14","height":"6","x":"5","y":"16","rx":"2"}],["rect",{"width":"10","height":"6","x":"7","y":"6","rx":"2"}],"M2 2h20"],"alignverticalspacearound":[["rect",{"width":"10","height":"6","x":"7","y":"9","rx":"2"}],"M22 20H2","M22 4H2"],"alignverticalspacebetween":[["rect",{"width":"14","height":"6","x":"5","y":"15","rx":"2"}],["rect",{"width":"10","height":"6","x":"7","y":"3","rx":"2"}],"M2 21h20","M2 3h20"],"ambulance":["M10 10H6","M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2","M19 18h2a1 1 0 0 0 1-1v-3.28a1 1 0 0 0-.684-.948l-1.923-.641a1 1 0 0 1-.578-.502l-1.539-3.076A1 1 0 0 0 16.382 8H14","M8 8v4","M9 18h6",["circle",{"cx":"17","cy":"18","r":"2"}],["circle",{"cx":"7","cy":"18","r":"2"}]],"ampersand":["M17.5 12c0 4.4-3.6 8-8 8A4.5 4.5 0 0 1 5 15.5c0-6 8-4 8-8.5a3 3 0 1 0-6 0c0 3 2.5 8.5 12 13","M16 12h3"],"ampersands":["M10 17c-5-3-7-7-7-9a2 2 0 0 1 4 0c0 2.5-5 2.5-5 6 0 1.7 1.3 3 3 3 2.8 0 5-2.2 5-5","M22 17c-5-3-7-7-7-9a2 2 0 0 1 4 0c0 2.5-5 2.5-5 6 0 1.7 1.3 3 3 3 2.8 0 5-2.2 5-5"],"amphora":["M10 2v5.632c0 .424-.272.795-.653.982A6 6 0 0 0 6 14c.006 4 3 7 5 8","M10 5H8a2 2 0 0 0 0 4h.68","M14 2v5.632c0 .424.272.795.652.982A6 6 0 0 1 18 14c0 4-3 7-5 8","M14 5h2a2 2 0 0 1 0 4h-.68","M18 22H6","M9 2h6"],"anchor":["M12 22V8","M5 12H2a10 10 0 0 0 20 0h-3",["circle",{"cx":"12","cy":"5","r":"3"}]],"angry":[["circle",{"cx":"12","cy":"12","r":"10"}],"M16 16s-1.5-2-4-2-4 2-4 2","M7.5 8 10 9","m14 9 2.5-1","M9 10h.01","M15 10h.01"],"annoyed":[["circle",{"cx":"12","cy":"12","r":"10"}],"M8 15h8","M8 9h2","M14 9h2"],"antenna":["M2 12 7 2","m7 12 5-10","m12 12 5-10","m17 12 5-10","M4.5 7h15","M12 16v6"],"anvil":["M7 10H6a4 4 0 0 1-4-4 1 1 0 0 1 1-1h4","M7 5a1 1 0 0 1 1-1h13a1 1 0 0 1 1 1 7 7 0 0 1-7 7H8a1 1 0 0 1-1-1z","M9 12v5","M15 12v5","M5 20a3 3 0 0 1 3-3h8a3 3 0 0 1 3 3 1 1 0 0 1-1 1H6a1 1 0 0 1-1-1"],"aperture":[["circle",{"cx":"12","cy":"12","r":"10"}],"m14.31 8 5.74 9.94","M9.69 8h11.48","m7.38 12 5.74-9.94","M9.69 16 3.95 6.06","M14.31 16H2.83","m16.62 12-5.74 9.94"],"appwindow":[["rect",{"x":"2","y":"4","width":"20","height":"16","rx":"2"}],"M10 4v4","M2 8h20","M6 4v4"],"appwindowmac":[["rect",{"width":"20","height":"16","x":"2","y":"4","rx":"2"}],"M6 8h.01","M10 8h.01","M14 8h.01"],"apple":["M12 20.94c1.5 0 2.75 1.06 4 1.06 3 0 6-8 6-12.22A4.91 4.91 0 0 0 17 5c-2.22 0-4 1.44-5 2-1-.56-2.78-2-5-2a4.9 4.9 0 0 0-5 4.78C2 14 5 22 8 22c1.25 0 2.5-1.06 4-1.06Z","M10 2c1 .5 2 2 2 5"],"archive":[["rect",{"width":"20","height":"5","x":"2","y":"3","rx":"1"}],"M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8","M10 12h4"],"archiverestore":[["rect",{"width":"20","height":"5","x":"2","y":"3","rx":"1"}],"M4 8v11a2 2 0 0 0 2 2h2","M20 8v11a2 2 0 0 1-2 2h-2","m9 15 3-3 3 3","M12 12v9"],"archivex":[["rect",{"width":"20","height":"5","x":"2","y":"3","rx":"1"}],"M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8","m9.5 17 5-5","m9.5 12 5 5"],"armchair":["M19 9V6a2 2 0 0 0-2-2H7a2 2 0 0 0-2 2v3","M3 16a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5a2 2 0 0 0-4 0v1.5a.5.5 0 0 1-.5.5h-9a.5.5 0 0 1-.5-.5V11a2 2 0 0 0-4 0z","M5 18v2","M19 18v2"],"arrowbigdown":["M15 6v6h4l-7 7-7-7h4V6h6z"],"arrowbigdowndash":["M15 5H9","M15 9v3h4l-7 7-7-7h4V9z"],"arrowbigleft":["M18 15h-6v4l-7-7 7-7v4h6v6z"],"arrowbigleftdash":["M19 15V9","M15 15h-3v4l-7-7 7-7v4h3v6z"],"arrowbigright":["M6 9h6V5l7 7-7 7v-4H6V9z"],"arrowbigrightdash":["M5 9v6","M9 9h3V5l7 7-7 7v-4H9V9z"],"arrowbigup":["M9 18v-6H5l7-7 7 7h-4v6H9z"],"arrowbigupdash":["M9 19h6","M9 15v-3H5l7-7 7 7h-4v3H9z"],"arrowdown":["M12 5v14","m19 12-7 7-7-7"],"arrowdown01":["m3 16 4 4 4-4","M7 20V4",["rect",{"x":"15","y":"4","width":"4","height":"6","ry":"2"}],"M17 20v-6h-2","M15 20h4"],"arrowdown10":["m3 16 4 4 4-4","M7 20V4","M17 10V4h-2","M15 10h4",["rect",{"x":"15","y":"14","width":"4","height":"6","ry":"2"}]],"arrowdownaz":["m3 16 4 4 4-4","M7 20V4","M20 8h-5","M15 10V6.5a2.5 2.5 0 0 1 5 0V10","M15 14h5l-5 6h5"],"arrowdownfromline":["M19 3H5","M12 21V7","m6 15 6 6 6-6"],"arrowdownleft":["M17 7 7 17","M17 17H7V7"],"arrowdownnarrowwide":["m3 16 4 4 4-4","M7 20V4","M11 4h4","M11 8h7","M11 12h10"],"arrowdownright":["m7 7 10 10","M17 7v10H7"],"arrowdowntodot":["M12 2v14","m19 9-7 7-7-7",["circle",{"cx":"12","cy":"21","r":"1"}]],"arrowdowntoline":["M12 17V3","m6 11 6 6 6-6","M19 21H5"],"arrowdownup":["m3 16 4 4 4-4","M7 20V4","m21 8-4-4-4 4","M17 4v16"],"arrowdownwidenarrow":["m3 16 4 4 4-4","M7 20V4","M11 4h10","M11 8h7","M11 12h4"],"arrowdownza":["m3 16 4 4 4-4","M7 4v16","M15 4h5l-5 6h5","M15 20v-3.5a2.5 2.5 0 0 1 5 0V20","M20 18h-5"],"arrowleft":["m12 19-7-7 7-7","M19 12H5"],"arrowleftfromline":["m9 6-6 6 6 6","M3 12h14","M21 19V5"],"arrowleftright":["M8 3 4 7l4 4","M4 7h16","m16 21 4-4-4-4","M20 17H4"],"arrowlefttoline":["M3 19V5","m13 6-6 6 6 6","M7 12h14"],"arrowright":["M5 12h14","m12 5 7 7-7 7"],"arrowrightfromline":["M3 5v14","M21 12H7","m15 18 6-6-6-6"],"arrowrightleft":["m16 3 4 4-4 4","M20 7H4","m8 21-4-4 4-4","M4 17h16"],"arrowrighttoline":["M17 12H3","m11 18 6-6-6-6","M21 5v14"],"arrowup":["m5 12 7-7 7 7","M12 19V5"],"arrowup01":["m3 8 4-4 4 4","M7 4v16",["rect",{"x":"15","y":"4","width":"4","height":"6","ry":"2"}],"M17 20v-6h-2","M15 20h4"],"arrowup10":["m3 8 4-4 4 4","M7 4v16","M17 10V4h-2","M15 10h4",["rect",{"x":"15","y":"14","width":"4","height":"6","ry":"2"}]],"arrowupaz":["m3 8 4-4 4 4","M7 4v16","M20 8h-5","M15 10V6.5a2.5 2.5 0 0 1 5 0V10","M15 14h5l-5 6h5"],"arrowupdown":["m21 16-4 4-4-4","M17 20V4","m3 8 4-4 4 4","M7 4v16"],"arrowupfromdot":["m5 9 7-7 7 7","M12 16V2",["circle",{"cx":"12","cy":"21","r":"1"}]],"arrowupfromline":["m18 9-6-6-6 6","M12 3v14","M5 21h14"],"arrowupleft":["M7 17V7h10","M17 17 7 7"],"arrowupnarrowwide":["m3 8 4-4 4 4","M7 4v16","M11 12h4","M11 16h7","M11 20h10"],"arrowupright":["M7 7h10v10","M7 17 17 7"],"arrowuptoline":["M5 3h14","m18 13-6-6-6 6","M12 7v14"],"arrowupwidenarrow":["m3 8 4-4 4 4","M7 4v16","M11 12h10","M11 16h7","M11 20h4"],"arrowupza":["m3 8 4-4 4 4","M7 4v16","M15 4h5l-5 6h5","M15 20v-3.5a2.5 2.5 0 0 1 5 0V20","M20 18h-5"],"arrowsupfromline":["m4 6 3-3 3 3","M7 17V3","m14 6 3-3 3 3","M17 17V3","M4 21h16"],"asterisk":["M12 6v12","M17.196 9 6.804 15","m6.804 9 10.392 6"],"atsign":[["circle",{"cx":"12","cy":"12","r":"4"}],"M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"],"atom":[["circle",{"cx":"12","cy":"12","r":"1"}],"M20.2 20.2c2.04-2.03.02-7.36-4.5-11.9-4.54-4.52-9.87-6.54-11.9-4.5-2.04 2.03-.02 7.36 4.5 11.9 4.54 4.52 9.87 6.54 11.9 4.5Z","M15.7 15.7c4.52-4.54 6.54-9.87 4.5-11.9-2.03-2.04-7.36-.02-11.9 4.5-4.52 4.54-6.54 9.87-4.5 11.9 2.03 2.04 7.36.02 11.9-4.5Z"],"audiolines":["M2 10v3","M6 6v11","M10 3v18","M14 8v7","M18 5v13","M22 10v3"],"audiowaveform":["M2 13a2 2 0 0 0 2-2V7a2 2 0 0 1 4 0v13a2 2 0 0 0 4 0V4a2 2 0 0 1 4 0v13a2 2 0 0 0 4 0v-4a2 2 0 0 1 2-2"],"award":["m15.477 12.89 1.515 8.526a.5.5 0 0 1-.81.47l-3.58-2.687a1 1 0 0 0-1.197 0l-3.586 2.686a.5.5 0 0 1-.81-.469l1.514-8.526",["circle",{"cx":"12","cy":"8","r":"6"}]],"axe":["m14 12-8.5 8.5a2.12 2.12 0 1 1-3-3L11 9","M15 13 9 7l4-4 6 6h3a8 8 0 0 1-7 7z"],"axis3d":["M4 4v16h16","m4 20 7-7"],"baby":["M9 12h.01","M15 12h.01","M10 16c.5.3 1.2.5 2 .5s1.5-.2 2-.5","M19 6.3a9 9 0 0 1 1.8 3.9 2 2 0 0 1 0 3.6 9 9 0 0 1-17.6 0 2 2 0 0 1 0-3.6A9 9 0 0 1 12 3c2 0 3.5 1.1 3.5 2.5s-.9 2.5-2 2.5c-.8 0-1.5-.4-1.5-1"],"backpack":["M4 10a4 4 0 0 1 4-4h8a4 4 0 0 1 4 4v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z","M8 10h8","M8 18h8","M8 22v-6a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v6","M9 6V4a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2"],"badge":["M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z"],"badgealert":["M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z",["line",{"x1":"12","x2":"12","y1":"8","y2":"12"}],["line",{"x1":"12","x2":"12.01","y1":"16","y2":"16"}]],"badgecent":["M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z","M12 7v10","M15.4 10a4 4 0 1 0 0 4"],"badgecheck":["M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z","m9 12 2 2 4-4"],"badgedollarsign":["M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z","M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8","M12 18V6"],"badgeeuro":["M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z","M7 12h5","M15 9.4a4 4 0 1 0 0 5.2"],"badgehelp":["M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z","M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3",["line",{"x1":"12","x2":"12.01","y1":"17","y2":"17"}]],"badgeindianrupee":["M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z","M8 8h8","M8 12h8","m13 17-5-1h1a4 4 0 0 0 0-8"],"badgeinfo":["M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z",["line",{"x1":"12","x2":"12","y1":"16","y2":"12"}],["line",{"x1":"12","x2":"12.01","y1":"8","y2":"8"}]],"badgejapaneseyen":["M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z","m9 8 3 3v7","m12 11 3-3","M9 12h6","M9 16h6"],"badgeminus":["M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z",["line",{"x1":"8","x2":"16","y1":"12","y2":"12"}]],"badgepercent":["M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z","m15 9-6 6","M9 9h.01","M15 15h.01"],"badgeplus":["M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z",["line",{"x1":"12","x2":"12","y1":"8","y2":"16"}],["line",{"x1":"8","x2":"16","y1":"12","y2":"12"}]],"badgepoundsterling":["M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z","M8 12h4","M10 16V9.5a2.5 2.5 0 0 1 5 0","M8 16h7"],"badgerussianruble":["M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z","M9 16h5","M9 12h5a2 2 0 1 0 0-4h-3v9"],"badgeswissfranc":["M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z","M11 17V8h4","M11 12h3","M9 16h4"],"badgex":["M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z",["line",{"x1":"15","x2":"9","y1":"9","y2":"15"}],["line",{"x1":"9","x2":"15","y1":"9","y2":"15"}]],"baggageclaim":["M22 18H6a2 2 0 0 1-2-2V7a2 2 0 0 0-2-2","M17 14V4a2 2 0 0 0-2-2h-1a2 2 0 0 0-2 2v10",["rect",{"width":"13","height":"8","x":"8","y":"6","rx":"1"}],["circle",{"cx":"18","cy":"20","r":"2"}],["circle",{"cx":"9","cy":"20","r":"2"}]],"ban":[["circle",{"cx":"12","cy":"12","r":"10"}],"m4.9 4.9 14.2 14.2"],"banana":["M4 13c3.5-2 8-2 10 2a5.5 5.5 0 0 1 8 5","M5.15 17.89c5.52-1.52 8.65-6.89 7-12C11.55 4 11.5 2 13 2c3.22 0 5 5.5 5 8 0 6.5-4.2 12-10.49 12C5.11 22 2 22 2 20c0-1.5 1.14-1.55 3.15-2.11Z"],"bandage":["M10 10.01h.01","M10 14.01h.01","M14 10.01h.01","M14 14.01h.01","M18 6v11.5","M6 6v12",["rect",{"x":"2","y":"6","width":"20","height":"12","rx":"2"}]],"banknote":[["rect",{"width":"20","height":"12","x":"2","y":"6","rx":"2"}],["circle",{"cx":"12","cy":"12","r":"2"}],"M6 12h.01M18 12h.01"],"barcode":["M3 5v14","M8 5v14","M12 5v14","M17 5v14","M21 5v14"],"baseline":["M4 20h16","m6 16 6-12 6 12","M8 12h8"],"bath":["M10 4 8 6","M17 19v2","M2 12h20","M7 19v2","M9 5 7.621 3.621A2.121 2.121 0 0 0 4 5v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5"],"battery":[["rect",{"width":"16","height":"10","x":"2","y":"7","rx":"2","ry":"2"}],["line",{"x1":"22","x2":"22","y1":"11","y2":"13"}]],"batterycharging":["M15 7h1a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2h-2","M6 7H4a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h1","m11 7-3 5h4l-3 5",["line",{"x1":"22","x2":"22","y1":"11","y2":"13"}]],"batteryfull":[["rect",{"width":"16","height":"10","x":"2","y":"7","rx":"2","ry":"2"}],["line",{"x1":"22","x2":"22","y1":"11","y2":"13"}],["line",{"x1":"6","x2":"6","y1":"11","y2":"13"}],["line",{"x1":"10","x2":"10","y1":"11","y2":"13"}],["line",{"x1":"14","x2":"14","y1":"11","y2":"13"}]],"batterylow":[["rect",{"width":"16","height":"10","x":"2","y":"7","rx":"2","ry":"2"}],["line",{"x1":"22","x2":"22","y1":"11","y2":"13"}],["line",{"x1":"6","x2":"6","y1":"11","y2":"13"}]],"batterymedium":[["rect",{"width":"16","height":"10","x":"2","y":"7","rx":"2","ry":"2"}],["line",{"x1":"22","x2":"22","y1":"11","y2":"13"}],["line",{"x1":"6","x2":"6","y1":"11","y2":"13"}],["line",{"x1":"10","x2":"10","y1":"11","y2":"13"}]],"batterywarning":["M10 17h.01","M10 7v6","M14 7h2a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2h-2","M22 11v2","M6 7H4a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2"],"beaker":["M4.5 3h15","M6 3v16a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V3","M6 14h12"],"bean":["M10.165 6.598C9.954 7.478 9.64 8.36 9 9c-.64.64-1.521.954-2.402 1.165A6 6 0 0 0 8 22c7.732 0 14-6.268 14-14a6 6 0 0 0-11.835-1.402Z","M5.341 10.62a4 4 0 1 0 5.279-5.28"],"beanoff":["M9 9c-.64.64-1.521.954-2.402 1.165A6 6 0 0 0 8 22a13.96 13.96 0 0 0 9.9-4.1","M10.75 5.093A6 6 0 0 1 22 8c0 2.411-.61 4.68-1.683 6.66","M5.341 10.62a4 4 0 0 0 6.487 1.208M10.62 5.341a4.015 4.015 0 0 1 2.039 2.04",["line",{"x1":"2","x2":"22","y1":"2","y2":"22"}]],"bed":["M2 4v16","M2 8h18a2 2 0 0 1 2 2v10","M2 17h20","M6 8v9"],"beddouble":["M2 20v-8a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v8","M4 10V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v4","M12 4v6","M2 18h20"],"bedsingle":["M3 20v-8a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v8","M5 10V6a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v4","M3 18h18"],"beef":[["circle",{"cx":"12.5","cy":"8.5","r":"2.5"}],"M12.5 2a6.5 6.5 0 0 0-6.22 4.6c-1.1 3.13-.78 3.9-3.18 6.08A3 3 0 0 0 5 18c4 0 8.4-1.8 11.4-4.3A6.5 6.5 0 0 0 12.5 2Z","m18.5 6 2.19 4.5a6.48 6.48 0 0 1 .31 2 6.49 6.49 0 0 1-2.6 5.2C15.4 20.2 11 22 7 22a3 3 0 0 1-2.68-1.66L2.4 16.5"],"beer":["M17 11h1a3 3 0 0 1 0 6h-1","M9 12v6","M13 12v6","M14 7.5c-1 0-1.44.5-3 .5s-2-.5-3-.5-1.72.5-2.5.5a2.5 2.5 0 0 1 0-5c.78 0 1.57.5 2.5.5S9.44 2 11 2s2 1.5 3 1.5 1.72-.5 2.5-.5a2.5 2.5 0 0 1 0 5c-.78 0-1.5-.5-2.5-.5Z","M5 8v12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V8"],"beeroff":["M13 13v5","M17 11.47V8","M17 11h1a3 3 0 0 1 2.745 4.211","m2 2 20 20","M5 8v12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2v-3","M7.536 7.535C6.766 7.649 6.154 8 5.5 8a2.5 2.5 0 0 1-1.768-4.268","M8.727 3.204C9.306 2.767 9.885 2 11 2c1.56 0 2 1.5 3 1.5s1.72-.5 2.5-.5a1 1 0 1 1 0 5c-.78 0-1.5-.5-2.5-.5a3.149 3.149 0 0 0-.842.12","M9 14.6V18"],"bell":["M10.268 21a2 2 0 0 0 3.464 0","M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326"],"belldot":["M10.268 21a2 2 0 0 0 3.464 0","M13.916 2.314A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.74 7.327A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673 9 9 0 0 1-.585-.665",["circle",{"cx":"18","cy":"8","r":"3"}]],"bellelectric":["M18.8 4A6.3 8.7 0 0 1 20 9","M9 9h.01",["circle",{"cx":"9","cy":"9","r":"7"}],["rect",{"width":"10","height":"6","x":"4","y":"16","rx":"2"}],"M14 19c3 0 4.6-1.6 4.6-1.6",["circle",{"cx":"20","cy":"16","r":"2"}]],"bellminus":["M10.268 21a2 2 0 0 0 3.464 0","M15 8h6","M16.243 3.757A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673A9.4 9.4 0 0 1 18.667 12"],"belloff":["M10.268 21a2 2 0 0 0 3.464 0","M17 17H4a1 1 0 0 1-.74-1.673C4.59 13.956 6 12.499 6 8a6 6 0 0 1 .258-1.742","m2 2 20 20","M8.668 3.01A6 6 0 0 1 18 8c0 2.687.77 4.653 1.707 6.05"],"bellplus":["M10.268 21a2 2 0 0 0 3.464 0","M15 8h6","M18 5v6","M20.002 14.464a9 9 0 0 0 .738.863A1 1 0 0 1 20 17H4a1 1 0 0 1-.74-1.673C4.59 13.956 6 12.499 6 8a6 6 0 0 1 8.75-5.332"],"bellring":["M10.268 21a2 2 0 0 0 3.464 0","M22 8c0-2.3-.8-4.3-2-6","M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326","M4 2C2.8 3.7 2 5.7 2 8"],"betweenhorizontalend":[["rect",{"width":"13","height":"7","x":"3","y":"3","rx":"1"}],"m22 15-3-3 3-3",["rect",{"width":"13","height":"7","x":"3","y":"14","rx":"1"}]],"betweenhorizontalstart":[["rect",{"width":"13","height":"7","x":"8","y":"3","rx":"1"}],"m2 9 3 3-3 3",["rect",{"width":"13","height":"7","x":"8","y":"14","rx":"1"}]],"betweenverticalend":[["rect",{"width":"7","height":"13","x":"3","y":"3","rx":"1"}],"m9 22 3-3 3 3",["rect",{"width":"7","height":"13","x":"14","y":"3","rx":"1"}]],"betweenverticalstart":[["rect",{"width":"7","height":"13","x":"3","y":"8","rx":"1"}],"m15 2-3 3-3-3",["rect",{"width":"7","height":"13","x":"14","y":"8","rx":"1"}]],"bicepsflexed":["M12.409 13.017A5 5 0 0 1 22 15c0 3.866-4 7-9 7-4.077 0-8.153-.82-10.371-2.462-.426-.316-.631-.832-.62-1.362C2.118 12.723 2.627 2 10 2a3 3 0 0 1 3 3 2 2 0 0 1-2 2c-1.105 0-1.64-.444-2-1","M15 14a5 5 0 0 0-7.584 2","M9.964 6.825C8.019 7.977 9.5 13 8 15"],"bike":[["circle",{"cx":"18.5","cy":"17.5","r":"3.5"}],["circle",{"cx":"5.5","cy":"17.5","r":"3.5"}],["circle",{"cx":"15","cy":"5","r":"1"}],"M12 17.5V14l-3-3 4-3 2 3h2"],"binary":[["rect",{"x":"14","y":"14","width":"4","height":"6","rx":"2"}],["rect",{"x":"6","y":"4","width":"4","height":"6","rx":"2"}],"M6 20h4","M14 10h4","M6 14h2v6","M14 4h2v6"],"binoculars":["M10 10h4","M19 7V4a1 1 0 0 0-1-1h-2a1 1 0 0 0-1 1v3","M20 21a2 2 0 0 0 2-2v-3.851c0-1.39-2-2.962-2-4.829V8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v11a2 2 0 0 0 2 2z","M 22 16 L 2 16","M4 21a2 2 0 0 1-2-2v-3.851c0-1.39 2-2.962 2-4.829V8a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v11a2 2 0 0 1-2 2z","M9 7V4a1 1 0 0 0-1-1H6a1 1 0 0 0-1 1v3"],"biohazard":[["circle",{"cx":"12","cy":"11.9","r":"2"}],"M6.7 3.4c-.9 2.5 0 5.2 2.2 6.7C6.5 9 3.7 9.6 2 11.6","m8.9 10.1 1.4.8","M17.3 3.4c.9 2.5 0 5.2-2.2 6.7 2.4-1.2 5.2-.6 6.9 1.5","m15.1 10.1-1.4.8","M16.7 20.8c-2.6-.4-4.6-2.6-4.7-5.3-.2 2.6-2.1 4.8-4.7 5.2","M12 13.9v1.6","M13.5 5.4c-1-.2-2-.2-3 0","M17 16.4c.7-.7 1.2-1.6 1.5-2.5","M5.5 13.9c.3.9.8 1.8 1.5 2.5"],"bird":["M16 7h.01","M3.4 18H12a8 8 0 0 0 8-8V7a4 4 0 0 0-7.28-2.3L2 20","m20 7 2 .5-2 .5","M10 18v3","M14 17.75V21","M7 18a6 6 0 0 0 3.84-10.61"],"bitcoin":["M11.767 19.089c4.924.868 6.14-6.025 1.216-6.894m-1.216 6.894L5.86 18.047m5.908 1.042-.347 1.97m1.563-8.864c4.924.869 6.14-6.025 1.215-6.893m-1.215 6.893-3.94-.694m5.155-6.2L8.29 4.26m5.908 1.042.348-1.97M7.48 20.364l3.126-17.727"],"blend":[["circle",{"cx":"9","cy":"9","r":"7"}],["circle",{"cx":"15","cy":"15","r":"7"}]],"blinds":["M3 3h18","M20 7H8","M20 11H8","M10 19h10","M8 15h12","M4 3v14",["circle",{"cx":"4","cy":"19","r":"2"}]],"blocks":[["rect",{"width":"7","height":"7","x":"14","y":"3","rx":"1"}],"M10 21V8a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-5a1 1 0 0 0-1-1H3"],"bluetooth":["m7 7 10 10-5 5V2l5 5L7 17"],"bluetoothconnected":["m7 7 10 10-5 5V2l5 5L7 17",["line",{"x1":"18","x2":"21","y1":"12","y2":"12"}],["line",{"x1":"3","x2":"6","y1":"12","y2":"12"}]],"bluetoothoff":["m17 17-5 5V12l-5 5","m2 2 20 20","M14.5 9.5 17 7l-5-5v4.5"],"bluetoothsearching":["m7 7 10 10-5 5V2l5 5L7 17","M20.83 14.83a4 4 0 0 0 0-5.66","M18 12h.01"],"bold":["M6 12h9a4 4 0 0 1 0 8H7a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h7a4 4 0 0 1 0 8"],"bolt":["M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z",["circle",{"cx":"12","cy":"12","r":"4"}]],"bomb":[["circle",{"cx":"11","cy":"13","r":"9"}],"M14.35 4.65 16.3 2.7a2.41 2.41 0 0 1 3.4 0l1.6 1.6a2.4 2.4 0 0 1 0 3.4l-1.95 1.95","m22 2-1.5 1.5"],"bone":["M17 10c.7-.7 1.69 0 2.5 0a2.5 2.5 0 1 0 0-5 .5.5 0 0 1-.5-.5 2.5 2.5 0 1 0-5 0c0 .81.7 1.8 0 2.5l-7 7c-.7.7-1.69 0-2.5 0a2.5 2.5 0 0 0 0 5c.28 0 .5.22.5.5a2.5 2.5 0 1 0 5 0c0-.81-.7-1.8 0-2.5Z"],"book":["M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20"],"booka":["M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20","m8 13 4-7 4 7","M9.1 11h5.7"],"bookaudio":["M12 6v7","M16 8v3","M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20","M8 8v3"],"bookcheck":["M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20","m9 9.5 2 2 4-4"],"bookcopy":["M2 16V4a2 2 0 0 1 2-2h11","M22 18H11a2 2 0 1 0 0 4h10.5a.5.5 0 0 0 .5-.5v-15a.5.5 0 0 0-.5-.5H11a2 2 0 0 0-2 2v12","M5 14H4a2 2 0 1 0 0 4h1"],"bookdashed":["M12 17h1.5","M12 22h1.5","M12 2h1.5","M17.5 22H19a1 1 0 0 0 1-1","M17.5 2H19a1 1 0 0 1 1 1v1.5","M20 14v3h-2.5","M20 8.5V10","M4 10V8.5","M4 19.5V14","M4 4.5A2.5 2.5 0 0 1 6.5 2H8","M8 22H6.5a1 1 0 0 1 0-5H8"],"bookdown":["M12 13V7","M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20","m9 10 3 3 3-3"],"bookheadphones":["M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20","M8 12v-2a4 4 0 0 1 8 0v2",["circle",{"cx":"15","cy":"12","r":"1"}],["circle",{"cx":"9","cy":"12","r":"1"}]],"bookheart":["M16 8.2A2.22 2.22 0 0 0 13.8 6c-.8 0-1.4.3-1.8.9-.4-.6-1-.9-1.8-.9A2.22 2.22 0 0 0 8 8.2c0 .6.3 1.2.7 1.6A226.652 226.652 0 0 0 12 13a404 404 0 0 0 3.3-3.1 2.413 2.413 0 0 0 .7-1.7","M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20"],"bookimage":["m20 13.7-2.1-2.1a2 2 0 0 0-2.8 0L9.7 17","M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20",["circle",{"cx":"10","cy":"8","r":"2"}]],"bookkey":["m19 3 1 1","m20 2-4.5 4.5","M20 8v13a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20","M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H14",["circle",{"cx":"14","cy":"8","r":"2"}]],"booklock":["M18 6V4a2 2 0 1 0-4 0v2","M20 15v6a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20","M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H10",["rect",{"x":"12","y":"6","width":"8","height":"5","rx":"1"}]],"bookmarked":["M10 2v8l3-3 3 3V2","M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20"],"bookminus":["M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20","M9 10h6"],"bookopen":["M12 7v14","M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"],"bookopencheck":["M12 21V7","m16 12 2 2 4-4","M22 6V4a1 1 0 0 0-1-1h-5a4 4 0 0 0-4 4 4 4 0 0 0-4-4H3a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h6a3 3 0 0 1 3 3 3 3 0 0 1 3-3h6a1 1 0 0 0 1-1v-1.3"],"bookopentext":["M12 7v14","M16 12h2","M16 8h2","M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z","M6 12h2","M6 8h2"],"bookplus":["M12 7v6","M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20","M9 10h6"],"booktext":["M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20","M8 11h8","M8 7h6"],"booktype":["M10 13h4","M12 6v7","M16 8V6H8v2","M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20"],"bookup":["M12 13V7","M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20","m9 10 3-3 3 3"],"bookup2":["M12 13V7","M18 2h1a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20","M4 19.5v-15A2.5 2.5 0 0 1 6.5 2","m9 10 3-3 3 3","m9 5 3-3 3 3"],"bookuser":["M15 13a3 3 0 1 0-6 0","M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20",["circle",{"cx":"12","cy":"8","r":"2"}]],"bookx":["m14.5 7-5 5","M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20","m9.5 7 5 5"],"bookmark":["m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"],"bookmarkcheck":["m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2Z","m9 10 2 2 4-4"],"bookmarkminus":["m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z",["line",{"x1":"15","x2":"9","y1":"10","y2":"10"}]],"bookmarkplus":["m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z",["line",{"x1":"12","x2":"12","y1":"7","y2":"13"}],["line",{"x1":"15","x2":"9","y1":"10","y2":"10"}]],"bookmarkx":["m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2Z","m14.5 7.5-5 5","m9.5 7.5 5 5"],"boombox":["M4 9V5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v4","M8 8v1","M12 8v1","M16 8v1",["rect",{"width":"20","height":"12","x":"2","y":"9","rx":"2"}],["circle",{"cx":"8","cy":"15","r":"2"}],["circle",{"cx":"16","cy":"15","r":"2"}]],"bot":["M12 8V4H8",["rect",{"width":"16","height":"12","x":"4","y":"8","rx":"2"}],"M2 14h2","M20 14h2","M15 13v2","M9 13v2"],"botmessagesquare":["M12 6V2H8","m8 18-4 4V8a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2Z","M2 12h2","M9 11v2","M15 11v2","M20 12h2"],"botoff":["M13.67 8H18a2 2 0 0 1 2 2v4.33","M2 14h2","M20 14h2","M22 22 2 2","M8 8H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h12a2 2 0 0 0 1.414-.586","M9 13v2","M9.67 4H12v2.33"],"box":["M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z","m3.3 7 8.7 5 8.7-5","M12 22V12"],"boxes":["M2.97 12.92A2 2 0 0 0 2 14.63v3.24a2 2 0 0 0 .97 1.71l3 1.8a2 2 0 0 0 2.06 0L12 19v-5.5l-5-3-4.03 2.42Z","m7 16.5-4.74-2.85","m7 16.5 5-3","M7 16.5v5.17","M12 13.5V19l3.97 2.38a2 2 0 0 0 2.06 0l3-1.8a2 2 0 0 0 .97-1.71v-3.24a2 2 0 0 0-.97-1.71L17 10.5l-5 3Z","m17 16.5-5-3","m17 16.5 4.74-2.85","M17 16.5v5.17","M7.97 4.42A2 2 0 0 0 7 6.13v4.37l5 3 5-3V6.13a2 2 0 0 0-.97-1.71l-3-1.8a2 2 0 0 0-2.06 0l-3 1.8Z","M12 8 7.26 5.15","m12 8 4.74-2.85","M12 13.5V8"],"braces":["M8 3H7a2 2 0 0 0-2 2v5a2 2 0 0 1-2 2 2 2 0 0 1 2 2v5c0 1.1.9 2 2 2h1","M16 21h1a2 2 0 0 0 2-2v-5c0-1.1.9-2 2-2a2 2 0 0 1-2-2V5a2 2 0 0 0-2-2h-1"],"brackets":["M16 3h3v18h-3","M8 21H5V3h3"],"brain":["M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z","M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z","M15 13a4.5 4.5 0 0 1-3-4 4.5 4.5 0 0 1-3 4","M17.599 6.5a3 3 0 0 0 .399-1.375","M6.003 5.125A3 3 0 0 0 6.401 6.5","M3.477 10.896a4 4 0 0 1 .585-.396","M19.938 10.5a4 4 0 0 1 .585.396","M6 18a4 4 0 0 1-1.967-.516","M19.967 17.484A4 4 0 0 1 18 18"],"braincircuit":["M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z","M9 13a4.5 4.5 0 0 0 3-4","M6.003 5.125A3 3 0 0 0 6.401 6.5","M3.477 10.896a4 4 0 0 1 .585-.396","M6 18a4 4 0 0 1-1.967-.516","M12 13h4","M12 18h6a2 2 0 0 1 2 2v1","M12 8h8","M16 8V5a2 2 0 0 1 2-2",["circle",{"cx":"16","cy":"13","r":".5"}],["circle",{"cx":"18","cy":"3","r":".5"}],["circle",{"cx":"20","cy":"21","r":".5"}],["circle",{"cx":"20","cy":"8","r":".5"}]],"braincog":["M12 5a3 3 0 1 0-5.997.142 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588 4 4 0 0 0 7.636 2.106 3.2 3.2 0 0 0 .164-.546c.028-.13.306-.13.335 0a3.2 3.2 0 0 0 .163.546 4 4 0 0 0 7.636-2.106 4 4 0 0 0 .556-6.588 4 4 0 0 0-2.526-5.77A3 3 0 1 0 12 5","M17.599 6.5a3 3 0 0 0 .399-1.375","M6.003 5.125A3 3 0 0 0 6.401 6.5","M3.477 10.896a4 4 0 0 1 .585-.396","M19.938 10.5a4 4 0 0 1 .585.396","M6 18a4 4 0 0 1-1.967-.516","M19.967 17.484A4 4 0 0 1 18 18",["circle",{"cx":"12","cy":"12","r":"3"}],"m15.7 10.4-.9.4","m9.2 13.2-.9.4","m13.6 15.7-.4-.9","m10.8 9.2-.4-.9","m15.7 13.5-.9-.4","m9.2 10.9-.9-.4","m10.5 15.7.4-.9","m13.1 9.2.4-.9"],"brickwall":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M12 9v6","M16 15v6","M16 3v6","M3 15h18","M3 9h18","M8 15v6","M8 3v6"],"briefcase":["M16 20V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16",["rect",{"width":"20","height":"14","x":"2","y":"6","rx":"2"}]],"briefcasebusiness":["M12 12h.01","M16 6V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2","M22 13a18.15 18.15 0 0 1-20 0",["rect",{"width":"20","height":"14","x":"2","y":"6","rx":"2"}]],"briefcaseconveyorbelt":["M10 20v2","M14 20v2","M18 20v2","M21 20H3","M6 20v2","M8 16V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v12",["rect",{"x":"4","y":"6","width":"16","height":"10","rx":"2"}]],"briefcasemedical":["M12 11v4","M14 13h-4","M16 6V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2","M18 6v14","M6 6v14",["rect",{"width":"20","height":"14","x":"2","y":"6","rx":"2"}]],"bringtofront":[["rect",{"x":"8","y":"8","width":"8","height":"8","rx":"2"}],"M4 10a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2","M14 20a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2v-4a2 2 0 0 0-2-2"],"brush":["m9.06 11.9 8.07-8.06a2.85 2.85 0 1 1 4.03 4.03l-8.06 8.08","M7.07 14.94c-1.66 0-3 1.35-3 3.02 0 1.33-2.5 1.52-2 2.02 1.08 1.1 2.49 2.02 4 2.02 2.2 0 4-1.8 4-4.04a3.01 3.01 0 0 0-3-3.02z"],"bug":["m8 2 1.88 1.88","M14.12 3.88 16 2","M9 7.13v-1a3.003 3.003 0 1 1 6 0v1","M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6","M12 20v-9","M6.53 9C4.6 8.8 3 7.1 3 5","M6 13H2","M3 21c0-2.1 1.7-3.9 3.8-4","M20.97 5c0 2.1-1.6 3.8-3.5 4","M22 13h-4","M17.2 17c2.1.1 3.8 1.9 3.8 4"],"bugoff":["M15 7.13V6a3 3 0 0 0-5.14-2.1L8 2","M14.12 3.88 16 2","M22 13h-4v-2a4 4 0 0 0-4-4h-1.3","M20.97 5c0 2.1-1.6 3.8-3.5 4","m2 2 20 20","M7.7 7.7A4 4 0 0 0 6 11v3a6 6 0 0 0 11.13 3.13","M12 20v-8","M6 13H2","M3 21c0-2.1 1.7-3.9 3.8-4"],"bugplay":["M12.765 21.522a.5.5 0 0 1-.765-.424v-8.196a.5.5 0 0 1 .765-.424l5.878 3.674a1 1 0 0 1 0 1.696z","M14.12 3.88 16 2","M18 11a4 4 0 0 0-4-4h-4a4 4 0 0 0-4 4v3a6.1 6.1 0 0 0 2 4.5","M20.97 5c0 2.1-1.6 3.8-3.5 4","M3 21c0-2.1 1.7-3.9 3.8-4","M6 13H2","M6.53 9C4.6 8.8 3 7.1 3 5","m8 2 1.88 1.88","M9 7.13v-1a3.003 3.003 0 1 1 6 0v1"],"building":[["rect",{"width":"16","height":"20","x":"4","y":"2","rx":"2","ry":"2"}],"M9 22v-4h6v4","M8 6h.01","M16 6h.01","M12 6h.01","M12 10h.01","M12 14h.01","M16 10h.01","M16 14h.01","M8 10h.01","M8 14h.01"],"building2":["M6 22V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18Z","M6 12H4a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2","M18 9h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2","M10 6h4","M10 10h4","M10 14h4","M10 18h4"],"bus":["M8 6v6","M15 6v6","M2 12h19.6","M18 18h3s.5-1.7.8-2.8c.1-.4.2-.8.2-1.2 0-.4-.1-.8-.2-1.2l-1.4-5C20.1 6.8 19.1 6 18 6H4a2 2 0 0 0-2 2v10h3",["circle",{"cx":"7","cy":"18","r":"2"}],"M9 18h5",["circle",{"cx":"16","cy":"18","r":"2"}]],"busfront":["M4 6 2 7","M10 6h4","m22 7-2-1",["rect",{"width":"16","height":"16","x":"4","y":"3","rx":"2"}],"M4 11h16","M8 15h.01","M16 15h.01","M6 19v2","M18 21v-2"],"cable":["M17 21v-2a1 1 0 0 1-1-1v-1a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v1a1 1 0 0 1-1 1","M19 15V6.5a1 1 0 0 0-7 0v11a1 1 0 0 1-7 0V9","M21 21v-2h-4","M3 5h4V3","M7 5a1 1 0 0 1 1 1v1a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a1 1 0 0 1 1-1V3"],"cablecar":["M10 3h.01","M14 2h.01","m2 9 20-5","M12 12V6.5",["rect",{"width":"16","height":"10","x":"4","y":"12","rx":"3"}],"M9 12v5","M15 12v5","M4 17h16"],"cake":["M20 21v-8a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8","M4 16s.5-1 2-1 2.5 2 4 2 2.5-2 4-2 2.5 2 4 2 2-1 2-1","M2 21h20","M7 8v3","M12 8v3","M17 8v3","M7 4h.01","M12 4h.01","M17 4h.01"],"cakeslice":[["circle",{"cx":"9","cy":"7","r":"2"}],"M7.2 7.9 3 11v9c0 .6.4 1 1 1h16c.6 0 1-.4 1-1v-9c0-2-3-6-7-8l-3.6 2.6","M16 13H3","M16 17H3"],"calculator":[["rect",{"width":"16","height":"20","x":"4","y":"2","rx":"2"}],["line",{"x1":"8","x2":"16","y1":"6","y2":"6"}],["line",{"x1":"16","x2":"16","y1":"14","y2":"18"}],"M16 10h.01","M12 10h.01","M8 10h.01","M12 14h.01","M8 14h.01","M12 18h.01","M8 18h.01"],"calendar":["M8 2v4","M16 2v4",["rect",{"width":"18","height":"18","x":"3","y":"4","rx":"2"}],"M3 10h18"],"calendar1":["M11 14h1v4","M16 2v4","M3 10h18","M8 2v4",["rect",{"x":"3","y":"4","width":"18","height":"18","rx":"2"}]],"calendararrowdown":["m14 18 4 4 4-4","M16 2v4","M18 14v8","M21 11.354V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h7.343","M3 10h18","M8 2v4"],"calendararrowup":["m14 18 4-4 4 4","M16 2v4","M18 22v-8","M21 11.343V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h9","M3 10h18","M8 2v4"],"calendarcheck":["M8 2v4","M16 2v4",["rect",{"width":"18","height":"18","x":"3","y":"4","rx":"2"}],"M3 10h18","m9 16 2 2 4-4"],"calendarcheck2":["M8 2v4","M16 2v4","M21 14V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h8","M3 10h18","m16 20 2 2 4-4"],"calendarclock":["M21 7.5V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h3.5","M16 2v4","M8 2v4","M3 10h5","M17.5 17.5 16 16.3V14",["circle",{"cx":"16","cy":"16","r":"6"}]],"calendarcog":["m15.2 16.9-.9-.4","m15.2 19.1-.9.4","M16 2v4","m16.9 15.2-.4-.9","m16.9 20.8-.4.9","m19.5 14.3-.4.9","m19.5 21.7-.4-.9","M21 10.5V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h6","m21.7 16.5-.9.4","m21.7 19.5-.9-.4","M3 10h18","M8 2v4",["circle",{"cx":"18","cy":"18","r":"3"}]],"calendardays":["M8 2v4","M16 2v4",["rect",{"width":"18","height":"18","x":"3","y":"4","rx":"2"}],"M3 10h18","M8 14h.01","M12 14h.01","M16 14h.01","M8 18h.01","M12 18h.01","M16 18h.01"],"calendarfold":["M8 2v4","M16 2v4","M21 17V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h11Z","M3 10h18","M15 22v-4a2 2 0 0 1 2-2h4"],"calendarheart":["M3 10h18V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h7","M8 2v4","M16 2v4","M21.29 14.7a2.43 2.43 0 0 0-2.65-.52c-.3.12-.57.3-.8.53l-.34.34-.35-.34a2.43 2.43 0 0 0-2.65-.53c-.3.12-.56.3-.79.53-.95.94-1 2.53.2 3.74L17.5 22l3.6-3.55c1.2-1.21 1.14-2.8.19-3.74Z"],"calendarminus":["M16 19h6","M16 2v4","M21 15V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h8.5","M3 10h18","M8 2v4"],"calendarminus2":["M8 2v4","M16 2v4",["rect",{"width":"18","height":"18","x":"3","y":"4","rx":"2"}],"M3 10h18","M10 16h4"],"calendaroff":["M4.2 4.2A2 2 0 0 0 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 1.82-1.18","M21 15.5V6a2 2 0 0 0-2-2H9.5","M16 2v4","M3 10h7","M21 10h-5.5","m2 2 20 20"],"calendarplus":["M8 2v4","M16 2v4","M21 13V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h8","M3 10h18","M16 19h6","M19 16v6"],"calendarplus2":["M8 2v4","M16 2v4",["rect",{"width":"18","height":"18","x":"3","y":"4","rx":"2"}],"M3 10h18","M10 16h4","M12 14v4"],"calendarrange":[["rect",{"width":"18","height":"18","x":"3","y":"4","rx":"2"}],"M16 2v4","M3 10h18","M8 2v4","M17 14h-6","M13 18H7","M7 14h.01","M17 18h.01"],"calendarsearch":["M16 2v4","M21 11.75V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h7.25","m22 22-1.875-1.875","M3 10h18","M8 2v4",["circle",{"cx":"18","cy":"18","r":"3"}]],"calendarsync":["M11 10v4h4","m11 14 1.535-1.605a5 5 0 0 1 8 1.5","M16 2v4","m21 18-1.535 1.605a5 5 0 0 1-8-1.5","M21 22v-4h-4","M21 8.5V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h4.3","M3 10h4","M8 2v4"],"calendarx":["M8 2v4","M16 2v4",["rect",{"width":"18","height":"18","x":"3","y":"4","rx":"2"}],"M3 10h18","m14 14-4 4","m10 14 4 4"],"calendarx2":["M8 2v4","M16 2v4","M21 13V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h8","M3 10h18","m17 22 5-5","m17 17 5 5"],"camera":["M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z",["circle",{"cx":"12","cy":"13","r":"3"}]],"cameraoff":[["line",{"x1":"2","x2":"22","y1":"2","y2":"22"}],"M7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16","M9.5 4h5L17 7h3a2 2 0 0 1 2 2v7.5","M14.121 15.121A3 3 0 1 1 9.88 10.88"],"candy":["m9.5 7.5-2 2a4.95 4.95 0 1 0 7 7l2-2a4.95 4.95 0 1 0-7-7Z","M14 6.5v10","M10 7.5v10","m16 7 1-5 1.37.68A3 3 0 0 0 19.7 3H21v1.3c0 .46.1.92.32 1.33L22 7l-5 1","m8 17-1 5-1.37-.68A3 3 0 0 0 4.3 21H3v-1.3a3 3 0 0 0-.32-1.33L2 17l5-1"],"candycane":["M5.7 21a2 2 0 0 1-3.5-2l8.6-14a6 6 0 0 1 10.4 6 2 2 0 1 1-3.464-2 2 2 0 1 0-3.464-2Z","M17.75 7 15 2.1","M10.9 4.8 13 9","m7.9 9.7 2 4.4","M4.9 14.7 7 18.9"],"candyoff":["m8.5 8.5-1 1a4.95 4.95 0 0 0 7 7l1-1","M11.843 6.187A4.947 4.947 0 0 1 16.5 7.5a4.947 4.947 0 0 1 1.313 4.657","M14 16.5V14","M14 6.5v1.843","M10 10v7.5","m16 7 1-5 1.367.683A3 3 0 0 0 19.708 3H21v1.292a3 3 0 0 0 .317 1.341L22 7l-5 1","m8 17-1 5-1.367-.683A3 3 0 0 0 4.292 21H3v-1.292a3 3 0 0 0-.317-1.341L2 17l5-1",["line",{"x1":"2","x2":"22","y1":"2","y2":"22"}]],"cannabis":["M12 22v-4","M7 12c-1.5 0-4.5 1.5-5 3 3.5 1.5 6 1 6 1-1.5 1.5-2 3.5-2 5 2.5 0 4.5-1.5 6-3 1.5 1.5 3.5 3 6 3 0-1.5-.5-3.5-2-5 0 0 2.5.5 6-1-.5-1.5-3.5-3-5-3 1.5-1 4-4 4-6-2.5 0-5.5 1.5-7 3 0-2.5-.5-5-2-7-1.5 2-2 4.5-2 7-1.5-1.5-4.5-3-7-3 0 2 2.5 5 4 6"],"captions":[["rect",{"width":"18","height":"14","x":"3","y":"5","rx":"2","ry":"2"}],"M7 15h4M15 15h2M7 11h2M13 11h4"],"captionsoff":["M10.5 5H19a2 2 0 0 1 2 2v8.5","M17 11h-.5","M19 19H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2","m2 2 20 20","M7 11h4","M7 15h2.5"],"car":["M19 17h2c.6 0 1-.4 1-1v-3c0-.9-.7-1.7-1.5-1.9C18.7 10.6 16 10 16 10s-1.3-1.4-2.2-2.3c-.5-.4-1.1-.7-1.8-.7H5c-.6 0-1.1.4-1.4.9l-1.4 2.9A3.7 3.7 0 0 0 2 12v4c0 .6.4 1 1 1h2",["circle",{"cx":"7","cy":"17","r":"2"}],"M9 17h6",["circle",{"cx":"17","cy":"17","r":"2"}]],"carfront":["m21 8-2 2-1.5-3.7A2 2 0 0 0 15.646 5H8.4a2 2 0 0 0-1.903 1.257L5 10 3 8","M7 14h.01","M17 14h.01",["rect",{"width":"18","height":"8","x":"3","y":"10","rx":"2"}],"M5 18v2","M19 18v2"],"cartaxifront":["M10 2h4","m21 8-2 2-1.5-3.7A2 2 0 0 0 15.646 5H8.4a2 2 0 0 0-1.903 1.257L5 10 3 8","M7 14h.01","M17 14h.01",["rect",{"width":"18","height":"8","x":"3","y":"10","rx":"2"}],"M5 18v2","M19 18v2"],"caravan":["M18 19V9a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v8a2 2 0 0 0 2 2h2","M2 9h3a1 1 0 0 1 1 1v2a1 1 0 0 1-1 1H2","M22 17v1a1 1 0 0 1-1 1H10v-9a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v9",["circle",{"cx":"8","cy":"19","r":"2"}]],"carrot":["M2.27 21.7s9.87-3.5 12.73-6.36a4.5 4.5 0 0 0-6.36-6.37C5.77 11.84 2.27 21.7 2.27 21.7zM8.64 14l-2.05-2.04M15.34 15l-2.46-2.46","M22 9s-1.33-2-3.5-2C16.86 7 15 9 15 9s1.33 2 3.5 2S22 9 22 9z","M15 2s-2 1.33-2 3.5S15 9 15 9s2-1.84 2-3.5C17 3.33 15 2 15 2z"],"caselower":[["circle",{"cx":"7","cy":"12","r":"3"}],"M10 9v6",["circle",{"cx":"17","cy":"12","r":"3"}],"M14 7v8"],"casesensitive":["m3 15 4-8 4 8","M4 13h6",["circle",{"cx":"18","cy":"12","r":"3"}],"M21 9v6"],"caseupper":["m3 15 4-8 4 8","M4 13h6","M15 11h4.5a2 2 0 0 1 0 4H15V7h4a2 2 0 0 1 0 4"],"cassettetape":[["rect",{"width":"20","height":"16","x":"2","y":"4","rx":"2"}],["circle",{"cx":"8","cy":"10","r":"2"}],"M8 12h8",["circle",{"cx":"16","cy":"10","r":"2"}],"m6 20 .7-2.9A1.4 1.4 0 0 1 8.1 16h7.8a1.4 1.4 0 0 1 1.4 1l.7 3"],"cast":["M2 8V6a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-6","M2 12a9 9 0 0 1 8 8","M2 16a5 5 0 0 1 4 4",["line",{"x1":"2","x2":"2.01","y1":"20","y2":"20"}]],"castle":["M22 20v-9H2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2Z","M18 11V4H6v7","M15 22v-4a3 3 0 0 0-3-3a3 3 0 0 0-3 3v4","M22 11V9","M2 11V9","M6 4V2","M18 4V2","M10 4V2","M14 4V2"],"cat":["M12 5c.67 0 1.35.09 2 .26 1.78-2 5.03-2.84 6.42-2.26 1.4.58-.42 7-.42 7 .57 1.07 1 2.24 1 3.44C21 17.9 16.97 21 12 21s-9-3-9-7.56c0-1.25.5-2.4 1-3.44 0 0-1.89-6.42-.5-7 1.39-.58 4.72.23 6.5 2.23A9.04 9.04 0 0 1 12 5Z","M8 14v.5","M16 14v.5","M11.25 16.25h1.5L12 17l-.75-.75Z"],"cctv":["M16.75 12h3.632a1 1 0 0 1 .894 1.447l-2.034 4.069a1 1 0 0 1-1.708.134l-2.124-2.97","M17.106 9.053a1 1 0 0 1 .447 1.341l-3.106 6.211a1 1 0 0 1-1.342.447L3.61 12.3a2.92 2.92 0 0 1-1.3-3.91L3.69 5.6a2.92 2.92 0 0 1 3.92-1.3z","M2 19h3.76a2 2 0 0 0 1.8-1.1L9 15","M2 21v-4","M7 9h.01"],"chartarea":["M3 3v16a2 2 0 0 0 2 2h16","M7 11.207a.5.5 0 0 1 .146-.353l2-2a.5.5 0 0 1 .708 0l3.292 3.292a.5.5 0 0 0 .708 0l4.292-4.292a.5.5 0 0 1 .854.353V16a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1z"],"chartbar":["M3 3v16a2 2 0 0 0 2 2h16","M7 16h8","M7 11h12","M7 6h3"],"chartbarbig":["M3 3v16a2 2 0 0 0 2 2h16",["rect",{"x":"7","y":"13","width":"9","height":"4","rx":"1"}],["rect",{"x":"7","y":"5","width":"12","height":"4","rx":"1"}]],"chartbardecreasing":["M3 3v16a2 2 0 0 0 2 2h16","M7 11h8","M7 16h3","M7 6h12"],"chartbarincreasing":["M3 3v16a2 2 0 0 0 2 2h16","M7 11h8","M7 16h12","M7 6h3"],"chartbarstacked":["M11 13v4","M15 5v4","M3 3v16a2 2 0 0 0 2 2h16",["rect",{"x":"7","y":"13","width":"9","height":"4","rx":"1"}],["rect",{"x":"7","y":"5","width":"12","height":"4","rx":"1"}]],"chartcandlestick":["M9 5v4",["rect",{"width":"4","height":"6","x":"7","y":"9","rx":"1"}],"M9 15v2","M17 3v2",["rect",{"width":"4","height":"8","x":"15","y":"5","rx":"1"}],"M17 13v3","M3 3v16a2 2 0 0 0 2 2h16"],"chartcolumn":["M3 3v16a2 2 0 0 0 2 2h16","M18 17V9","M13 17V5","M8 17v-3"],"chartcolumnbig":["M3 3v16a2 2 0 0 0 2 2h16",["rect",{"x":"15","y":"5","width":"4","height":"12","rx":"1"}],["rect",{"x":"7","y":"8","width":"4","height":"9","rx":"1"}]],"chartcolumndecreasing":["M13 17V9","M18 17v-3","M3 3v16a2 2 0 0 0 2 2h16","M8 17V5"],"chartcolumnincreasing":["M13 17V9","M18 17V5","M3 3v16a2 2 0 0 0 2 2h16","M8 17v-3"],"chartcolumnstacked":["M11 13H7","M19 9h-4","M3 3v16a2 2 0 0 0 2 2h16",["rect",{"x":"15","y":"5","width":"4","height":"12","rx":"1"}],["rect",{"x":"7","y":"8","width":"4","height":"9","rx":"1"}]],"chartgantt":["M10 6h8","M12 16h6","M3 3v16a2 2 0 0 0 2 2h16","M8 11h7"],"chartline":["M3 3v16a2 2 0 0 0 2 2h16","m19 9-5 5-4-4-3 3"],"chartnetwork":["m13.11 7.664 1.78 2.672","m14.162 12.788-3.324 1.424","m20 4-6.06 1.515","M3 3v16a2 2 0 0 0 2 2h16",["circle",{"cx":"12","cy":"6","r":"2"}],["circle",{"cx":"16","cy":"12","r":"2"}],["circle",{"cx":"9","cy":"15","r":"2"}]],"chartnoaxescolumn":[["line",{"x1":"18","x2":"18","y1":"20","y2":"10"}],["line",{"x1":"12","x2":"12","y1":"20","y2":"4"}],["line",{"x1":"6","x2":"6","y1":"20","y2":"14"}]],"chartnoaxescolumndecreasing":["M12 20V10","M18 20v-4","M6 20V4"],"chartnoaxescolumnincreasing":[["line",{"x1":"12","x2":"12","y1":"20","y2":"10"}],["line",{"x1":"18","x2":"18","y1":"20","y2":"4"}],["line",{"x1":"6","x2":"6","y1":"20","y2":"16"}]],"chartnoaxescombined":["M12 16v5","M16 14v7","M20 10v11","m22 3-8.646 8.646a.5.5 0 0 1-.708 0L9.354 8.354a.5.5 0 0 0-.707 0L2 15","M4 18v3","M8 14v7"],"chartnoaxesgantt":["M8 6h10","M6 12h9","M11 18h7"],"chartpie":["M21 12c.552 0 1.005-.449.95-.998a10 10 0 0 0-8.953-8.951c-.55-.055-.998.398-.998.95v8a1 1 0 0 0 1 1z","M21.21 15.89A10 10 0 1 1 8 2.83"],"chartscatter":[["circle",{"cx":"7.5","cy":"7.5","r":".5","fill":"currentColor"}],["circle",{"cx":"18.5","cy":"5.5","r":".5","fill":"currentColor"}],["circle",{"cx":"11.5","cy":"11.5","r":".5","fill":"currentColor"}],["circle",{"cx":"7.5","cy":"16.5","r":".5","fill":"currentColor"}],["circle",{"cx":"17.5","cy":"14.5","r":".5","fill":"currentColor"}],"M3 3v16a2 2 0 0 0 2 2h16"],"chartspline":["M3 3v16a2 2 0 0 0 2 2h16","M7 16c.5-2 1.5-7 4-7 2 0 2 3 4 3 2.5 0 4.5-5 5-7"],"check":["M20 6 9 17l-5-5"],"checkcheck":["M18 6 7 17l-5-5","m22 10-7.5 7.5L13 16"],"chefhat":["M17 21a1 1 0 0 0 1-1v-5.35c0-.457.316-.844.727-1.041a4 4 0 0 0-2.134-7.589 5 5 0 0 0-9.186 0 4 4 0 0 0-2.134 7.588c.411.198.727.585.727 1.041V20a1 1 0 0 0 1 1Z","M6 17h12"],"cherry":["M2 17a5 5 0 0 0 10 0c0-2.76-2.5-5-5-3-2.5-2-5 .24-5 3Z","M12 17a5 5 0 0 0 10 0c0-2.76-2.5-5-5-3-2.5-2-5 .24-5 3Z","M7 14c3.22-2.91 4.29-8.75 5-12 1.66 2.38 4.94 9 5 12","M22 9c-4.29 0-7.14-2.33-10-7 5.71 0 10 4.67 10 7Z"],"chevrondown":["m6 9 6 6 6-6"],"chevronfirst":["m17 18-6-6 6-6","M7 6v12"],"chevronlast":["m7 18 6-6-6-6","M17 6v12"],"chevronleft":["m15 18-6-6 6-6"],"chevronright":["m9 18 6-6-6-6"],"chevronup":["m18 15-6-6-6 6"],"chevronsdown":["m7 6 5 5 5-5","m7 13 5 5 5-5"],"chevronsdownup":["m7 20 5-5 5 5","m7 4 5 5 5-5"],"chevronsleft":["m11 17-5-5 5-5","m18 17-5-5 5-5"],"chevronsleftright":["m9 7-5 5 5 5","m15 7 5 5-5 5"],"chevronsleftrightellipsis":["m18 8 4 4-4 4","m6 8-4 4 4 4","M8 12h.01","M12 12h.01","M16 12h.01"],"chevronsright":["m6 17 5-5-5-5","m13 17 5-5-5-5"],"chevronsrightleft":["m20 17-5-5 5-5","m4 17 5-5-5-5"],"chevronsup":["m17 11-5-5-5 5","m17 18-5-5-5 5"],"chevronsupdown":["m7 15 5 5 5-5","m7 9 5-5 5 5"],"chrome":[["circle",{"cx":"12","cy":"12","r":"10"}],["circle",{"cx":"12","cy":"12","r":"4"}],["line",{"x1":"21.17","x2":"12","y1":"8","y2":"8"}],["line",{"x1":"3.95","x2":"8.54","y1":"6.06","y2":"14"}],["line",{"x1":"10.88","x2":"15.46","y1":"21.94","y2":"14"}]],"church":["M10 9h4","M12 7v5","M14 22v-4a2 2 0 0 0-4 0v4","M18 22V5.618a1 1 0 0 0-.553-.894l-4.553-2.277a2 2 0 0 0-1.788 0L6.553 4.724A1 1 0 0 0 6 5.618V22","m18 7 3.447 1.724a1 1 0 0 1 .553.894V20a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9.618a1 1 0 0 1 .553-.894L6 7"],"cigarette":["M17 12H3a1 1 0 0 0-1 1v2a1 1 0 0 0 1 1h14","M18 8c0-2.5-2-2.5-2-5","M21 16a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1","M22 8c0-2.5-2-2.5-2-5","M7 12v4"],"cigaretteoff":["M12 12H3a1 1 0 0 0-1 1v2a1 1 0 0 0 1 1h13","M18 8c0-2.5-2-2.5-2-5","m2 2 20 20","M21 12a1 1 0 0 1 1 1v2a1 1 0 0 1-.5.866","M22 8c0-2.5-2-2.5-2-5","M7 12v4"],"circle":[["circle",{"cx":"12","cy":"12","r":"10"}]],"circlealert":[["circle",{"cx":"12","cy":"12","r":"10"}],["line",{"x1":"12","x2":"12","y1":"8","y2":"12"}],["line",{"x1":"12","x2":"12.01","y1":"16","y2":"16"}]],"circlearrowdown":[["circle",{"cx":"12","cy":"12","r":"10"}],"M12 8v8","m8 12 4 4 4-4"],"circlearrowleft":[["circle",{"cx":"12","cy":"12","r":"10"}],"M16 12H8","m12 8-4 4 4 4"],"circlearrowoutdownleft":["M2 12a10 10 0 1 1 10 10","m2 22 10-10","M8 22H2v-6"],"circlearrowoutdownright":["M12 22a10 10 0 1 1 10-10","M22 22 12 12","M22 16v6h-6"],"circlearrowoutupleft":["M2 8V2h6","m2 2 10 10","M12 2A10 10 0 1 1 2 12"],"circlearrowoutupright":["M22 12A10 10 0 1 1 12 2","M22 2 12 12","M16 2h6v6"],"circlearrowright":[["circle",{"cx":"12","cy":"12","r":"10"}],"M8 12h8","m12 16 4-4-4-4"],"circlearrowup":[["circle",{"cx":"12","cy":"12","r":"10"}],"m16 12-4-4-4 4","M12 16V8"],"circlecheck":[["circle",{"cx":"12","cy":"12","r":"10"}],"m9 12 2 2 4-4"],"circlecheckbig":["M21.801 10A10 10 0 1 1 17 3.335","m9 11 3 3L22 4"],"circlechevrondown":[["circle",{"cx":"12","cy":"12","r":"10"}],"m16 10-4 4-4-4"],"circlechevronleft":[["circle",{"cx":"12","cy":"12","r":"10"}],"m14 16-4-4 4-4"],"circlechevronright":[["circle",{"cx":"12","cy":"12","r":"10"}],"m10 8 4 4-4 4"],"circlechevronup":[["circle",{"cx":"12","cy":"12","r":"10"}],"m8 14 4-4 4 4"],"circledashed":["M10.1 2.182a10 10 0 0 1 3.8 0","M13.9 21.818a10 10 0 0 1-3.8 0","M17.609 3.721a10 10 0 0 1 2.69 2.7","M2.182 13.9a10 10 0 0 1 0-3.8","M20.279 17.609a10 10 0 0 1-2.7 2.69","M21.818 10.1a10 10 0 0 1 0 3.8","M3.721 6.391a10 10 0 0 1 2.7-2.69","M6.391 20.279a10 10 0 0 1-2.69-2.7"],"circledivide":[["line",{"x1":"8","x2":"16","y1":"12","y2":"12"}],["line",{"x1":"12","x2":"12","y1":"16","y2":"16"}],["line",{"x1":"12","x2":"12","y1":"8","y2":"8"}],["circle",{"cx":"12","cy":"12","r":"10"}]],"circledollarsign":[["circle",{"cx":"12","cy":"12","r":"10"}],"M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8","M12 18V6"],"circledot":[["circle",{"cx":"12","cy":"12","r":"10"}],["circle",{"cx":"12","cy":"12","r":"1"}]],"circledotdashed":["M10.1 2.18a9.93 9.93 0 0 1 3.8 0","M17.6 3.71a9.95 9.95 0 0 1 2.69 2.7","M21.82 10.1a9.93 9.93 0 0 1 0 3.8","M20.29 17.6a9.95 9.95 0 0 1-2.7 2.69","M13.9 21.82a9.94 9.94 0 0 1-3.8 0","M6.4 20.29a9.95 9.95 0 0 1-2.69-2.7","M2.18 13.9a9.93 9.93 0 0 1 0-3.8","M3.71 6.4a9.95 9.95 0 0 1 2.7-2.69",["circle",{"cx":"12","cy":"12","r":"1"}]],"circleellipsis":[["circle",{"cx":"12","cy":"12","r":"10"}],"M17 12h.01","M12 12h.01","M7 12h.01"],"circleequal":["M7 10h10","M7 14h10",["circle",{"cx":"12","cy":"12","r":"10"}]],"circlefadingarrowup":["M12 2a10 10 0 0 1 7.38 16.75","m16 12-4-4-4 4","M12 16V8","M2.5 8.875a10 10 0 0 0-.5 3","M2.83 16a10 10 0 0 0 2.43 3.4","M4.636 5.235a10 10 0 0 1 .891-.857","M8.644 21.42a10 10 0 0 0 7.631-.38"],"circlefadingplus":["M12 2a10 10 0 0 1 7.38 16.75","M12 8v8","M16 12H8","M2.5 8.875a10 10 0 0 0-.5 3","M2.83 16a10 10 0 0 0 2.43 3.4","M4.636 5.235a10 10 0 0 1 .891-.857","M8.644 21.42a10 10 0 0 0 7.631-.38"],"circlegauge":["M15.6 2.7a10 10 0 1 0 5.7 5.7",["circle",{"cx":"12","cy":"12","r":"2"}],"M13.4 10.6 19 5"],"circlehelp":[["circle",{"cx":"12","cy":"12","r":"10"}],"M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3","M12 17h.01"],"circleminus":[["circle",{"cx":"12","cy":"12","r":"10"}],"M8 12h8"],"circleoff":["m2 2 20 20","M8.35 2.69A10 10 0 0 1 21.3 15.65","M19.08 19.08A10 10 0 1 1 4.92 4.92"],"circleparking":[["circle",{"cx":"12","cy":"12","r":"10"}],"M9 17V7h4a3 3 0 0 1 0 6H9"],"circleparkingoff":[["circle",{"cx":"12","cy":"12","r":"10"}],"m5 5 14 14","M13 13a3 3 0 1 0 0-6H9v2","M9 17v-2.34"],"circlepause":[["circle",{"cx":"12","cy":"12","r":"10"}],["line",{"x1":"10","x2":"10","y1":"15","y2":"9"}],["line",{"x1":"14","x2":"14","y1":"15","y2":"9"}]],"circlepercent":[["circle",{"cx":"12","cy":"12","r":"10"}],"m15 9-6 6","M9 9h.01","M15 15h.01"],"circleplay":[["circle",{"cx":"12","cy":"12","r":"10"}],["polygon",{"points":"10 8 16 12 10 16 10 8"}]],"circleplus":[["circle",{"cx":"12","cy":"12","r":"10"}],"M8 12h8","M12 8v8"],"circlepower":["M12 7v4","M7.998 9.003a5 5 0 1 0 8-.005",["circle",{"cx":"12","cy":"12","r":"10"}]],"circleslash":[["circle",{"cx":"12","cy":"12","r":"10"}],["line",{"x1":"9","x2":"15","y1":"15","y2":"9"}]],"circleslash2":[["circle",{"cx":"12","cy":"12","r":"10"}],"M22 2 2 22"],"circlestop":[["circle",{"cx":"12","cy":"12","r":"10"}],["rect",{"x":"9","y":"9","width":"6","height":"6","rx":"1"}]],"circleuser":[["circle",{"cx":"12","cy":"12","r":"10"}],["circle",{"cx":"12","cy":"10","r":"3"}],"M7 20.662V19a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v1.662"],"circleuserround":["M18 20a6 6 0 0 0-12 0",["circle",{"cx":"12","cy":"10","r":"4"}],["circle",{"cx":"12","cy":"12","r":"10"}]],"circlex":[["circle",{"cx":"12","cy":"12","r":"10"}],"m15 9-6 6","m9 9 6 6"],"circuitboard":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M11 9h4a2 2 0 0 0 2-2V3",["circle",{"cx":"9","cy":"9","r":"2"}],"M7 21v-4a2 2 0 0 1 2-2h4",["circle",{"cx":"15","cy":"15","r":"2"}]],"citrus":["M21.66 17.67a1.08 1.08 0 0 1-.04 1.6A12 12 0 0 1 4.73 2.38a1.1 1.1 0 0 1 1.61-.04z","M19.65 15.66A8 8 0 0 1 8.35 4.34","m14 10-5.5 5.5","M14 17.85V10H6.15"],"clapperboard":["M20.2 6 3 11l-.9-2.4c-.3-1.1.3-2.2 1.3-2.5l13.5-4c1.1-.3 2.2.3 2.5 1.3Z","m6.2 5.3 3.1 3.9","m12.4 3.4 3.1 4","M3 11h18v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"],"clipboard":[["rect",{"width":"8","height":"4","x":"8","y":"2","rx":"1","ry":"1"}],"M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"],"clipboardcheck":[["rect",{"width":"8","height":"4","x":"8","y":"2","rx":"1","ry":"1"}],"M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2","m9 14 2 2 4-4"],"clipboardcopy":[["rect",{"width":"8","height":"4","x":"8","y":"2","rx":"1","ry":"1"}],"M8 4H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2","M16 4h2a2 2 0 0 1 2 2v4","M21 14H11","m15 10-4 4 4 4"],"clipboardlist":[["rect",{"width":"8","height":"4","x":"8","y":"2","rx":"1","ry":"1"}],"M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2","M12 11h4","M12 16h4","M8 11h.01","M8 16h.01"],"clipboardminus":[["rect",{"width":"8","height":"4","x":"8","y":"2","rx":"1","ry":"1"}],"M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2","M9 14h6"],"clipboardpaste":["M15 2H9a1 1 0 0 0-1 1v2c0 .6.4 1 1 1h6c.6 0 1-.4 1-1V3c0-.6-.4-1-1-1Z","M8 4H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2M16 4h2a2 2 0 0 1 2 2v2M11 14h10","m17 10 4 4-4 4"],"clipboardpen":[["rect",{"width":"8","height":"4","x":"8","y":"2","rx":"1"}],"M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-5.5","M4 13.5V6a2 2 0 0 1 2-2h2","M13.378 15.626a1 1 0 1 0-3.004-3.004l-5.01 5.012a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506z"],"clipboardpenline":[["rect",{"width":"8","height":"4","x":"8","y":"2","rx":"1"}],"M8 4H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-.5","M16 4h2a2 2 0 0 1 1.73 1","M8 18h1","M21.378 12.626a1 1 0 0 0-3.004-3.004l-4.01 4.012a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506z"],"clipboardplus":[["rect",{"width":"8","height":"4","x":"8","y":"2","rx":"1","ry":"1"}],"M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2","M9 14h6","M12 17v-6"],"clipboardtype":[["rect",{"width":"8","height":"4","x":"8","y":"2","rx":"1","ry":"1"}],"M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2","M9 12v-1h6v1","M11 17h2","M12 11v6"],"clipboardx":[["rect",{"width":"8","height":"4","x":"8","y":"2","rx":"1","ry":"1"}],"M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2","m15 11-6 6","m9 11 6 6"],"clock":[["circle",{"cx":"12","cy":"12","r":"10"}],["polyline",{"points":"12 6 12 12 16 14"}]],"clock1":[["circle",{"cx":"12","cy":"12","r":"10"}],["polyline",{"points":"12 6 12 12 14.5 8"}]],"clock10":[["circle",{"cx":"12","cy":"12","r":"10"}],["polyline",{"points":"12 6 12 12 8 10"}]],"clock11":[["circle",{"cx":"12","cy":"12","r":"10"}],["polyline",{"points":"12 6 12 12 9.5 8"}]],"clock12":[["circle",{"cx":"12","cy":"12","r":"10"}],["polyline",{"points":"12 6 12 12"}]],"clock2":[["circle",{"cx":"12","cy":"12","r":"10"}],["polyline",{"points":"12 6 12 12 16 10"}]],"clock3":[["circle",{"cx":"12","cy":"12","r":"10"}],["polyline",{"points":"12 6 12 12 16.5 12"}]],"clock4":[["circle",{"cx":"12","cy":"12","r":"10"}],["polyline",{"points":"12 6 12 12 16 14"}]],"clock5":[["circle",{"cx":"12","cy":"12","r":"10"}],["polyline",{"points":"12 6 12 12 14.5 16"}]],"clock6":[["circle",{"cx":"12","cy":"12","r":"10"}],["polyline",{"points":"12 6 12 12 12 16.5"}]],"clock7":[["circle",{"cx":"12","cy":"12","r":"10"}],["polyline",{"points":"12 6 12 12 9.5 16"}]],"clock8":[["circle",{"cx":"12","cy":"12","r":"10"}],["polyline",{"points":"12 6 12 12 8 14"}]],"clock9":[["circle",{"cx":"12","cy":"12","r":"10"}],["polyline",{"points":"12 6 12 12 7.5 12"}]],"clockalert":["M12 6v6l4 2","M16 21.16a10 10 0 1 1 5-13.516","M20 11.5v6","M20 21.5h.01"],"clockarrowdown":["M12.338 21.994A10 10 0 1 1 21.925 13.227","M12 6v6l2 1","m14 18 4 4 4-4","M18 14v8"],"clockarrowup":["M13.228 21.925A10 10 0 1 1 21.994 12.338","M12 6v6l1.562.781","m14 18 4-4 4 4","M18 22v-8"],"cloud":["M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"],"cloudalert":["M12 12v4","M12 20h.01","M17 18h.5a1 1 0 0 0 0-9h-1.79A7 7 0 1 0 7 17.708"],"cloudcog":[["circle",{"cx":"12","cy":"17","r":"3"}],"M4.2 15.1A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.2","m15.7 18.4-.9-.3","m9.2 15.9-.9-.3","m10.6 20.7.3-.9","m13.1 14.2.3-.9","m13.6 20.7-.4-1","m10.8 14.3-.4-1","m8.3 18.6 1-.4","m14.7 15.8 1-.4"],"clouddownload":["M12 13v8l-4-4","m12 21 4-4","M4.393 15.269A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.436 8.284"],"clouddrizzle":["M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242","M8 19v1","M8 14v1","M16 19v1","M16 14v1","M12 21v1","M12 16v1"],"cloudfog":["M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242","M16 17H7","M17 21H9"],"cloudhail":["M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242","M16 14v2","M8 14v2","M16 20h.01","M8 20h.01","M12 16v2","M12 22h.01"],"cloudlightning":["M6 16.326A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 .5 8.973","m13 12-3 5h4l-3 5"],"cloudmoon":["M10.188 8.5A6 6 0 0 1 16 4a1 1 0 0 0 6 6 6 6 0 0 1-3 5.197","M13 16a3 3 0 1 1 0 6H7a5 5 0 1 1 4.9-6Z"],"cloudmoonrain":["M10.188 8.5A6 6 0 0 1 16 4a1 1 0 0 0 6 6 6 6 0 0 1-3 5.197","M11 20v2","M3 20a5 5 0 1 1 8.9-4H13a3 3 0 0 1 2 5.24","M7 19v2"],"cloudoff":["m2 2 20 20","M5.782 5.782A7 7 0 0 0 9 19h8.5a4.5 4.5 0 0 0 1.307-.193","M21.532 16.5A4.5 4.5 0 0 0 17.5 10h-1.79A7.008 7.008 0 0 0 10 5.07"],"cloudrain":["M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242","M16 14v6","M8 14v6","M12 16v6"],"cloudrainwind":["M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242","m9.2 22 3-7","m9 13-3 7","m17 13-3 7"],"cloudsnow":["M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242","M8 15h.01","M8 19h.01","M12 17h.01","M12 21h.01","M16 15h.01","M16 19h.01"],"cloudsun":["M12 2v2","m4.93 4.93 1.41 1.41","M20 12h2","m19.07 4.93-1.41 1.41","M15.947 12.65a4 4 0 0 0-5.925-4.128","M13 22H7a5 5 0 1 1 4.9-6H13a3 3 0 0 1 0 6Z"],"cloudsunrain":["M12 2v2","m4.93 4.93 1.41 1.41","M20 12h2","m19.07 4.93-1.41 1.41","M15.947 12.65a4 4 0 0 0-5.925-4.128","M3 20a5 5 0 1 1 8.9-4H13a3 3 0 0 1 2 5.24","M11 20v2","M7 19v2"],"cloudupload":["M12 13v8","M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242","m8 17 4-4 4 4"],"cloudy":["M17.5 21H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z","M22 10a3 3 0 0 0-3-3h-2.207a5.502 5.502 0 0 0-10.702.5"],"clover":["M16.17 7.83 2 22","M4.02 12a2.827 2.827 0 1 1 3.81-4.17A2.827 2.827 0 1 1 12 4.02a2.827 2.827 0 1 1 4.17 3.81A2.827 2.827 0 1 1 19.98 12a2.827 2.827 0 1 1-3.81 4.17A2.827 2.827 0 1 1 12 19.98a2.827 2.827 0 1 1-4.17-3.81A1 1 0 1 1 4 12","m7.83 7.83 8.34 8.34"],"club":["M17.28 9.05a5.5 5.5 0 1 0-10.56 0A5.5 5.5 0 1 0 12 17.66a5.5 5.5 0 1 0 5.28-8.6Z","M12 17.66L12 22"],"code":[["polyline",{"points":"16 18 22 12 16 6"}],["polyline",{"points":"8 6 2 12 8 18"}]],"codexml":["m18 16 4-4-4-4","m6 8-4 4 4 4","m14.5 4-5 16"],"codepen":[["polygon",{"points":"12 2 22 8.5 22 15.5 12 22 2 15.5 2 8.5 12 2"}],["line",{"x1":"12","x2":"12","y1":"22","y2":"15.5"}],["polyline",{"points":"22 8.5 12 15.5 2 8.5"}],["polyline",{"points":"2 15.5 12 8.5 22 15.5"}],["line",{"x1":"12","x2":"12","y1":"2","y2":"8.5"}]],"codesandbox":["M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z",["polyline",{"points":"7.5 4.21 12 6.81 16.5 4.21"}],["polyline",{"points":"7.5 19.79 7.5 14.6 3 12"}],["polyline",{"points":"21 12 16.5 14.6 16.5 19.79"}],["polyline",{"points":"3.27 6.96 12 12.01 20.73 6.96"}],["line",{"x1":"12","x2":"12","y1":"22.08","y2":"12"}]],"coffee":["M10 2v2","M14 2v2","M16 8a1 1 0 0 1 1 1v8a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1h14a4 4 0 1 1 0 8h-1","M6 2v2"],"cog":["M12 20a8 8 0 1 0 0-16 8 8 0 0 0 0 16Z","M12 14a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z","M12 2v2","M12 22v-2","m17 20.66-1-1.73","M11 10.27 7 3.34","m20.66 17-1.73-1","m3.34 7 1.73 1","M14 12h8","M2 12h2","m20.66 7-1.73 1","m3.34 17 1.73-1","m17 3.34-1 1.73","m11 13.73-4 6.93"],"coins":[["circle",{"cx":"8","cy":"8","r":"6"}],"M18.09 10.37A6 6 0 1 1 10.34 18","M7 6h1v4","m16.71 13.88.7.71-2.82 2.82"],"columns2":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M12 3v18"],"columns3":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M9 3v18","M15 3v18"],"columns4":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M7.5 3v18","M12 3v18","M16.5 3v18"],"combine":["M10 18H5a3 3 0 0 1-3-3v-1","M14 2a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2","M20 2a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2","m7 21 3-3-3-3",["rect",{"x":"14","y":"14","width":"8","height":"8","rx":"2"}],["rect",{"x":"2","y":"2","width":"8","height":"8","rx":"2"}]],"command":["M15 6v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3V6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3"],"compass":["m16.24 7.76-1.804 5.411a2 2 0 0 1-1.265 1.265L7.76 16.24l1.804-5.411a2 2 0 0 1 1.265-1.265z",["circle",{"cx":"12","cy":"12","r":"10"}]],"component":["M15.536 11.293a1 1 0 0 0 0 1.414l2.376 2.377a1 1 0 0 0 1.414 0l2.377-2.377a1 1 0 0 0 0-1.414l-2.377-2.377a1 1 0 0 0-1.414 0z","M2.297 11.293a1 1 0 0 0 0 1.414l2.377 2.377a1 1 0 0 0 1.414 0l2.377-2.377a1 1 0 0 0 0-1.414L6.088 8.916a1 1 0 0 0-1.414 0z","M8.916 17.912a1 1 0 0 0 0 1.415l2.377 2.376a1 1 0 0 0 1.414 0l2.377-2.376a1 1 0 0 0 0-1.415l-2.377-2.376a1 1 0 0 0-1.414 0z","M8.916 4.674a1 1 0 0 0 0 1.414l2.377 2.376a1 1 0 0 0 1.414 0l2.377-2.376a1 1 0 0 0 0-1.414l-2.377-2.377a1 1 0 0 0-1.414 0z"],"computer":[["rect",{"width":"14","height":"8","x":"5","y":"2","rx":"2"}],["rect",{"width":"20","height":"8","x":"2","y":"14","rx":"2"}],"M6 18h2","M12 18h6"],"conciergebell":["M3 20a1 1 0 0 1-1-1v-1a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v1a1 1 0 0 1-1 1Z","M20 16a8 8 0 1 0-16 0","M12 4v4","M10 4h4"],"cone":["m20.9 18.55-8-15.98a1 1 0 0 0-1.8 0l-8 15.98",["ellipse",{"cx":"12","cy":"19","rx":"9","ry":"3"}]],"construction":[["rect",{"x":"2","y":"6","width":"20","height":"8","rx":"1"}],"M17 14v7","M7 14v7","M17 3v3","M7 3v3","M10 14 2.3 6.3","m14 6 7.7 7.7","m8 6 8 8"],"contact":["M16 2v2","M7 22v-2a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v2","M8 2v2",["circle",{"cx":"12","cy":"11","r":"3"}],["rect",{"x":"3","y":"4","width":"18","height":"18","rx":"2"}]],"contactround":["M16 2v2","M17.915 22a6 6 0 0 0-12 0","M8 2v2",["circle",{"cx":"12","cy":"12","r":"4"}],["rect",{"x":"3","y":"4","width":"18","height":"18","rx":"2"}]],"container":["M22 7.7c0-.6-.4-1.2-.8-1.5l-6.3-3.9a1.72 1.72 0 0 0-1.7 0l-10.3 6c-.5.2-.9.8-.9 1.4v6.6c0 .5.4 1.2.8 1.5l6.3 3.9a1.72 1.72 0 0 0 1.7 0l10.3-6c.5-.3.9-1 .9-1.5Z","M10 21.9V14L2.1 9.1","m10 14 11.9-6.9","M14 19.8v-8.1","M18 17.5V9.4"],"contrast":[["circle",{"cx":"12","cy":"12","r":"10"}],"M12 18a6 6 0 0 0 0-12v12z"],"cookie":["M12 2a10 10 0 1 0 10 10 4 4 0 0 1-5-5 4 4 0 0 1-5-5","M8.5 8.5v.01","M16 15.5v.01","M12 12v.01","M11 17v.01","M7 14v.01"],"cookingpot":["M2 12h20","M20 12v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8","m4 8 16-4","m8.86 6.78-.45-1.81a2 2 0 0 1 1.45-2.43l1.94-.48a2 2 0 0 1 2.43 1.46l.45 1.8"],"copy":[["rect",{"width":"14","height":"14","x":"8","y":"8","rx":"2","ry":"2"}],"M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"],"copycheck":["m12 15 2 2 4-4",["rect",{"width":"14","height":"14","x":"8","y":"8","rx":"2","ry":"2"}],"M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"],"copyminus":[["line",{"x1":"12","x2":"18","y1":"15","y2":"15"}],["rect",{"width":"14","height":"14","x":"8","y":"8","rx":"2","ry":"2"}],"M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"],"copyplus":[["line",{"x1":"15","x2":"15","y1":"12","y2":"18"}],["line",{"x1":"12","x2":"18","y1":"15","y2":"15"}],["rect",{"width":"14","height":"14","x":"8","y":"8","rx":"2","ry":"2"}],"M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"],"copyslash":[["line",{"x1":"12","x2":"18","y1":"18","y2":"12"}],["rect",{"width":"14","height":"14","x":"8","y":"8","rx":"2","ry":"2"}],"M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"],"copyx":[["line",{"x1":"12","x2":"18","y1":"12","y2":"18"}],["line",{"x1":"12","x2":"18","y1":"18","y2":"12"}],["rect",{"width":"14","height":"14","x":"8","y":"8","rx":"2","ry":"2"}],"M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"],"copyleft":[["circle",{"cx":"12","cy":"12","r":"10"}],"M9.17 14.83a4 4 0 1 0 0-5.66"],"copyright":[["circle",{"cx":"12","cy":"12","r":"10"}],"M14.83 14.83a4 4 0 1 1 0-5.66"],"cornerdownleft":[["polyline",{"points":"9 10 4 15 9 20"}],"M20 4v7a4 4 0 0 1-4 4H4"],"cornerdownright":[["polyline",{"points":"15 10 20 15 15 20"}],"M4 4v7a4 4 0 0 0 4 4h12"],"cornerleftdown":[["polyline",{"points":"14 15 9 20 4 15"}],"M20 4h-7a4 4 0 0 0-4 4v12"],"cornerleftup":[["polyline",{"points":"14 9 9 4 4 9"}],"M20 20h-7a4 4 0 0 1-4-4V4"],"cornerrightdown":[["polyline",{"points":"10 15 15 20 20 15"}],"M4 4h7a4 4 0 0 1 4 4v12"],"cornerrightup":[["polyline",{"points":"10 9 15 4 20 9"}],"M4 20h7a4 4 0 0 0 4-4V4"],"cornerupleft":[["polyline",{"points":"9 14 4 9 9 4"}],"M20 20v-7a4 4 0 0 0-4-4H4"],"cornerupright":[["polyline",{"points":"15 14 20 9 15 4"}],"M4 20v-7a4 4 0 0 1 4-4h12"],"cpu":[["rect",{"width":"16","height":"16","x":"4","y":"4","rx":"2"}],["rect",{"width":"6","height":"6","x":"9","y":"9","rx":"1"}],"M15 2v2","M15 20v2","M2 15h2","M2 9h2","M20 15h2","M20 9h2","M9 2v2","M9 20v2"],"creativecommons":[["circle",{"cx":"12","cy":"12","r":"10"}],"M10 9.3a2.8 2.8 0 0 0-3.5 1 3.1 3.1 0 0 0 0 3.4 2.7 2.7 0 0 0 3.5 1","M17 9.3a2.8 2.8 0 0 0-3.5 1 3.1 3.1 0 0 0 0 3.4 2.7 2.7 0 0 0 3.5 1"],"creditcard":[["rect",{"width":"20","height":"14","x":"2","y":"5","rx":"2"}],["line",{"x1":"2","x2":"22","y1":"10","y2":"10"}]],"croissant":["m4.6 13.11 5.79-3.21c1.89-1.05 4.79 1.78 3.71 3.71l-3.22 5.81C8.8 23.16.79 15.23 4.6 13.11Z","m10.5 9.5-1-2.29C9.2 6.48 8.8 6 8 6H4.5C2.79 6 2 6.5 2 8.5a7.71 7.71 0 0 0 2 4.83","M8 6c0-1.55.24-4-2-4-2 0-2.5 2.17-2.5 4","m14.5 13.5 2.29 1c.73.3 1.21.7 1.21 1.5v3.5c0 1.71-.5 2.5-2.5 2.5a7.71 7.71 0 0 1-4.83-2","M18 16c1.55 0 4-.24 4 2 0 2-2.17 2.5-4 2.5"],"crop":["M6 2v14a2 2 0 0 0 2 2h14","M18 22V8a2 2 0 0 0-2-2H2"],"cross":["M4 9a2 2 0 0 0-2 2v2a2 2 0 0 0 2 2h4a1 1 0 0 1 1 1v4a2 2 0 0 0 2 2h2a2 2 0 0 0 2-2v-4a1 1 0 0 1 1-1h4a2 2 0 0 0 2-2v-2a2 2 0 0 0-2-2h-4a1 1 0 0 1-1-1V4a2 2 0 0 0-2-2h-2a2 2 0 0 0-2 2v4a1 1 0 0 1-1 1z"],"crosshair":[["circle",{"cx":"12","cy":"12","r":"10"}],["line",{"x1":"22","x2":"18","y1":"12","y2":"12"}],["line",{"x1":"6","x2":"2","y1":"12","y2":"12"}],["line",{"x1":"12","x2":"12","y1":"6","y2":"2"}],["line",{"x1":"12","x2":"12","y1":"22","y2":"18"}]],"crown":["M11.562 3.266a.5.5 0 0 1 .876 0L15.39 8.87a1 1 0 0 0 1.516.294L21.183 5.5a.5.5 0 0 1 .798.519l-2.834 10.246a1 1 0 0 1-.956.734H5.81a1 1 0 0 1-.957-.734L2.02 6.02a.5.5 0 0 1 .798-.519l4.276 3.664a1 1 0 0 0 1.516-.294z","M5 21h14"],"cuboid":["m21.12 6.4-6.05-4.06a2 2 0 0 0-2.17-.05L2.95 8.41a2 2 0 0 0-.95 1.7v5.82a2 2 0 0 0 .88 1.66l6.05 4.07a2 2 0 0 0 2.17.05l9.95-6.12a2 2 0 0 0 .95-1.7V8.06a2 2 0 0 0-.88-1.66Z","M10 22v-8L2.25 9.15","m10 14 11.77-6.87"],"cupsoda":["m6 8 1.75 12.28a2 2 0 0 0 2 1.72h4.54a2 2 0 0 0 2-1.72L18 8","M5 8h14","M7 15a6.47 6.47 0 0 1 5 0 6.47 6.47 0 0 0 5 0","m12 8 1-6h2"],"currency":[["circle",{"cx":"12","cy":"12","r":"8"}],["line",{"x1":"3","x2":"6","y1":"3","y2":"6"}],["line",{"x1":"21","x2":"18","y1":"3","y2":"6"}],["line",{"x1":"3","x2":"6","y1":"21","y2":"18"}],["line",{"x1":"21","x2":"18","y1":"21","y2":"18"}]],"cylinder":[["ellipse",{"cx":"12","cy":"5","rx":"9","ry":"3"}],"M3 5v14a9 3 0 0 0 18 0V5"],"dam":["M11 11.31c1.17.56 1.54 1.69 3.5 1.69 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1","M11.75 18c.35.5 1.45 1 2.75 1 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1","M2 10h4","M2 14h4","M2 18h4","M2 6h4","M7 3a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h4a1 1 0 0 0 1-1L10 4a1 1 0 0 0-1-1z"],"database":[["ellipse",{"cx":"12","cy":"5","rx":"9","ry":"3"}],"M3 5V19A9 3 0 0 0 21 19V5","M3 12A9 3 0 0 0 21 12"],"databasebackup":[["ellipse",{"cx":"12","cy":"5","rx":"9","ry":"3"}],"M3 12a9 3 0 0 0 5 2.69","M21 9.3V5","M3 5v14a9 3 0 0 0 6.47 2.88","M12 12v4h4","M13 20a5 5 0 0 0 9-3 4.5 4.5 0 0 0-4.5-4.5c-1.33 0-2.54.54-3.41 1.41L12 16"],"databasezap":[["ellipse",{"cx":"12","cy":"5","rx":"9","ry":"3"}],"M3 5V19A9 3 0 0 0 15 21.84","M21 5V8","M21 12L18 17H22L19 22","M3 12A9 3 0 0 0 14.59 14.87"],"delete":["M10 5a2 2 0 0 0-1.344.519l-6.328 5.74a1 1 0 0 0 0 1.481l6.328 5.741A2 2 0 0 0 10 19h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2z","m12 9 6 6","m18 9-6 6"],"dessert":[["circle",{"cx":"12","cy":"4","r":"2"}],"M10.2 3.2C5.5 4 2 8.1 2 13a2 2 0 0 0 4 0v-1a2 2 0 0 1 4 0v4a2 2 0 0 0 4 0v-4a2 2 0 0 1 4 0v1a2 2 0 0 0 4 0c0-4.9-3.5-9-8.2-9.8","M3.2 14.8a9 9 0 0 0 17.6 0"],"diameter":[["circle",{"cx":"19","cy":"19","r":"2"}],["circle",{"cx":"5","cy":"5","r":"2"}],"M6.48 3.66a10 10 0 0 1 13.86 13.86","m6.41 6.41 11.18 11.18","M3.66 6.48a10 10 0 0 0 13.86 13.86"],"diamond":["M2.7 10.3a2.41 2.41 0 0 0 0 3.41l7.59 7.59a2.41 2.41 0 0 0 3.41 0l7.59-7.59a2.41 2.41 0 0 0 0-3.41l-7.59-7.59a2.41 2.41 0 0 0-3.41 0Z"],"diamondminus":["M2.7 10.3a2.41 2.41 0 0 0 0 3.41l7.59 7.59a2.41 2.41 0 0 0 3.41 0l7.59-7.59a2.41 2.41 0 0 0 0-3.41L13.7 2.71a2.41 2.41 0 0 0-3.41 0z","M8 12h8"],"diamondpercent":["M2.7 10.3a2.41 2.41 0 0 0 0 3.41l7.59 7.59a2.41 2.41 0 0 0 3.41 0l7.59-7.59a2.41 2.41 0 0 0 0-3.41L13.7 2.71a2.41 2.41 0 0 0-3.41 0Z","M9.2 9.2h.01","m14.5 9.5-5 5","M14.7 14.8h.01"],"diamondplus":["M12 8v8","M2.7 10.3a2.41 2.41 0 0 0 0 3.41l7.59 7.59a2.41 2.41 0 0 0 3.41 0l7.59-7.59a2.41 2.41 0 0 0 0-3.41L13.7 2.71a2.41 2.41 0 0 0-3.41 0z","M8 12h8"],"dice1":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2","ry":"2"}],"M12 12h.01"],"dice2":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2","ry":"2"}],"M15 9h.01","M9 15h.01"],"dice3":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2","ry":"2"}],"M16 8h.01","M12 12h.01","M8 16h.01"],"dice4":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2","ry":"2"}],"M16 8h.01","M8 8h.01","M8 16h.01","M16 16h.01"],"dice5":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2","ry":"2"}],"M16 8h.01","M8 8h.01","M8 16h.01","M16 16h.01","M12 12h.01"],"dice6":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2","ry":"2"}],"M16 8h.01","M16 12h.01","M16 16h.01","M8 8h.01","M8 12h.01","M8 16h.01"],"dices":[["rect",{"width":"12","height":"12","x":"2","y":"10","rx":"2","ry":"2"}],"m17.92 14 3.5-3.5a2.24 2.24 0 0 0 0-3l-5-4.92a2.24 2.24 0 0 0-3 0L10 6","M6 18h.01","M10 14h.01","M15 6h.01","M18 9h.01"],"diff":["M12 3v14","M5 10h14","M5 21h14"],"disc":[["circle",{"cx":"12","cy":"12","r":"10"}],["circle",{"cx":"12","cy":"12","r":"2"}]],"disc2":[["circle",{"cx":"12","cy":"12","r":"10"}],["circle",{"cx":"12","cy":"12","r":"4"}],"M12 12h.01"],"disc3":[["circle",{"cx":"12","cy":"12","r":"10"}],"M6 12c0-1.7.7-3.2 1.8-4.2",["circle",{"cx":"12","cy":"12","r":"2"}],"M18 12c0 1.7-.7 3.2-1.8 4.2"],"discalbum":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],["circle",{"cx":"12","cy":"12","r":"5"}],"M12 12h.01"],"divide":[["circle",{"cx":"12","cy":"6","r":"1"}],["line",{"x1":"5","x2":"19","y1":"12","y2":"12"}],["circle",{"cx":"12","cy":"18","r":"1"}]],"dna":["m10 16 1.5 1.5","m14 8-1.5-1.5","M15 2c-1.798 1.998-2.518 3.995-2.807 5.993","m16.5 10.5 1 1","m17 6-2.891-2.891","M2 15c6.667-6 13.333 0 20-6","m20 9 .891.891","M3.109 14.109 4 15","m6.5 12.5 1 1","m7 18 2.891 2.891","M9 22c1.798-1.998 2.518-3.995 2.807-5.993"],"dnaoff":["M15 2c-1.35 1.5-2.092 3-2.5 4.5L14 8","m17 6-2.891-2.891","M2 15c3.333-3 6.667-3 10-3","m2 2 20 20","m20 9 .891.891","M22 9c-1.5 1.35-3 2.092-4.5 2.5l-1-1","M3.109 14.109 4 15","m6.5 12.5 1 1","m7 18 2.891 2.891","M9 22c1.35-1.5 2.092-3 2.5-4.5L10 16"],"dock":["M2 8h20",["rect",{"width":"20","height":"16","x":"2","y":"4","rx":"2"}],"M6 16h12"],"dog":["M11.25 16.25h1.5L12 17z","M16 14v.5","M4.42 11.247A13.152 13.152 0 0 0 4 14.556C4 18.728 7.582 21 12 21s8-2.272 8-6.444a11.702 11.702 0 0 0-.493-3.309","M8 14v.5","M8.5 8.5c-.384 1.05-1.083 2.028-2.344 2.5-1.931.722-3.576-.297-3.656-1-.113-.994 1.177-6.53 4-7 1.923-.321 3.651.845 3.651 2.235A7.497 7.497 0 0 1 14 5.277c0-1.39 1.844-2.598 3.767-2.277 2.823.47 4.113 6.006 4 7-.08.703-1.725 1.722-3.656 1-1.261-.472-1.855-1.45-2.239-2.5"],"dollarsign":[["line",{"x1":"12","x2":"12","y1":"2","y2":"22"}],"M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"],"donut":["M20.5 10a2.5 2.5 0 0 1-2.4-3H18a2.95 2.95 0 0 1-2.6-4.4 10 10 0 1 0 6.3 7.1c-.3.2-.8.3-1.2.3",["circle",{"cx":"12","cy":"12","r":"3"}]],"doorclosed":["M18 20V6a2 2 0 0 0-2-2H8a2 2 0 0 0-2 2v14","M2 20h20","M14 12v.01"],"dooropen":["M13 4h3a2 2 0 0 1 2 2v14","M2 20h3","M13 20h9","M10 12v.01","M13 4.562v16.157a1 1 0 0 1-1.242.97L5 20V5.562a2 2 0 0 1 1.515-1.94l4-1A2 2 0 0 1 13 4.561Z"],"dot":[["circle",{"cx":"12.1","cy":"12.1","r":"1"}]],"download":["M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4",["polyline",{"points":"7 10 12 15 17 10"}],["line",{"x1":"12","x2":"12","y1":"15","y2":"3"}]],"draftingcompass":["m12.99 6.74 1.93 3.44","M19.136 12a10 10 0 0 1-14.271 0","m21 21-2.16-3.84","m3 21 8.02-14.26",["circle",{"cx":"12","cy":"5","r":"2"}]],"drama":["M10 11h.01","M14 6h.01","M18 6h.01","M6.5 13.1h.01","M22 5c0 9-4 12-6 12s-6-3-6-12c0-2 2-3 6-3s6 1 6 3","M17.4 9.9c-.8.8-2 .8-2.8 0","M10.1 7.1C9 7.2 7.7 7.7 6 8.6c-3.5 2-4.7 3.9-3.7 5.6 4.5 7.8 9.5 8.4 11.2 7.4.9-.5 1.9-2.1 1.9-4.7","M9.1 16.5c.3-1.1 1.4-1.7 2.4-1.4"],"dribbble":[["circle",{"cx":"12","cy":"12","r":"10"}],"M19.13 5.09C15.22 9.14 10 10.44 2.25 10.94","M21.75 12.84c-6.62-1.41-12.14 1-16.38 6.32","M8.56 2.75c4.37 6 6 9.42 8 17.72"],"drill":["M10 18a1 1 0 0 1 1 1v2a1 1 0 0 1-1 1H5a3 3 0 0 1-3-3 1 1 0 0 1 1-1z","M13 10H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1l-.81 3.242a1 1 0 0 1-.97.758H8","M14 4h3a1 1 0 0 1 1 1v2a1 1 0 0 1-1 1h-3","M18 6h4","m5 10-2 8","m7 18 2-8"],"droplet":["M12 22a7 7 0 0 0 7-7c0-2-1-3.9-3-5.5s-3.5-4-4-6.5c-.5 2.5-2 4.9-4 6.5C6 11.1 5 13 5 15a7 7 0 0 0 7 7z"],"dropletoff":["M18.715 13.186C18.29 11.858 17.384 10.607 16 9.5c-2-1.6-3.5-4-4-6.5a10.7 10.7 0 0 1-.884 2.586","m2 2 20 20","M8.795 8.797A11 11 0 0 1 8 9.5C6 11.1 5 13 5 15a7 7 0 0 0 13.222 3.208"],"droplets":["M7 16.3c2.2 0 4-1.83 4-4.05 0-1.16-.57-2.26-1.71-3.19S7.29 6.75 7 5.3c-.29 1.45-1.14 2.84-2.29 3.76S3 11.1 3 12.25c0 2.22 1.8 4.05 4 4.05z","M12.56 6.6A10.97 10.97 0 0 0 14 3.02c.5 2.5 2 4.9 4 6.5s3 3.5 3 5.5a6.98 6.98 0 0 1-11.91 4.97"],"drum":["m2 2 8 8","m22 2-8 8",["ellipse",{"cx":"12","cy":"9","rx":"10","ry":"5"}],"M7 13.4v7.9","M12 14v8","M17 13.4v7.9","M2 9v8a10 5 0 0 0 20 0V9"],"drumstick":["M15.4 15.63a7.875 6 135 1 1 6.23-6.23 4.5 3.43 135 0 0-6.23 6.23","m8.29 12.71-2.6 2.6a2.5 2.5 0 1 0-1.65 4.65A2.5 2.5 0 1 0 8.7 18.3l2.59-2.59"],"dumbbell":["M14.4 14.4 9.6 9.6","M18.657 21.485a2 2 0 1 1-2.829-2.828l-1.767 1.768a2 2 0 1 1-2.829-2.829l6.364-6.364a2 2 0 1 1 2.829 2.829l-1.768 1.767a2 2 0 1 1 2.828 2.829z","m21.5 21.5-1.4-1.4","M3.9 3.9 2.5 2.5","M6.404 12.768a2 2 0 1 1-2.829-2.829l1.768-1.767a2 2 0 1 1-2.828-2.829l2.828-2.828a2 2 0 1 1 2.829 2.828l1.767-1.768a2 2 0 1 1 2.829 2.829z"],"ear":["M6 8.5a6.5 6.5 0 1 1 13 0c0 6-6 6-6 10a3.5 3.5 0 1 1-7 0","M15 8.5a2.5 2.5 0 0 0-5 0v1a2 2 0 1 1 0 4"],"earoff":["M6 18.5a3.5 3.5 0 1 0 7 0c0-1.57.92-2.52 2.04-3.46","M6 8.5c0-.75.13-1.47.36-2.14","M8.8 3.15A6.5 6.5 0 0 1 19 8.5c0 1.63-.44 2.81-1.09 3.76","M12.5 6A2.5 2.5 0 0 1 15 8.5M10 13a2 2 0 0 0 1.82-1.18",["line",{"x1":"2","x2":"22","y1":"2","y2":"22"}]],"earth":["M21.54 15H17a2 2 0 0 0-2 2v4.54","M7 3.34V5a3 3 0 0 0 3 3a2 2 0 0 1 2 2c0 1.1.9 2 2 2a2 2 0 0 0 2-2c0-1.1.9-2 2-2h3.17","M11 21.95V18a2 2 0 0 0-2-2a2 2 0 0 1-2-2v-1a2 2 0 0 0-2-2H2.05",["circle",{"cx":"12","cy":"12","r":"10"}]],"earthlock":["M7 3.34V5a3 3 0 0 0 3 3","M11 21.95V18a2 2 0 0 0-2-2 2 2 0 0 1-2-2v-1a2 2 0 0 0-2-2H2.05","M21.54 15H17a2 2 0 0 0-2 2v4.54","M12 2a10 10 0 1 0 9.54 13","M20 6V4a2 2 0 1 0-4 0v2",["rect",{"width":"8","height":"5","x":"14","y":"6","rx":"1"}]],"eclipse":[["circle",{"cx":"12","cy":"12","r":"10"}],"M12 2a7 7 0 1 0 10 10"],"egg":["M12 22c6.23-.05 7.87-5.57 7.5-10-.36-4.34-3.95-9.96-7.5-10-3.55.04-7.14 5.66-7.5 10-.37 4.43 1.27 9.95 7.5 10z"],"eggfried":[["circle",{"cx":"11.5","cy":"12.5","r":"3.5"}],"M3 8c0-3.5 2.5-6 6.5-6 5 0 4.83 3 7.5 5s5 2 5 6c0 4.5-2.5 6.5-7 6.5-2.5 0-2.5 2.5-6 2.5s-7-2-7-5.5c0-3 1.5-3 1.5-5C3.5 10 3 9 3 8Z"],"eggoff":["M6.399 6.399C5.362 8.157 4.65 10.189 4.5 12c-.37 4.43 1.27 9.95 7.5 10 3.256-.026 5.259-1.547 6.375-3.625","M19.532 13.875A14.07 14.07 0 0 0 19.5 12c-.36-4.34-3.95-9.96-7.5-10-1.04.012-2.082.502-3.046 1.297",["line",{"x1":"2","x2":"22","y1":"2","y2":"22"}]],"ellipsis":[["circle",{"cx":"12","cy":"12","r":"1"}],["circle",{"cx":"19","cy":"12","r":"1"}],["circle",{"cx":"5","cy":"12","r":"1"}]],"ellipsisvertical":[["circle",{"cx":"12","cy":"12","r":"1"}],["circle",{"cx":"12","cy":"5","r":"1"}],["circle",{"cx":"12","cy":"19","r":"1"}]],"equal":[["line",{"x1":"5","x2":"19","y1":"9","y2":"9"}],["line",{"x1":"5","x2":"19","y1":"15","y2":"15"}]],"equalapproximately":["M5 15a6.5 6.5 0 0 1 7 0 6.5 6.5 0 0 0 7 0","M5 9a6.5 6.5 0 0 1 7 0 6.5 6.5 0 0 0 7 0"],"equalnot":[["line",{"x1":"5","x2":"19","y1":"9","y2":"9"}],["line",{"x1":"5","x2":"19","y1":"15","y2":"15"}],["line",{"x1":"19","x2":"5","y1":"5","y2":"19"}]],"eraser":["m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21","M22 21H7","m5 11 9 9"],"ethernetport":["m15 20 3-3h2a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h2l3 3z","M6 8v1","M10 8v1","M14 8v1","M18 8v1"],"euro":["M4 10h12","M4 14h9","M19 6a7.7 7.7 0 0 0-5.2-2A7.9 7.9 0 0 0 6 12c0 4.4 3.5 8 7.8 8 2 0 3.8-.8 5.2-2"],"expand":["m21 21-6-6m6 6v-4.8m0 4.8h-4.8","M3 16.2V21m0 0h4.8M3 21l6-6","M21 7.8V3m0 0h-4.8M21 3l-6 6","M3 7.8V3m0 0h4.8M3 3l6 6"],"externallink":["M15 3h6v6","M10 14 21 3","M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"],"eye":["M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0",["circle",{"cx":"12","cy":"12","r":"3"}]],"eyeclosed":["m15 18-.722-3.25","M2 8a10.645 10.645 0 0 0 20 0","m20 15-1.726-2.05","m4 15 1.726-2.05","m9 18 .722-3.25"],"eyeoff":["M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49","M14.084 14.158a3 3 0 0 1-4.242-4.242","M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143","m2 2 20 20"],"facebook":["M18 2h-3a5 5 0 0 0-5 5v3H7v4h3v8h4v-8h3l1-4h-4V7a1 1 0 0 1 1-1h3z"],"factory":["M2 20a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8l-7 5V8l-7 5V4a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z","M17 18h1","M12 18h1","M7 18h1"],"fan":["M10.827 16.379a6.082 6.082 0 0 1-8.618-7.002l5.412 1.45a6.082 6.082 0 0 1 7.002-8.618l-1.45 5.412a6.082 6.082 0 0 1 8.618 7.002l-5.412-1.45a6.082 6.082 0 0 1-7.002 8.618l1.45-5.412Z","M12 12v.01"],"fastforward":[["polygon",{"points":"13 19 22 12 13 5 13 19"}],["polygon",{"points":"2 19 11 12 2 5 2 19"}]],"feather":["M12.67 19a2 2 0 0 0 1.416-.588l6.154-6.172a6 6 0 0 0-8.49-8.49L5.586 9.914A2 2 0 0 0 5 11.328V18a1 1 0 0 0 1 1z","M16 8 2 22","M17.5 15H9"],"fence":["M4 3 2 5v15c0 .6.4 1 1 1h2c.6 0 1-.4 1-1V5Z","M6 8h4","M6 18h4","m12 3-2 2v15c0 .6.4 1 1 1h2c.6 0 1-.4 1-1V5Z","M14 8h4","M14 18h4","m20 3-2 2v15c0 .6.4 1 1 1h2c.6 0 1-.4 1-1V5Z"],"ferriswheel":[["circle",{"cx":"12","cy":"12","r":"2"}],"M12 2v4","m6.8 15-3.5 2","m20.7 7-3.5 2","M6.8 9 3.3 7","m20.7 17-3.5-2","m9 22 3-8 3 8","M8 22h8","M18 18.7a9 9 0 1 0-12 0"],"figma":["M5 5.5A3.5 3.5 0 0 1 8.5 2H12v7H8.5A3.5 3.5 0 0 1 5 5.5z","M12 2h3.5a3.5 3.5 0 1 1 0 7H12V2z","M12 12.5a3.5 3.5 0 1 1 7 0 3.5 3.5 0 1 1-7 0z","M5 19.5A3.5 3.5 0 0 1 8.5 16H12v3.5a3.5 3.5 0 1 1-7 0z","M5 12.5A3.5 3.5 0 0 1 8.5 9H12v7H8.5A3.5 3.5 0 0 1 5 12.5z"],"file":["M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z","M14 2v4a2 2 0 0 0 2 2h4"],"filearchive":["M10 12v-1","M10 18v-2","M10 7V6","M14 2v4a2 2 0 0 0 2 2h4","M15.5 22H18a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v16a2 2 0 0 0 .274 1.01",["circle",{"cx":"10","cy":"20","r":"2"}]],"fileaudio":["M17.5 22h.5a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v3","M14 2v4a2 2 0 0 0 2 2h4","M2 19a2 2 0 1 1 4 0v1a2 2 0 1 1-4 0v-4a6 6 0 0 1 12 0v4a2 2 0 1 1-4 0v-1a2 2 0 1 1 4 0"],"fileaudio2":["M4 22h14a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v2","M14 2v4a2 2 0 0 0 2 2h4",["circle",{"cx":"3","cy":"17","r":"1"}],"M2 17v-3a4 4 0 0 1 8 0v3",["circle",{"cx":"9","cy":"17","r":"1"}]],"fileaxis3d":["M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z","M14 2v4a2 2 0 0 0 2 2h4","m8 18 4-4","M8 10v8h8"],"filebadge":["M12 22h6a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v3","M14 2v4a2 2 0 0 0 2 2h4","M5 17a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z","M7 16.5 8 22l-3-1-3 1 1-5.5"],"filebadge2":["M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z",["circle",{"cx":"12","cy":"10","r":"3"}],"M14 2v4a2 2 0 0 0 2 2h4","m14 12.5 1 5.5-3-1-3 1 1-5.5"],"filebox":["M14.5 22H18a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v4","M14 2v4a2 2 0 0 0 2 2h4","M3 13.1a2 2 0 0 0-1 1.76v3.24a2 2 0 0 0 .97 1.78L6 21.7a2 2 0 0 0 2.03.01L11 19.9a2 2 0 0 0 1-1.76V14.9a2 2 0 0 0-.97-1.78L8 11.3a2 2 0 0 0-2.03-.01Z","M7 17v5","M11.7 14.2 7 17l-4.7-2.8"],"filechartcolumn":["M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z","M14 2v4a2 2 0 0 0 2 2h4","M8 18v-1","M12 18v-6","M16 18v-3"],"filechartcolumnincreasing":["M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z","M14 2v4a2 2 0 0 0 2 2h4","M8 18v-2","M12 18v-4","M16 18v-6"],"filechartline":["M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z","M14 2v4a2 2 0 0 0 2 2h4","m16 13-3.5 3.5-2-2L8 17"],"filechartpie":["M14 2v4a2 2 0 0 0 2 2h4","M16 22h2a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v3.5","M4.017 11.512a6 6 0 1 0 8.466 8.475","M9 16a1 1 0 0 1-1-1v-4c0-.552.45-1.008.995-.917a6 6 0 0 1 4.922 4.922c.091.544-.365.995-.917.995z"],"filecheck":["M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z","M14 2v4a2 2 0 0 0 2 2h4","m9 15 2 2 4-4"],"filecheck2":["M4 22h14a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v4","M14 2v4a2 2 0 0 0 2 2h4","m3 15 2 2 4-4"],"fileclock":["M16 22h2a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v3","M14 2v4a2 2 0 0 0 2 2h4",["circle",{"cx":"8","cy":"16","r":"6"}],"M9.5 17.5 8 16.25V14"],"filecode":["M10 12.5 8 15l2 2.5","m14 12.5 2 2.5-2 2.5","M14 2v4a2 2 0 0 0 2 2h4","M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7z"],"filecode2":["M4 22h14a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v4","M14 2v4a2 2 0 0 0 2 2h4","m5 12-3 3 3 3","m9 18 3-3-3-3"],"filecog":["M14 2v4a2 2 0 0 0 2 2h4","m3.2 12.9-.9-.4","m3.2 15.1-.9.4","M4.677 21.5a2 2 0 0 0 1.313.5H18a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v2.5","m4.9 11.2-.4-.9","m4.9 16.8-.4.9","m7.5 10.3-.4.9","m7.5 17.7-.4-.9","m9.7 12.5-.9.4","m9.7 15.5-.9-.4",["circle",{"cx":"6","cy":"14","r":"3"}]],"filediff":["M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z","M9 10h6","M12 13V7","M9 17h6"],"filedigit":["M4 22h14a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v4","M14 2v4a2 2 0 0 0 2 2h4",["rect",{"width":"4","height":"6","x":"2","y":"12","rx":"2"}],"M10 12h2v6","M10 18h4"],"filedown":["M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z","M14 2v4a2 2 0 0 0 2 2h4","M12 18v-6","m9 15 3 3 3-3"],"fileheart":["M4 22h14a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v2","M14 2v4a2 2 0 0 0 2 2h4","M10.29 10.7a2.43 2.43 0 0 0-2.66-.52c-.29.12-.56.3-.78.53l-.35.34-.35-.34a2.43 2.43 0 0 0-2.65-.53c-.3.12-.56.3-.79.53-.95.94-1 2.53.2 3.74L6.5 18l3.6-3.55c1.2-1.21 1.14-2.8.19-3.74Z"],"fileimage":["M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z","M14 2v4a2 2 0 0 0 2 2h4",["circle",{"cx":"10","cy":"12","r":"2"}],"m20 17-1.296-1.296a2.41 2.41 0 0 0-3.408 0L9 22"],"fileinput":["M4 22h14a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v4","M14 2v4a2 2 0 0 0 2 2h4","M2 15h10","m9 18 3-3-3-3"],"filejson":["M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z","M14 2v4a2 2 0 0 0 2 2h4","M10 12a1 1 0 0 0-1 1v1a1 1 0 0 1-1 1 1 1 0 0 1 1 1v1a1 1 0 0 0 1 1","M14 18a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1 1 1 0 0 1-1-1v-1a1 1 0 0 0-1-1"],"filejson2":["M4 22h14a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v4","M14 2v4a2 2 0 0 0 2 2h4","M4 12a1 1 0 0 0-1 1v1a1 1 0 0 1-1 1 1 1 0 0 1 1 1v1a1 1 0 0 0 1 1","M8 18a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1 1 1 0 0 1-1-1v-1a1 1 0 0 0-1-1"],"filekey":["M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z",["circle",{"cx":"10","cy":"16","r":"2"}],"m16 10-4.5 4.5","m15 11 1 1"],"filekey2":["M4 22h14a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v6","M14 2v4a2 2 0 0 0 2 2h4",["circle",{"cx":"4","cy":"16","r":"2"}],"m10 10-4.5 4.5","m9 11 1 1"],"filelock":["M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z",["rect",{"width":"8","height":"6","x":"8","y":"12","rx":"1"}],"M10 12v-2a2 2 0 1 1 4 0v2"],"filelock2":["M4 22h14a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v1","M14 2v4a2 2 0 0 0 2 2h4",["rect",{"width":"8","height":"5","x":"2","y":"13","rx":"1"}],"M8 13v-2a2 2 0 1 0-4 0v2"],"fileminus":["M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z","M14 2v4a2 2 0 0 0 2 2h4","M9 15h6"],"fileminus2":["M4 22h14a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v4","M14 2v4a2 2 0 0 0 2 2h4","M3 15h6"],"filemusic":["M10.5 22H18a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v8.4","M8 18v-7.7L16 9v7",["circle",{"cx":"14","cy":"16","r":"2"}],["circle",{"cx":"6","cy":"18","r":"2"}]],"fileoutput":["M14 2v4a2 2 0 0 0 2 2h4","M4 7V4a2 2 0 0 1 2-2 2 2 0 0 0-2 2","M4.063 20.999a2 2 0 0 0 2 1L18 22a2 2 0 0 0 2-2V7l-5-5H6","m5 11-3 3","m5 17-3-3h10"],"filepen":["M12.5 22H18a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v9.5","M14 2v4a2 2 0 0 0 2 2h4","M13.378 15.626a1 1 0 1 0-3.004-3.004l-5.01 5.012a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506z"],"filepenline":["m18 5-2.414-2.414A2 2 0 0 0 14.172 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2","M21.378 12.626a1 1 0 0 0-3.004-3.004l-4.01 4.012a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506z","M8 18h1"],"fileplus":["M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z","M14 2v4a2 2 0 0 0 2 2h4","M9 15h6","M12 18v-6"],"fileplus2":["M4 22h14a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v4","M14 2v4a2 2 0 0 0 2 2h4","M3 15h6","M6 12v6"],"filequestion":["M12 17h.01","M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7z","M9.1 9a3 3 0 0 1 5.82 1c0 2-3 3-3 3"],"filescan":["M20 10V7l-5-5H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h4","M14 2v4a2 2 0 0 0 2 2h4","M16 14a2 2 0 0 0-2 2","M20 14a2 2 0 0 1 2 2","M20 22a2 2 0 0 0 2-2","M16 22a2 2 0 0 1-2-2"],"filesearch":["M14 2v4a2 2 0 0 0 2 2h4","M4.268 21a2 2 0 0 0 1.727 1H18a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v3","m9 18-1.5-1.5",["circle",{"cx":"5","cy":"14","r":"3"}]],"filesearch2":["M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z","M14 2v4a2 2 0 0 0 2 2h4",["circle",{"cx":"11.5","cy":"14.5","r":"2.5"}],"M13.3 16.3 15 18"],"filesliders":["M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z","M14 2v4a2 2 0 0 0 2 2h4","M8 12h8","M10 11v2","M8 17h8","M14 16v2"],"filespreadsheet":["M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z","M14 2v4a2 2 0 0 0 2 2h4","M8 13h2","M14 13h2","M8 17h2","M14 17h2"],"filestack":["M21 7h-3a2 2 0 0 1-2-2V2","M21 6v6.5c0 .8-.7 1.5-1.5 1.5h-7c-.8 0-1.5-.7-1.5-1.5v-9c0-.8.7-1.5 1.5-1.5H17Z","M7 8v8.8c0 .3.2.6.4.8.2.2.5.4.8.4H15","M3 12v8.8c0 .3.2.6.4.8.2.2.5.4.8.4H11"],"filesymlink":["m10 18 3-3-3-3","M14 2v4a2 2 0 0 0 2 2h4","M4 11V4a2 2 0 0 1 2-2h9l5 5v13a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h7"],"fileterminal":["M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z","M14 2v4a2 2 0 0 0 2 2h4","m8 16 2-2-2-2","M12 18h4"],"filetext":["M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z","M14 2v4a2 2 0 0 0 2 2h4","M10 9H8","M16 13H8","M16 17H8"],"filetype":["M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z","M14 2v4a2 2 0 0 0 2 2h4","M9 13v-1h6v1","M12 12v6","M11 18h2"],"filetype2":["M4 22h14a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v4","M14 2v4a2 2 0 0 0 2 2h4","M2 13v-1h6v1","M5 12v6","M4 18h2"],"fileup":["M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z","M14 2v4a2 2 0 0 0 2 2h4","M12 12v6","m15 15-3-3-3 3"],"fileuser":["M14 2v4a2 2 0 0 0 2 2h4","M15 18a3 3 0 1 0-6 0","M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7z",["circle",{"cx":"12","cy":"13","r":"2"}]],"filevideo":["M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z","M14 2v4a2 2 0 0 0 2 2h4","m10 11 5 3-5 3v-6Z"],"filevideo2":["M4 22h14a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v4","M14 2v4a2 2 0 0 0 2 2h4",["rect",{"width":"8","height":"6","x":"2","y":"12","rx":"1"}],"m10 15.5 4 2.5v-6l-4 2.5"],"filevolume":["M11 11a5 5 0 0 1 0 6","M14 2v4a2 2 0 0 0 2 2h4","M4 6.765V4a2 2 0 0 1 2-2h9l5 5v13a2 2 0 0 1-2 2H6a2 2 0 0 1-.93-.23","M7 10.51a.5.5 0 0 0-.826-.38l-1.893 1.628A1 1 0 0 1 3.63 12H2.5a.5.5 0 0 0-.5.5v3a.5.5 0 0 0 .5.5h1.129a1 1 0 0 1 .652.242l1.893 1.63a.5.5 0 0 0 .826-.38z"],"filevolume2":["M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z","M14 2v4a2 2 0 0 0 2 2h4","M8 15h.01","M11.5 13.5a2.5 2.5 0 0 1 0 3","M15 12a5 5 0 0 1 0 6"],"filewarning":["M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z","M12 9v4","M12 17h.01"],"filex":["M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z","M14 2v4a2 2 0 0 0 2 2h4","m14.5 12.5-5 5","m9.5 12.5 5 5"],"filex2":["M4 22h14a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v4","M14 2v4a2 2 0 0 0 2 2h4","m8 12.5-5 5","m3 12.5 5 5"],"files":["M20 7h-3a2 2 0 0 1-2-2V2","M9 18a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h7l4 4v10a2 2 0 0 1-2 2Z","M3 7.6v12.8A1.6 1.6 0 0 0 4.6 22h9.8"],"film":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M7 3v18","M3 7.5h4","M3 12h18","M3 16.5h4","M17 3v18","M17 7.5h4","M17 16.5h4"],"filter":[["polygon",{"points":"22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"}]],"filterx":["M13.013 3H2l8 9.46V19l4 2v-8.54l.9-1.055","m22 3-5 5","m17 3 5 5"],"fingerprint":["M12 10a2 2 0 0 0-2 2c0 1.02-.1 2.51-.26 4","M14 13.12c0 2.38 0 6.38-1 8.88","M17.29 21.02c.12-.6.43-2.3.5-3.02","M2 12a10 10 0 0 1 18-6","M2 16h.01","M21.8 16c.2-2 .131-5.354 0-6","M5 19.5C5.5 18 6 15 6 12a6 6 0 0 1 .34-2","M8.65 22c.21-.66.45-1.32.57-2","M9 6.8a6 6 0 0 1 9 5.2v2"],"fireextinguisher":["M15 6.5V3a1 1 0 0 0-1-1h-2a1 1 0 0 0-1 1v3.5","M9 18h8","M18 3h-3","M11 3a6 6 0 0 0-6 6v11","M5 13h4","M17 10a4 4 0 0 0-8 0v10a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2Z"],"fish":["M6.5 12c.94-3.46 4.94-6 8.5-6 3.56 0 6.06 2.54 7 6-.94 3.47-3.44 6-7 6s-7.56-2.53-8.5-6Z","M18 12v.5","M16 17.93a9.77 9.77 0 0 1 0-11.86","M7 10.67C7 8 5.58 5.97 2.73 5.5c-1 1.5-1 5 .23 6.5-1.24 1.5-1.24 5-.23 6.5C5.58 18.03 7 16 7 13.33","M10.46 7.26C10.2 5.88 9.17 4.24 8 3h5.8a2 2 0 0 1 1.98 1.67l.23 1.4","m16.01 17.93-.23 1.4A2 2 0 0 1 13.8 21H9.5a5.96 5.96 0 0 0 1.49-3.98"],"fishoff":["M18 12.47v.03m0-.5v.47m-.475 5.056A6.744 6.744 0 0 1 15 18c-3.56 0-7.56-2.53-8.5-6 .348-1.28 1.114-2.433 2.121-3.38m3.444-2.088A8.802 8.802 0 0 1 15 6c3.56 0 6.06 2.54 7 6-.309 1.14-.786 2.177-1.413 3.058","M7 10.67C7 8 5.58 5.97 2.73 5.5c-1 1.5-1 5 .23 6.5-1.24 1.5-1.24 5-.23 6.5C5.58 18.03 7 16 7 13.33m7.48-4.372A9.77 9.77 0 0 1 16 6.07m0 11.86a9.77 9.77 0 0 1-1.728-3.618","m16.01 17.93-.23 1.4A2 2 0 0 1 13.8 21H9.5a5.96 5.96 0 0 0 1.49-3.98M8.53 3h5.27a2 2 0 0 1 1.98 1.67l.23 1.4M2 2l20 20"],"fishsymbol":["M2 16s9-15 20-4C11 23 2 8 2 8"],"flag":["M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z",["line",{"x1":"4","x2":"4","y1":"22","y2":"15"}]],"flagoff":["M8 2c3 0 5 2 8 2s4-1 4-1v11","M4 22V4","M4 15s1-1 4-1 5 2 8 2",["line",{"x1":"2","x2":"22","y1":"2","y2":"22"}]],"flagtriangleleft":["M17 22V2L7 7l10 5"],"flagtriangleright":["M7 22V2l10 5-10 5"],"flame":["M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"],"flamekindling":["M12 2c1 3 2.5 3.5 3.5 4.5A5 5 0 0 1 17 10a5 5 0 1 1-10 0c0-.3 0-.6.1-.9a2 2 0 1 0 3.3-2C8 4.5 11 2 12 2Z","m5 22 14-4","m5 18 14 4"],"flashlight":["M18 6c0 2-2 2-2 4v10a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2V10c0-2-2-2-2-4V2h12z",["line",{"x1":"6","x2":"18","y1":"6","y2":"6"}],["line",{"x1":"12","x2":"12","y1":"12","y2":"12"}]],"flashlightoff":["M16 16v4a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2V10c0-2-2-2-2-4","M7 2h11v4c0 2-2 2-2 4v1",["line",{"x1":"11","x2":"18","y1":"6","y2":"6"}],["line",{"x1":"2","x2":"22","y1":"2","y2":"22"}]],"flaskconical":["M14 2v6a2 2 0 0 0 .245.96l5.51 10.08A2 2 0 0 1 18 22H6a2 2 0 0 1-1.755-2.96l5.51-10.08A2 2 0 0 0 10 8V2","M6.453 15h11.094","M8.5 2h7"],"flaskconicaloff":["M10 2v2.343","M14 2v6.343","m2 2 20 20","M20 20a2 2 0 0 1-2 2H6a2 2 0 0 1-1.755-2.96l5.227-9.563","M6.453 15H15","M8.5 2h7"],"flaskround":["M10 2v6.292a7 7 0 1 0 4 0V2","M5 15h14","M8.5 2h7"],"fliphorizontal":["M8 3H5a2 2 0 0 0-2 2v14c0 1.1.9 2 2 2h3","M16 3h3a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-3","M12 20v2","M12 14v2","M12 8v2","M12 2v2"],"fliphorizontal2":["m3 7 5 5-5 5V7","m21 7-5 5 5 5V7","M12 20v2","M12 14v2","M12 8v2","M12 2v2"],"flipvertical":["M21 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v3","M21 16v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-3","M4 12H2","M10 12H8","M16 12h-2","M22 12h-2"],"flipvertical2":["m17 3-5 5-5-5h10","m17 21-5-5-5 5h10","M4 12H2","M10 12H8","M16 12h-2","M22 12h-2"],"flower":[["circle",{"cx":"12","cy":"12","r":"3"}],"M12 16.5A4.5 4.5 0 1 1 7.5 12 4.5 4.5 0 1 1 12 7.5a4.5 4.5 0 1 1 4.5 4.5 4.5 4.5 0 1 1-4.5 4.5","M12 7.5V9","M7.5 12H9","M16.5 12H15","M12 16.5V15","m8 8 1.88 1.88","M14.12 9.88 16 8","m8 16 1.88-1.88","M14.12 14.12 16 16"],"flower2":["M12 5a3 3 0 1 1 3 3m-3-3a3 3 0 1 0-3 3m3-3v1M9 8a3 3 0 1 0 3 3M9 8h1m5 0a3 3 0 1 1-3 3m3-3h-1m-2 3v-1",["circle",{"cx":"12","cy":"8","r":"2"}],"M12 10v12","M12 22c4.2 0 7-1.667 7-5-4.2 0-7 1.667-7 5Z","M12 22c-4.2 0-7-1.667-7-5 4.2 0 7 1.667 7 5Z"],"focus":[["circle",{"cx":"12","cy":"12","r":"3"}],"M3 7V5a2 2 0 0 1 2-2h2","M17 3h2a2 2 0 0 1 2 2v2","M21 17v2a2 2 0 0 1-2 2h-2","M7 21H5a2 2 0 0 1-2-2v-2"],"foldhorizontal":["M2 12h6","M22 12h-6","M12 2v2","M12 8v2","M12 14v2","M12 20v2","m19 9-3 3 3 3","m5 15 3-3-3-3"],"foldvertical":["M12 22v-6","M12 8V2","M4 12H2","M10 12H8","M16 12h-2","M22 12h-2","m15 19-3-3-3 3","m15 5-3 3-3-3"],"folder":["M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"],"folderarchive":[["circle",{"cx":"15","cy":"19","r":"2"}],"M20.9 19.8A2 2 0 0 0 22 18V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h5.1","M15 11v-1","M15 17v-2"],"foldercheck":["M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z","m9 13 2 2 4-4"],"folderclock":[["circle",{"cx":"16","cy":"16","r":"6"}],"M7 20H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2","M16 14v2l1 1"],"folderclosed":["M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z","M2 10h20"],"foldercode":["M10 10.5 8 13l2 2.5","m14 10.5 2 2.5-2 2.5","M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2z"],"foldercog":[["circle",{"cx":"18","cy":"18","r":"3"}],"M10.3 20H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v3.3","m21.7 19.4-.9-.3","m15.2 16.9-.9-.3","m16.6 21.7.3-.9","m19.1 15.2.3-.9","m19.6 21.7-.4-1","m16.8 15.3-.4-1","m14.3 19.6 1-.4","m20.7 16.8 1-.4"],"folderdot":["M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z",["circle",{"cx":"12","cy":"13","r":"1"}]],"folderdown":["M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z","M12 10v6","m15 13-3 3-3-3"],"foldergit":[["circle",{"cx":"12","cy":"13","r":"2"}],"M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z","M14 13h3","M7 13h3"],"foldergit2":["M9 20H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v5",["circle",{"cx":"13","cy":"12","r":"2"}],"M18 19c-2.8 0-5-2.2-5-5v8",["circle",{"cx":"20","cy":"19","r":"2"}]],"folderheart":["M11 20H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v1.5","M13.9 17.45c-1.2-1.2-1.14-2.8-.2-3.73a2.43 2.43 0 0 1 3.44 0l.36.34.34-.34a2.43 2.43 0 0 1 3.45-.01c.95.95 1 2.53-.2 3.74L17.5 21Z"],"folderinput":["M2 9V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-1","M2 13h10","m9 16 3-3-3-3"],"folderkanban":["M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z","M8 10v4","M12 10v2","M16 10v6"],"folderkey":[["circle",{"cx":"16","cy":"20","r":"2"}],"M10 20H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v2","m22 14-4.5 4.5","m21 15 1 1"],"folderlock":[["rect",{"width":"8","height":"5","x":"14","y":"17","rx":"1"}],"M10 20H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v2.5","M20 17v-2a2 2 0 1 0-4 0v2"],"folderminus":["M9 13h6","M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"],"folderopen":["m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"],"folderopendot":["m6 14 1.45-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.55 6a2 2 0 0 1-1.94 1.5H4a2 2 0 0 1-2-2V5c0-1.1.9-2 2-2h3.93a2 2 0 0 1 1.66.9l.82 1.2a2 2 0 0 0 1.66.9H18a2 2 0 0 1 2 2v2",["circle",{"cx":"14","cy":"15","r":"1"}]],"folderoutput":["M2 7.5V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-1.5","M2 13h10","m5 10-3 3 3 3"],"folderpen":["M2 11.5V5a2 2 0 0 1 2-2h3.9c.7 0 1.3.3 1.7.9l.8 1.2c.4.6 1 .9 1.7.9H20a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-9.5","M11.378 13.626a1 1 0 1 0-3.004-3.004l-5.01 5.012a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506z"],"folderplus":["M12 10v6","M9 13h6","M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"],"folderroot":["M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z",["circle",{"cx":"12","cy":"13","r":"2"}],"M12 15v5"],"foldersearch":["M10.7 20H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v4.1","m21 21-1.9-1.9",["circle",{"cx":"17","cy":"17","r":"3"}]],"foldersearch2":[["circle",{"cx":"11.5","cy":"12.5","r":"2.5"}],"M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z","M13.3 14.3 15 16"],"foldersymlink":["M2 9V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h7","m8 16 3-3-3-3"],"foldersync":["M9 20H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v.5","M12 10v4h4","m12 14 1.535-1.605a5 5 0 0 1 8 1.5","M22 22v-4h-4","m22 18-1.535 1.605a5 5 0 0 1-8-1.5"],"foldertree":["M20 10a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1h-2.5a1 1 0 0 1-.8-.4l-.9-1.2A1 1 0 0 0 15 3h-2a1 1 0 0 0-1 1v5a1 1 0 0 0 1 1Z","M20 21a1 1 0 0 0 1-1v-3a1 1 0 0 0-1-1h-2.9a1 1 0 0 1-.88-.55l-.42-.85a1 1 0 0 0-.92-.6H13a1 1 0 0 0-1 1v5a1 1 0 0 0 1 1Z","M3 5a2 2 0 0 0 2 2h3","M3 3v13a2 2 0 0 0 2 2h3"],"folderup":["M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z","M12 10v6","m9 13 3-3 3 3"],"folderx":["M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z","m9.5 10.5 5 5","m14.5 10.5-5 5"],"folders":["M20 17a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3.9a2 2 0 0 1-1.69-.9l-.81-1.2a2 2 0 0 0-1.67-.9H8a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2Z","M2 8v11a2 2 0 0 0 2 2h14"],"footprints":["M4 16v-2.38C4 11.5 2.97 10.5 3 8c.03-2.72 1.49-6 4.5-6C9.37 2 10 3.8 10 5.5c0 3.11-2 5.66-2 8.68V16a2 2 0 1 1-4 0Z","M20 20v-2.38c0-2.12 1.03-3.12 1-5.62-.03-2.72-1.49-6-4.5-6C14.63 6 14 7.8 14 9.5c0 3.11 2 5.66 2 8.68V20a2 2 0 1 0 4 0Z","M16 17h4","M4 13h4"],"forklift":["M12 12H5a2 2 0 0 0-2 2v5",["circle",{"cx":"13","cy":"19","r":"2"}],["circle",{"cx":"5","cy":"19","r":"2"}],"M8 19h3m5-17v17h6M6 12V7c0-1.1.9-2 2-2h3l5 5"],"forward":[["polyline",{"points":"15 17 20 12 15 7"}],"M4 18v-2a4 4 0 0 1 4-4h12"],"frame":[["line",{"x1":"22","x2":"2","y1":"6","y2":"6"}],["line",{"x1":"22","x2":"2","y1":"18","y2":"18"}],["line",{"x1":"6","x2":"6","y1":"2","y2":"22"}],["line",{"x1":"18","x2":"18","y1":"2","y2":"22"}]],"framer":["M5 16V9h14V2H5l14 14h-7m-7 0 7 7v-7m-7 0h7"],"frown":[["circle",{"cx":"12","cy":"12","r":"10"}],"M16 16s-1.5-2-4-2-4 2-4 2",["line",{"x1":"9","x2":"9.01","y1":"9","y2":"9"}],["line",{"x1":"15","x2":"15.01","y1":"9","y2":"9"}]],"fuel":[["line",{"x1":"3","x2":"15","y1":"22","y2":"22"}],["line",{"x1":"4","x2":"14","y1":"9","y2":"9"}],"M14 22V4a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v18","M14 13h2a2 2 0 0 1 2 2v2a2 2 0 0 0 2 2a2 2 0 0 0 2-2V9.83a2 2 0 0 0-.59-1.42L18 5"],"fullscreen":["M3 7V5a2 2 0 0 1 2-2h2","M17 3h2a2 2 0 0 1 2 2v2","M21 17v2a2 2 0 0 1-2 2h-2","M7 21H5a2 2 0 0 1-2-2v-2",["rect",{"width":"10","height":"8","x":"7","y":"8","rx":"1"}]],"galleryhorizontal":["M2 3v18",["rect",{"width":"12","height":"18","x":"6","y":"3","rx":"2"}],"M22 3v18"],"galleryhorizontalend":["M2 7v10","M6 5v14",["rect",{"width":"12","height":"18","x":"10","y":"3","rx":"2"}]],"gallerythumbnails":[["rect",{"width":"18","height":"14","x":"3","y":"3","rx":"2"}],"M4 21h1","M9 21h1","M14 21h1","M19 21h1"],"galleryvertical":["M3 2h18",["rect",{"width":"18","height":"12","x":"3","y":"6","rx":"2"}],"M3 22h18"],"galleryverticalend":["M7 2h10","M5 6h14",["rect",{"width":"18","height":"12","x":"3","y":"10","rx":"2"}]],"gamepad":[["line",{"x1":"6","x2":"10","y1":"12","y2":"12"}],["line",{"x1":"8","x2":"8","y1":"10","y2":"14"}],["line",{"x1":"15","x2":"15.01","y1":"13","y2":"13"}],["line",{"x1":"18","x2":"18.01","y1":"11","y2":"11"}],["rect",{"width":"20","height":"12","x":"2","y":"6","rx":"2"}]],"gamepad2":[["line",{"x1":"6","x2":"10","y1":"11","y2":"11"}],["line",{"x1":"8","x2":"8","y1":"9","y2":"13"}],["line",{"x1":"15","x2":"15.01","y1":"12","y2":"12"}],["line",{"x1":"18","x2":"18.01","y1":"10","y2":"10"}],"M17.32 5H6.68a4 4 0 0 0-3.978 3.59c-.006.052-.01.101-.017.152C2.604 9.416 2 14.456 2 16a3 3 0 0 0 3 3c1 0 1.5-.5 2-1l1.414-1.414A2 2 0 0 1 9.828 16h4.344a2 2 0 0 1 1.414.586L17 18c.5.5 1 1 2 1a3 3 0 0 0 3-3c0-1.545-.604-6.584-.685-7.258-.007-.05-.011-.1-.017-.151A4 4 0 0 0 17.32 5z"],"gauge":["m12 14 4-4","M3.34 19a10 10 0 1 1 17.32 0"],"gavel":["m14.5 12.5-8 8a2.119 2.119 0 1 1-3-3l8-8","m16 16 6-6","m8 8 6-6","m9 7 8 8","m21 11-8-8"],"gem":["M6 3h12l4 6-10 13L2 9Z","M11 3 8 9l4 13 4-13-3-6","M2 9h20"],"ghost":["M9 10h.01","M15 10h.01","M12 2a8 8 0 0 0-8 8v12l3-3 2.5 2.5L12 19l2.5 2.5L17 19l3 3V10a8 8 0 0 0-8-8z"],"gift":[["rect",{"x":"3","y":"8","width":"18","height":"4","rx":"1"}],"M12 8v13","M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7","M7.5 8a2.5 2.5 0 0 1 0-5A4.8 8 0 0 1 12 8a4.8 8 0 0 1 4.5-5 2.5 2.5 0 0 1 0 5"],"gitbranch":[["line",{"x1":"6","x2":"6","y1":"3","y2":"15"}],["circle",{"cx":"18","cy":"6","r":"3"}],["circle",{"cx":"6","cy":"18","r":"3"}],"M18 9a9 9 0 0 1-9 9"],"gitbranchplus":["M6 3v12","M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6z","M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6z","M15 6a9 9 0 0 0-9 9","M18 15v6","M21 18h-6"],"gitcommithorizontal":[["circle",{"cx":"12","cy":"12","r":"3"}],["line",{"x1":"3","x2":"9","y1":"12","y2":"12"}],["line",{"x1":"15","x2":"21","y1":"12","y2":"12"}]],"gitcommitvertical":["M12 3v6",["circle",{"cx":"12","cy":"12","r":"3"}],"M12 15v6"],"gitcompare":[["circle",{"cx":"18","cy":"18","r":"3"}],["circle",{"cx":"6","cy":"6","r":"3"}],"M13 6h3a2 2 0 0 1 2 2v7","M11 18H8a2 2 0 0 1-2-2V9"],"gitcomparearrows":[["circle",{"cx":"5","cy":"6","r":"3"}],"M12 6h5a2 2 0 0 1 2 2v7","m15 9-3-3 3-3",["circle",{"cx":"19","cy":"18","r":"3"}],"M12 18H7a2 2 0 0 1-2-2V9","m9 15 3 3-3 3"],"gitfork":[["circle",{"cx":"12","cy":"18","r":"3"}],["circle",{"cx":"6","cy":"6","r":"3"}],["circle",{"cx":"18","cy":"6","r":"3"}],"M18 9v2c0 .6-.4 1-1 1H7c-.6 0-1-.4-1-1V9","M12 12v3"],"gitgraph":[["circle",{"cx":"5","cy":"6","r":"3"}],"M5 9v6",["circle",{"cx":"5","cy":"18","r":"3"}],"M12 3v18",["circle",{"cx":"19","cy":"6","r":"3"}],"M16 15.7A9 9 0 0 0 19 9"],"gitmerge":[["circle",{"cx":"18","cy":"18","r":"3"}],["circle",{"cx":"6","cy":"6","r":"3"}],"M6 21V9a9 9 0 0 0 9 9"],"gitpullrequest":[["circle",{"cx":"18","cy":"18","r":"3"}],["circle",{"cx":"6","cy":"6","r":"3"}],"M13 6h3a2 2 0 0 1 2 2v7",["line",{"x1":"6","x2":"6","y1":"9","y2":"21"}]],"gitpullrequestarrow":[["circle",{"cx":"5","cy":"6","r":"3"}],"M5 9v12",["circle",{"cx":"19","cy":"18","r":"3"}],"m15 9-3-3 3-3","M12 6h5a2 2 0 0 1 2 2v7"],"gitpullrequestclosed":[["circle",{"cx":"6","cy":"6","r":"3"}],"M6 9v12","m21 3-6 6","m21 9-6-6","M18 11.5V15",["circle",{"cx":"18","cy":"18","r":"3"}]],"gitpullrequestcreate":[["circle",{"cx":"6","cy":"6","r":"3"}],"M6 9v12","M13 6h3a2 2 0 0 1 2 2v3","M18 15v6","M21 18h-6"],"gitpullrequestcreatearrow":[["circle",{"cx":"5","cy":"6","r":"3"}],"M5 9v12","m15 9-3-3 3-3","M12 6h5a2 2 0 0 1 2 2v3","M19 15v6","M22 18h-6"],"gitpullrequestdraft":[["circle",{"cx":"18","cy":"18","r":"3"}],["circle",{"cx":"6","cy":"6","r":"3"}],"M18 6V5","M18 11v-1",["line",{"x1":"6","x2":"6","y1":"9","y2":"21"}]],"github":["M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.403 5.403 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65-.17.6-.22 1.23-.15 1.85v4","M9 18c-4.51 2-5-2-7-2"],"gitlab":["m22 13.29-3.33-10a.42.42 0 0 0-.14-.18.38.38 0 0 0-.22-.11.39.39 0 0 0-.23.07.42.42 0 0 0-.14.18l-2.26 6.67H8.32L6.1 3.26a.42.42 0 0 0-.1-.18.38.38 0 0 0-.26-.08.39.39 0 0 0-.23.07.42.42 0 0 0-.14.18L2 13.29a.74.74 0 0 0 .27.83L12 21l9.69-6.88a.71.71 0 0 0 .31-.83Z"],"glasswater":["M5.116 4.104A1 1 0 0 1 6.11 3h11.78a1 1 0 0 1 .994 1.105L17.19 20.21A2 2 0 0 1 15.2 22H8.8a2 2 0 0 1-2-1.79z","M6 12a5 5 0 0 1 6 0 5 5 0 0 0 6 0"],"glasses":[["circle",{"cx":"6","cy":"15","r":"4"}],["circle",{"cx":"18","cy":"15","r":"4"}],"M14 15a2 2 0 0 0-2-2 2 2 0 0 0-2 2","M2.5 13 5 7c.7-1.3 1.4-2 3-2","M21.5 13 19 7c-.7-1.3-1.5-2-3-2"],"globe":[["circle",{"cx":"12","cy":"12","r":"10"}],"M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20","M2 12h20"],"globelock":["M15.686 15A14.5 14.5 0 0 1 12 22a14.5 14.5 0 0 1 0-20 10 10 0 1 0 9.542 13","M2 12h8.5","M20 6V4a2 2 0 1 0-4 0v2",["rect",{"width":"8","height":"5","x":"14","y":"6","rx":"1"}]],"goal":["M12 13V2l8 4-8 4","M20.561 10.222a9 9 0 1 1-12.55-5.29","M8.002 9.997a5 5 0 1 0 8.9 2.02"],"grab":["M18 11.5V9a2 2 0 0 0-2-2a2 2 0 0 0-2 2v1.4","M14 10V8a2 2 0 0 0-2-2a2 2 0 0 0-2 2v2","M10 9.9V9a2 2 0 0 0-2-2a2 2 0 0 0-2 2v5","M6 14a2 2 0 0 0-2-2a2 2 0 0 0-2 2","M18 11a2 2 0 1 1 4 0v3a8 8 0 0 1-8 8h-4a8 8 0 0 1-8-8 2 2 0 1 1 4 0"],"graduationcap":["M21.42 10.922a1 1 0 0 0-.019-1.838L12.83 5.18a2 2 0 0 0-1.66 0L2.6 9.08a1 1 0 0 0 0 1.832l8.57 3.908a2 2 0 0 0 1.66 0z","M22 10v6","M6 12.5V16a6 3 0 0 0 12 0v-3.5"],"grape":["M22 5V2l-5.89 5.89",["circle",{"cx":"16.6","cy":"15.89","r":"3"}],["circle",{"cx":"8.11","cy":"7.4","r":"3"}],["circle",{"cx":"12.35","cy":"11.65","r":"3"}],["circle",{"cx":"13.91","cy":"5.85","r":"3"}],["circle",{"cx":"18.15","cy":"10.09","r":"3"}],["circle",{"cx":"6.56","cy":"13.2","r":"3"}],["circle",{"cx":"10.8","cy":"17.44","r":"3"}],["circle",{"cx":"5","cy":"19","r":"3"}]],"grid2x2":["M12 3v18","M3 12h18",["rect",{"x":"3","y":"3","width":"18","height":"18","rx":"2"}]],"grid2x2check":["M12 3v17a1 1 0 0 1-1 1H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v6a1 1 0 0 1-1 1H3","m16 19 2 2 4-4"],"grid2x2plus":["M12 3v17a1 1 0 0 1-1 1H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v6a1 1 0 0 1-1 1H3","M16 19h6","M19 22v-6"],"grid2x2x":["M12 3v17a1 1 0 0 1-1 1H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v6a1 1 0 0 1-1 1H3","m16 16 5 5","m16 21 5-5"],"grid3x3":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M3 9h18","M3 15h18","M9 3v18","M15 3v18"],"grip":[["circle",{"cx":"12","cy":"5","r":"1"}],["circle",{"cx":"19","cy":"5","r":"1"}],["circle",{"cx":"5","cy":"5","r":"1"}],["circle",{"cx":"12","cy":"12","r":"1"}],["circle",{"cx":"19","cy":"12","r":"1"}],["circle",{"cx":"5","cy":"12","r":"1"}],["circle",{"cx":"12","cy":"19","r":"1"}],["circle",{"cx":"19","cy":"19","r":"1"}],["circle",{"cx":"5","cy":"19","r":"1"}]],"griphorizontal":[["circle",{"cx":"12","cy":"9","r":"1"}],["circle",{"cx":"19","cy":"9","r":"1"}],["circle",{"cx":"5","cy":"9","r":"1"}],["circle",{"cx":"12","cy":"15","r":"1"}],["circle",{"cx":"19","cy":"15","r":"1"}],["circle",{"cx":"5","cy":"15","r":"1"}]],"gripvertical":[["circle",{"cx":"9","cy":"12","r":"1"}],["circle",{"cx":"9","cy":"5","r":"1"}],["circle",{"cx":"9","cy":"19","r":"1"}],["circle",{"cx":"15","cy":"12","r":"1"}],["circle",{"cx":"15","cy":"5","r":"1"}],["circle",{"cx":"15","cy":"19","r":"1"}]],"group":["M3 7V5c0-1.1.9-2 2-2h2","M17 3h2c1.1 0 2 .9 2 2v2","M21 17v2c0 1.1-.9 2-2 2h-2","M7 21H5c-1.1 0-2-.9-2-2v-2",["rect",{"width":"7","height":"5","x":"7","y":"7","rx":"1"}],["rect",{"width":"7","height":"5","x":"10","y":"12","rx":"1"}]],"guitar":["m11.9 12.1 4.514-4.514","M20.1 2.3a1 1 0 0 0-1.4 0l-1.114 1.114A2 2 0 0 0 17 4.828v1.344a2 2 0 0 1-.586 1.414A2 2 0 0 1 17.828 7h1.344a2 2 0 0 0 1.414-.586L21.7 5.3a1 1 0 0 0 0-1.4z","m6 16 2 2","M8.2 9.9C8.7 8.8 9.8 8 11 8c2.8 0 5 2.2 5 5 0 1.2-.8 2.3-1.9 2.8l-.9.4A2 2 0 0 0 12 18a4 4 0 0 1-4 4c-3.3 0-6-2.7-6-6a4 4 0 0 1 4-4 2 2 0 0 0 1.8-1.2z",["circle",{"cx":"11.5","cy":"12.5","r":".5","fill":"currentColor"}]],"ham":["M13.144 21.144A7.274 10.445 45 1 0 2.856 10.856","M13.144 21.144A7.274 4.365 45 0 0 2.856 10.856a7.274 4.365 45 0 0 10.288 10.288","M16.565 10.435 18.6 8.4a2.501 2.501 0 1 0 1.65-4.65 2.5 2.5 0 1 0-4.66 1.66l-2.024 2.025","m8.5 16.5-1-1"],"hammer":["m15 12-8.373 8.373a1 1 0 1 1-3-3L12 9","m18 15 4-4","m21.5 11.5-1.914-1.914A2 2 0 0 1 19 8.172V7l-2.26-2.26a6 6 0 0 0-4.202-1.756L9 2.96l.92.82A6.18 6.18 0 0 1 12 8.4V10l2 2h1.172a2 2 0 0 1 1.414.586L18.5 14.5"],"hand":["M18 11V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2","M14 10V4a2 2 0 0 0-2-2a2 2 0 0 0-2 2v2","M10 10.5V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2v8","M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"],"handcoins":["M11 15h2a2 2 0 1 0 0-4h-3c-.6 0-1.1.2-1.4.6L3 17","m7 21 1.6-1.4c.3-.4.8-.6 1.4-.6h4c1.1 0 2.1-.4 2.8-1.2l4.6-4.4a2 2 0 0 0-2.75-2.91l-4.2 3.9","m2 16 6 6",["circle",{"cx":"16","cy":"9","r":"2.9"}],["circle",{"cx":"6","cy":"5","r":"3"}]],"handheart":["M11 14h2a2 2 0 1 0 0-4h-3c-.6 0-1.1.2-1.4.6L3 16","m7 20 1.6-1.4c.3-.4.8-.6 1.4-.6h4c1.1 0 2.1-.4 2.8-1.2l4.6-4.4a2 2 0 0 0-2.75-2.91l-4.2 3.9","m2 15 6 6","M19.5 8.5c.7-.7 1.5-1.6 1.5-2.7A2.73 2.73 0 0 0 16 4a2.78 2.78 0 0 0-5 1.8c0 1.2.8 2 1.5 2.8L16 12Z"],"handhelping":["M11 12h2a2 2 0 1 0 0-4h-3c-.6 0-1.1.2-1.4.6L3 14","m7 18 1.6-1.4c.3-.4.8-.6 1.4-.6h4c1.1 0 2.1-.4 2.8-1.2l4.6-4.4a2 2 0 0 0-2.75-2.91l-4.2 3.9","m2 13 6 6"],"handmetal":["M18 12.5V10a2 2 0 0 0-2-2a2 2 0 0 0-2 2v1.4","M14 11V9a2 2 0 1 0-4 0v2","M10 10.5V5a2 2 0 1 0-4 0v9","m7 15-1.76-1.76a2 2 0 0 0-2.83 2.82l3.6 3.6C7.5 21.14 9.2 22 12 22h2a8 8 0 0 0 8-8V7a2 2 0 1 0-4 0v5"],"handplatter":["M12 3V2","m15.4 17.4 3.2-2.8a2 2 0 1 1 2.8 2.9l-3.6 3.3c-.7.8-1.7 1.2-2.8 1.2h-4c-1.1 0-2.1-.4-2.8-1.2l-1.302-1.464A1 1 0 0 0 6.151 19H5","M2 14h12a2 2 0 0 1 0 4h-2","M4 10h16","M5 10a7 7 0 0 1 14 0","M5 14v6a1 1 0 0 1-1 1H2"],"handshake":["m11 17 2 2a1 1 0 1 0 3-3","m14 14 2.5 2.5a1 1 0 1 0 3-3l-3.88-3.88a3 3 0 0 0-4.24 0l-.88.88a1 1 0 1 1-3-3l2.81-2.81a5.79 5.79 0 0 1 7.06-.87l.47.28a2 2 0 0 0 1.42.25L21 4","m21 3 1 11h-2","M3 3 2 14l6.5 6.5a1 1 0 1 0 3-3","M3 4h8"],"harddrive":[["line",{"x1":"22","x2":"2","y1":"12","y2":"12"}],"M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z",["line",{"x1":"6","x2":"6.01","y1":"16","y2":"16"}],["line",{"x1":"10","x2":"10.01","y1":"16","y2":"16"}]],"harddrivedownload":["M12 2v8","m16 6-4 4-4-4",["rect",{"width":"20","height":"8","x":"2","y":"14","rx":"2"}],"M6 18h.01","M10 18h.01"],"harddriveupload":["m16 6-4-4-4 4","M12 2v8",["rect",{"width":"20","height":"8","x":"2","y":"14","rx":"2"}],"M6 18h.01","M10 18h.01"],"hardhat":["M10 10V5a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v5","M14 6a6 6 0 0 1 6 6v3","M4 15v-3a6 6 0 0 1 6-6",["rect",{"x":"2","y":"15","width":"20","height":"4","rx":"1"}]],"hash":[["line",{"x1":"4","x2":"20","y1":"9","y2":"9"}],["line",{"x1":"4","x2":"20","y1":"15","y2":"15"}],["line",{"x1":"10","x2":"8","y1":"3","y2":"21"}],["line",{"x1":"16","x2":"14","y1":"3","y2":"21"}]],"haze":["m5.2 6.2 1.4 1.4","M2 13h2","M20 13h2","m17.4 7.6 1.4-1.4","M22 17H2","M22 21H2","M16 13a4 4 0 0 0-8 0","M12 5V2.5"],"hdmiport":["M22 9a1 1 0 0 0-1-1H3a1 1 0 0 0-1 1v4a1 1 0 0 0 1 1h1l2 2h12l2-2h1a1 1 0 0 0 1-1Z","M7.5 12h9"],"heading":["M6 12h12","M6 20V4","M18 20V4"],"heading1":["M4 12h8","M4 18V6","M12 18V6","m17 12 3-2v8"],"heading2":["M4 12h8","M4 18V6","M12 18V6","M21 18h-4c0-4 4-3 4-6 0-1.5-2-2.5-4-1"],"heading3":["M4 12h8","M4 18V6","M12 18V6","M17.5 10.5c1.7-1 3.5 0 3.5 1.5a2 2 0 0 1-2 2","M17 17.5c2 1.5 4 .3 4-1.5a2 2 0 0 0-2-2"],"heading4":["M12 18V6","M17 10v3a1 1 0 0 0 1 1h3","M21 10v8","M4 12h8","M4 18V6"],"heading5":["M4 12h8","M4 18V6","M12 18V6","M17 13v-3h4","M17 17.7c.4.2.8.3 1.3.3 1.5 0 2.7-1.1 2.7-2.5S19.8 13 18.3 13H17"],"heading6":["M4 12h8","M4 18V6","M12 18V6",["circle",{"cx":"19","cy":"16","r":"2"}],"M20 10c-2 2-3 3.5-3 6"],"headphoneoff":["M21 14h-1.343","M9.128 3.47A9 9 0 0 1 21 12v3.343","m2 2 20 20","M20.414 20.414A2 2 0 0 1 19 21h-1a2 2 0 0 1-2-2v-3","M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 2.636-6.364"],"headphones":["M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 18 0v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3"],"headset":["M3 11h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-5Zm0 0a9 9 0 1 1 18 0m0 0v5a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3Z","M21 16v2a4 4 0 0 1-4 4h-5"],"heart":["M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"],"heartcrack":["M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z","m12 13-1-1 2-2-3-3 2-2"],"hearthandshake":["M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z","M12 5 9.04 7.96a2.17 2.17 0 0 0 0 3.08c.82.82 2.13.85 3 .07l2.07-1.9a2.82 2.82 0 0 1 3.79 0l2.96 2.66","m18 15-2-2","m15 18-2-2"],"heartoff":[["line",{"x1":"2","y1":"2","x2":"22","y2":"22"}],"M16.5 16.5 12 21l-7-7c-1.5-1.45-3-3.2-3-5.5a5.5 5.5 0 0 1 2.14-4.35","M8.76 3.1c1.15.22 2.13.78 3.24 1.9 1.5-1.5 2.74-2 4.5-2A5.5 5.5 0 0 1 22 8.5c0 2.12-1.3 3.78-2.67 5.17"],"heartpulse":["M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z","M3.22 12H9.5l.5-1 2 4.5 2-7 1.5 3.5h5.27"],"heater":["M11 8c2-3-2-3 0-6","M15.5 8c2-3-2-3 0-6","M6 10h.01","M6 14h.01","M10 16v-4","M14 16v-4","M18 16v-4","M20 6a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h3","M5 20v2","M19 20v2"],"hexagon":["M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"],"highlighter":["m9 11-6 6v3h9l3-3","m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"],"history":["M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8","M3 3v5h5","M12 7v5l4 2"],"hop":["M10.82 16.12c1.69.6 3.91.79 5.18.85.55.03 1-.42.97-.97-.06-1.27-.26-3.5-.85-5.18","M11.5 6.5c1.64 0 5-.38 6.71-1.07.52-.2.55-.82.12-1.17A10 10 0 0 0 4.26 18.33c.35.43.96.4 1.17-.12.69-1.71 1.07-5.07 1.07-6.71 1.34.45 3.1.9 4.88.62a.88.88 0 0 0 .73-.74c.3-2.14-.15-3.5-.61-4.88","M15.62 16.95c.2.85.62 2.76.5 4.28a.77.77 0 0 1-.9.7 16.64 16.64 0 0 1-4.08-1.36","M16.13 21.05c1.65.63 3.68.84 4.87.91a.9.9 0 0 0 .96-.96 17.68 17.68 0 0 0-.9-4.87","M16.94 15.62c.86.2 2.77.62 4.29.5a.77.77 0 0 0 .7-.9 16.64 16.64 0 0 0-1.36-4.08","M17.99 5.52a20.82 20.82 0 0 1 3.15 4.5.8.8 0 0 1-.68 1.13c-2.33.2-5.3-.32-8.27-1.57","M4.93 4.93 3 3a.7.7 0 0 1 0-1","M9.58 12.18c1.24 2.98 1.77 5.95 1.57 8.28a.8.8 0 0 1-1.13.68 20.82 20.82 0 0 1-4.5-3.15"],"hopoff":["M10.82 16.12c1.69.6 3.91.79 5.18.85.28.01.53-.09.7-.27","M11.14 20.57c.52.24 2.44 1.12 4.08 1.37.46.06.86-.25.9-.71.12-1.52-.3-3.43-.5-4.28","M16.13 21.05c1.65.63 3.68.84 4.87.91a.9.9 0 0 0 .7-.26","M17.99 5.52a20.83 20.83 0 0 1 3.15 4.5.8.8 0 0 1-.68 1.13c-1.17.1-2.5.02-3.9-.25","M20.57 11.14c.24.52 1.12 2.44 1.37 4.08.04.3-.08.59-.31.75","M4.93 4.93a10 10 0 0 0-.67 13.4c.35.43.96.4 1.17-.12.69-1.71 1.07-5.07 1.07-6.71 1.34.45 3.1.9 4.88.62a.85.85 0 0 0 .48-.24","M5.52 17.99c1.05.95 2.91 2.42 4.5 3.15a.8.8 0 0 0 1.13-.68c.2-2.34-.33-5.3-1.57-8.28","M8.35 2.68a10 10 0 0 1 9.98 1.58c.43.35.4.96-.12 1.17-1.5.6-4.3.98-6.07 1.05","m2 2 20 20"],"hospital":["M12 6v4","M14 14h-4","M14 18h-4","M14 8h-4","M18 12h2a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2h2","M18 22V4a2 2 0 0 0-2-2H8a2 2 0 0 0-2 2v18"],"hotel":["M10 22v-6.57","M12 11h.01","M12 7h.01","M14 15.43V22","M15 16a5 5 0 0 0-6 0","M16 11h.01","M16 7h.01","M8 11h.01","M8 7h.01",["rect",{"x":"4","y":"2","width":"16","height":"20","rx":"2"}]],"hourglass":["M5 22h14","M5 2h14","M17 22v-4.172a2 2 0 0 0-.586-1.414L12 12l-4.414 4.414A2 2 0 0 0 7 17.828V22","M7 2v4.172a2 2 0 0 0 .586 1.414L12 12l4.414-4.414A2 2 0 0 0 17 6.172V2"],"house":["M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8","M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"],"houseplug":["M10 12V8.964","M14 12V8.964","M15 12a1 1 0 0 1 1 1v2a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2v-2a1 1 0 0 1 1-1z","M8.5 21H5a2 2 0 0 1-2-2v-9a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2h-5a2 2 0 0 1-2-2v-2"],"houseplus":["M13.22 2.416a2 2 0 0 0-2.511.057l-7 5.999A2 2 0 0 0 3 10v9a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7.354","M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8","M15 6h6","M18 3v6"],"icecreambowl":["M12 17c5 0 8-2.69 8-6H4c0 3.31 3 6 8 6m-4 4h8m-4-3v3M5.14 11a3.5 3.5 0 1 1 6.71 0","M12.14 11a3.5 3.5 0 1 1 6.71 0","M15.5 6.5a3.5 3.5 0 1 0-7 0"],"icecreamcone":["m7 11 4.08 10.35a1 1 0 0 0 1.84 0L17 11","M17 7A5 5 0 0 0 7 7","M17 7a2 2 0 0 1 0 4H7a2 2 0 0 1 0-4"],"idcard":["M16 10h2","M16 14h2","M6.17 15a3 3 0 0 1 5.66 0",["circle",{"cx":"9","cy":"11","r":"2"}],["rect",{"x":"2","y":"5","width":"20","height":"14","rx":"2"}]],"image":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2","ry":"2"}],["circle",{"cx":"9","cy":"9","r":"2"}],"m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"],"imagedown":["M10.3 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10l-3.1-3.1a2 2 0 0 0-2.814.014L6 21","m14 19 3 3v-5.5","m17 22 3-3",["circle",{"cx":"9","cy":"9","r":"2"}]],"imageminus":["M21 9v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7",["line",{"x1":"16","x2":"22","y1":"5","y2":"5"}],["circle",{"cx":"9","cy":"9","r":"2"}],"m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"],"imageoff":[["line",{"x1":"2","x2":"22","y1":"2","y2":"22"}],"M10.41 10.41a2 2 0 1 1-2.83-2.83",["line",{"x1":"13.5","x2":"6","y1":"13.5","y2":"21"}],["line",{"x1":"18","x2":"21","y1":"12","y2":"15"}],"M3.59 3.59A1.99 1.99 0 0 0 3 5v14a2 2 0 0 0 2 2h14c.55 0 1.052-.22 1.41-.59","M21 15V5a2 2 0 0 0-2-2H9"],"imageplay":["m11 16-5 5","M11 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v6.5","M15.765 22a.5.5 0 0 1-.765-.424V13.38a.5.5 0 0 1 .765-.424l5.878 3.674a1 1 0 0 1 0 1.696z",["circle",{"cx":"9","cy":"9","r":"2"}]],"imageplus":["M16 5h6","M19 2v6","M21 11.5V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7.5","m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21",["circle",{"cx":"9","cy":"9","r":"2"}]],"imageup":["M10.3 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10l-3.1-3.1a2 2 0 0 0-2.814.014L6 21","m14 19.5 3-3 3 3","M17 22v-5.5",["circle",{"cx":"9","cy":"9","r":"2"}]],"imageupscale":["M16 3h5v5","M17 21h2a2 2 0 0 0 2-2","M21 12v3","m21 3-5 5","M3 7V5a2 2 0 0 1 2-2","m5 21 4.144-4.144a1.21 1.21 0 0 1 1.712 0L13 19","M9 3h3",["rect",{"x":"3","y":"11","width":"10","height":"10","rx":"1"}]],"images":["M18 22H4a2 2 0 0 1-2-2V6","m22 13-1.296-1.296a2.41 2.41 0 0 0-3.408 0L11 18",["circle",{"cx":"12","cy":"8","r":"2"}],["rect",{"width":"16","height":"16","x":"6","y":"2","rx":"2"}]],"import":["M12 3v12","m8 11 4 4 4-4","M8 5H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-4"],"inbox":[["polyline",{"points":"22 12 16 12 14 15 10 15 8 12 2 12"}],"M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"],"indentdecrease":["M21 12H11","M21 18H11","M21 6H11","m7 8-4 4 4 4"],"indentincrease":["M21 12H11","M21 18H11","M21 6H11","m3 8 4 4-4 4"],"indianrupee":["M6 3h12","M6 8h12","m6 13 8.5 8","M6 13h3","M9 13c6.667 0 6.667-10 0-10"],"infinity":["M12 12c-2-2.67-4-4-6-4a4 4 0 1 0 0 8c2 0 4-1.33 6-4Zm0 0c2 2.67 4 4 6 4a4 4 0 0 0 0-8c-2 0-4 1.33-6 4Z"],"info":[["circle",{"cx":"12","cy":"12","r":"10"}],"M12 16v-4","M12 8h.01"],"inspectionpanel":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M7 7h.01","M17 7h.01","M7 17h.01","M17 17h.01"],"instagram":[["rect",{"width":"20","height":"20","x":"2","y":"2","rx":"5","ry":"5"}],"M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z",["line",{"x1":"17.5","x2":"17.51","y1":"6.5","y2":"6.5"}]],"italic":[["line",{"x1":"19","x2":"10","y1":"4","y2":"4"}],["line",{"x1":"14","x2":"5","y1":"20","y2":"20"}],["line",{"x1":"15","x2":"9","y1":"4","y2":"20"}]],"iterationccw":["M20 10c0-4.4-3.6-8-8-8s-8 3.6-8 8 3.6 8 8 8h8",["polyline",{"points":"16 14 20 18 16 22"}]],"iterationcw":["M4 10c0-4.4 3.6-8 8-8s8 3.6 8 8-3.6 8-8 8H4",["polyline",{"points":"8 22 4 18 8 14"}]],"japaneseyen":["M12 9.5V21m0-11.5L6 3m6 6.5L18 3","M6 15h12","M6 11h12"],"joystick":["M21 17a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v2a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-2Z","M6 15v-2","M12 15V9",["circle",{"cx":"12","cy":"6","r":"3"}]],"kanban":["M6 5v11","M12 5v6","M18 5v14"],"key":["m15.5 7.5 2.3 2.3a1 1 0 0 0 1.4 0l2.1-2.1a1 1 0 0 0 0-1.4L19 4","m21 2-9.6 9.6",["circle",{"cx":"7.5","cy":"15.5","r":"5.5"}]],"keyround":["M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z",["circle",{"cx":"16.5","cy":"7.5","r":".5","fill":"currentColor"}]],"keysquare":["M12.4 2.7a2.5 2.5 0 0 1 3.4 0l5.5 5.5a2.5 2.5 0 0 1 0 3.4l-3.7 3.7a2.5 2.5 0 0 1-3.4 0L8.7 9.8a2.5 2.5 0 0 1 0-3.4z","m14 7 3 3","m9.4 10.6-6.814 6.814A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814"],"keyboard":["M10 8h.01","M12 12h.01","M14 8h.01","M16 12h.01","M18 8h.01","M6 8h.01","M7 16h10","M8 12h.01",["rect",{"width":"20","height":"16","x":"2","y":"4","rx":"2"}]],"keyboardmusic":[["rect",{"width":"20","height":"16","x":"2","y":"4","rx":"2"}],"M6 8h4","M14 8h.01","M18 8h.01","M2 12h20","M6 12v4","M10 12v4","M14 12v4","M18 12v4"],"keyboardoff":["M 20 4 A2 2 0 0 1 22 6","M 22 6 L 22 16.41","M 7 16 L 16 16","M 9.69 4 L 20 4","M14 8h.01","M18 8h.01","m2 2 20 20","M20 20H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2","M6 8h.01","M8 12h.01"],"lamp":["M8 2h8l4 10H4L8 2Z","M12 12v6","M8 22v-2c0-1.1.9-2 2-2h4a2 2 0 0 1 2 2v2H8Z"],"lampceiling":["M12 2v5","M6 7h12l4 9H2l4-9Z","M9.17 16a3 3 0 1 0 5.66 0"],"lampdesk":["m14 5-3 3 2 7 8-8-7-2Z","m14 5-3 3-3-3 3-3 3 3Z","M9.5 6.5 4 12l3 6","M3 22v-2c0-1.1.9-2 2-2h4a2 2 0 0 1 2 2v2H3Z"],"lampfloor":["M9 2h6l3 7H6l3-7Z","M12 9v13","M9 22h6"],"lampwalldown":["M11 13h6l3 7H8l3-7Z","M14 13V8a2 2 0 0 0-2-2H8","M4 9h2a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2H4v6Z"],"lampwallup":["M11 4h6l3 7H8l3-7Z","M14 11v5a2 2 0 0 1-2 2H8","M4 15h2a2 2 0 0 1 2 2v2a2 2 0 0 1-2 2H4v-6Z"],"landplot":["m12 8 6-3-6-3v10","m8 11.99-5.5 3.14a1 1 0 0 0 0 1.74l8.5 4.86a2 2 0 0 0 2 0l8.5-4.86a1 1 0 0 0 0-1.74L16 12","m6.49 12.85 11.02 6.3","M17.51 12.85 6.5 19.15"],"landmark":[["line",{"x1":"3","x2":"21","y1":"22","y2":"22"}],["line",{"x1":"6","x2":"6","y1":"18","y2":"11"}],["line",{"x1":"10","x2":"10","y1":"18","y2":"11"}],["line",{"x1":"14","x2":"14","y1":"18","y2":"11"}],["line",{"x1":"18","x2":"18","y1":"18","y2":"11"}],["polygon",{"points":"12 2 20 7 4 7"}]],"languages":["m5 8 6 6","m4 14 6-6 2-3","M2 5h12","M7 2h1","m22 22-5-10-5 10","M14 18h6"],"laptop":["M20 16V7a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9m16 0H4m16 0 1.28 2.55a1 1 0 0 1-.9 1.45H3.62a1 1 0 0 1-.9-1.45L4 16"],"laptopminimal":[["rect",{"width":"18","height":"12","x":"3","y":"4","rx":"2","ry":"2"}],["line",{"x1":"2","x2":"22","y1":"20","y2":"20"}]],"laptopminimalcheck":["M2 20h20","m9 10 2 2 4-4",["rect",{"x":"3","y":"4","width":"18","height":"12","rx":"2"}]],"lasso":["M7 22a5 5 0 0 1-2-4","M3.3 14A6.8 6.8 0 0 1 2 10c0-4.4 4.5-8 10-8s10 3.6 10 8-4.5 8-10 8a12 12 0 0 1-5-1","M5 18a2 2 0 1 0 0-4 2 2 0 0 0 0 4z"],"lassoselect":["M7 22a5 5 0 0 1-2-4","M7 16.93c.96.43 1.96.74 2.99.91","M3.34 14A6.8 6.8 0 0 1 2 10c0-4.42 4.48-8 10-8s10 3.58 10 8a7.19 7.19 0 0 1-.33 2","M5 18a2 2 0 1 0 0-4 2 2 0 0 0 0 4z","M14.33 22h-.09a.35.35 0 0 1-.24-.32v-10a.34.34 0 0 1 .33-.34c.08 0 .15.03.21.08l7.34 6a.33.33 0 0 1-.21.59h-4.49l-2.57 3.85a.35.35 0 0 1-.28.14z"],"laugh":[["circle",{"cx":"12","cy":"12","r":"10"}],"M18 13a6 6 0 0 1-6 5 6 6 0 0 1-6-5h12Z",["line",{"x1":"9","x2":"9.01","y1":"9","y2":"9"}],["line",{"x1":"15","x2":"15.01","y1":"9","y2":"9"}]],"layers":["M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z","M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12","M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17"],"layers2":["m16.02 12 5.48 3.13a1 1 0 0 1 0 1.74L13 21.74a2 2 0 0 1-2 0l-8.5-4.87a1 1 0 0 1 0-1.74L7.98 12","M13 13.74a2 2 0 0 1-2 0L2.5 8.87a1 1 0 0 1 0-1.74L11 2.26a2 2 0 0 1 2 0l8.5 4.87a1 1 0 0 1 0 1.74Z"],"layoutdashboard":[["rect",{"width":"7","height":"9","x":"3","y":"3","rx":"1"}],["rect",{"width":"7","height":"5","x":"14","y":"3","rx":"1"}],["rect",{"width":"7","height":"9","x":"14","y":"12","rx":"1"}],["rect",{"width":"7","height":"5","x":"3","y":"16","rx":"1"}]],"layoutgrid":[["rect",{"width":"7","height":"7","x":"3","y":"3","rx":"1"}],["rect",{"width":"7","height":"7","x":"14","y":"3","rx":"1"}],["rect",{"width":"7","height":"7","x":"14","y":"14","rx":"1"}],["rect",{"width":"7","height":"7","x":"3","y":"14","rx":"1"}]],"layoutlist":[["rect",{"width":"7","height":"7","x":"3","y":"3","rx":"1"}],["rect",{"width":"7","height":"7","x":"3","y":"14","rx":"1"}],"M14 4h7","M14 9h7","M14 15h7","M14 20h7"],"layoutpanelleft":[["rect",{"width":"7","height":"18","x":"3","y":"3","rx":"1"}],["rect",{"width":"7","height":"7","x":"14","y":"3","rx":"1"}],["rect",{"width":"7","height":"7","x":"14","y":"14","rx":"1"}]],"layoutpaneltop":[["rect",{"width":"18","height":"7","x":"3","y":"3","rx":"1"}],["rect",{"width":"7","height":"7","x":"3","y":"14","rx":"1"}],["rect",{"width":"7","height":"7","x":"14","y":"14","rx":"1"}]],"layouttemplate":[["rect",{"width":"18","height":"7","x":"3","y":"3","rx":"1"}],["rect",{"width":"9","height":"7","x":"3","y":"14","rx":"1"}],["rect",{"width":"5","height":"7","x":"16","y":"14","rx":"1"}]],"leaf":["M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z","M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12"],"leafygreen":["M2 22c1.25-.987 2.27-1.975 3.9-2.2a5.56 5.56 0 0 1 3.8 1.5 4 4 0 0 0 6.187-2.353 3.5 3.5 0 0 0 3.69-5.116A3.5 3.5 0 0 0 20.95 8 3.5 3.5 0 1 0 16 3.05a3.5 3.5 0 0 0-5.831 1.373 3.5 3.5 0 0 0-5.116 3.69 4 4 0 0 0-2.348 6.155C3.499 15.42 4.409 16.712 4.2 18.1 3.926 19.743 3.014 20.732 2 22","M2 22 17 7"],"lectern":["M16 12h3a2 2 0 0 0 1.902-1.38l1.056-3.333A1 1 0 0 0 21 6H3a1 1 0 0 0-.958 1.287l1.056 3.334A2 2 0 0 0 5 12h3","M18 6V3a1 1 0 0 0-1-1h-3",["rect",{"width":"8","height":"12","x":"8","y":"10","rx":"1"}]],"lettertext":["M15 12h6","M15 6h6","m3 13 3.553-7.724a.5.5 0 0 1 .894 0L11 13","M3 18h18","M4 11h6"],"library":["m16 6 4 14","M12 6v14","M8 8v12","M4 4v16"],"librarybig":[["rect",{"width":"8","height":"18","x":"3","y":"3","rx":"1"}],"M7 3v18","M20.4 18.9c.2.5-.1 1.1-.6 1.3l-1.9.7c-.5.2-1.1-.1-1.3-.6L11.1 5.1c-.2-.5.1-1.1.6-1.3l1.9-.7c.5-.2 1.1.1 1.3.6Z"],"lifebuoy":[["circle",{"cx":"12","cy":"12","r":"10"}],"m4.93 4.93 4.24 4.24","m14.83 9.17 4.24-4.24","m14.83 14.83 4.24 4.24","m9.17 14.83-4.24 4.24",["circle",{"cx":"12","cy":"12","r":"4"}]],"ligature":["M8 20V8c0-2.2 1.8-4 4-4 1.5 0 2.8.8 3.5 2","M6 12h4","M14 12h2v8","M6 20h4","M14 20h4"],"lightbulb":["M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5","M9 18h6","M10 22h4"],"lightbulboff":["M16.8 11.2c.8-.9 1.2-2 1.2-3.2a6 6 0 0 0-9.3-5","m2 2 20 20","M6.3 6.3a4.67 4.67 0 0 0 1.2 5.2c.7.7 1.3 1.5 1.5 2.5","M9 18h6","M10 22h4"],"link":["M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71","M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"],"link2":["M9 17H7A5 5 0 0 1 7 7h2","M15 7h2a5 5 0 1 1 0 10h-2",["line",{"x1":"8","x2":"16","y1":"12","y2":"12"}]],"link2off":["M9 17H7A5 5 0 0 1 7 7","M15 7h2a5 5 0 0 1 4 8",["line",{"x1":"8","x2":"12","y1":"12","y2":"12"}],["line",{"x1":"2","x2":"22","y1":"2","y2":"22"}]],"linkedin":["M16 8a6 6 0 0 1 6 6v7h-4v-7a2 2 0 0 0-2-2 2 2 0 0 0-2 2v7h-4v-7a6 6 0 0 1 6-6z",["rect",{"width":"4","height":"12","x":"2","y":"9"}],["circle",{"cx":"4","cy":"4","r":"2"}]],"list":["M3 12h.01","M3 18h.01","M3 6h.01","M8 12h13","M8 18h13","M8 6h13"],"listcheck":["M11 18H3","m15 18 2 2 4-4","M16 12H3","M16 6H3"],"listchecks":["m3 17 2 2 4-4","m3 7 2 2 4-4","M13 6h8","M13 12h8","M13 18h8"],"listcollapse":["m3 10 2.5-2.5L3 5","m3 19 2.5-2.5L3 14","M10 6h11","M10 12h11","M10 18h11"],"listend":["M16 12H3","M16 6H3","M10 18H3","M21 6v10a2 2 0 0 1-2 2h-5","m16 16-2 2 2 2"],"listfilter":["M3 6h18","M7 12h10","M10 18h4"],"listfilterplus":["M10 18h4","M11 6H3","M15 6h6","M18 9V3","M7 12h8"],"listminus":["M11 12H3","M16 6H3","M16 18H3","M21 12h-6"],"listmusic":["M21 15V6","M18.5 18a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z","M12 12H3","M16 6H3","M12 18H3"],"listordered":["M10 12h11","M10 18h11","M10 6h11","M4 10h2","M4 6h1v4","M6 18H4c0-1 2-2 2-3s-1-1.5-2-1"],"listplus":["M11 12H3","M16 6H3","M16 18H3","M18 9v6","M21 12h-6"],"listrestart":["M21 6H3","M7 12H3","M7 18H3","M12 18a5 5 0 0 0 9-3 4.5 4.5 0 0 0-4.5-4.5c-1.33 0-2.54.54-3.41 1.41L11 14","M11 10v4h4"],"liststart":["M16 12H3","M16 18H3","M10 6H3","M21 18V8a2 2 0 0 0-2-2h-5","m16 8-2-2 2-2"],"listtodo":[["rect",{"x":"3","y":"5","width":"6","height":"6","rx":"1"}],"m3 17 2 2 4-4","M13 6h8","M13 12h8","M13 18h8"],"listtree":["M21 12h-8","M21 6H8","M21 18h-8","M3 6v4c0 1.1.9 2 2 2h3","M3 10v6c0 1.1.9 2 2 2h3"],"listvideo":["M12 12H3","M16 6H3","M12 18H3","m16 12 5 3-5 3v-6Z"],"listx":["M11 12H3","M16 6H3","M16 18H3","m19 10-4 4","m15 10 4 4"],"loader":["M12 2v4","m16.2 7.8 2.9-2.9","M18 12h4","m16.2 16.2 2.9 2.9","M12 18v4","m4.9 19.1 2.9-2.9","M2 12h4","m4.9 4.9 2.9 2.9"],"loadercircle":["M21 12a9 9 0 1 1-6.219-8.56"],"loaderpinwheel":["M22 12a1 1 0 0 1-10 0 1 1 0 0 0-10 0","M7 20.7a1 1 0 1 1 5-8.7 1 1 0 1 0 5-8.6","M7 3.3a1 1 0 1 1 5 8.6 1 1 0 1 0 5 8.6",["circle",{"cx":"12","cy":"12","r":"10"}]],"locate":[["line",{"x1":"2","x2":"5","y1":"12","y2":"12"}],["line",{"x1":"19","x2":"22","y1":"12","y2":"12"}],["line",{"x1":"12","x2":"12","y1":"2","y2":"5"}],["line",{"x1":"12","x2":"12","y1":"19","y2":"22"}],["circle",{"cx":"12","cy":"12","r":"7"}]],"locatefixed":[["line",{"x1":"2","x2":"5","y1":"12","y2":"12"}],["line",{"x1":"19","x2":"22","y1":"12","y2":"12"}],["line",{"x1":"12","x2":"12","y1":"2","y2":"5"}],["line",{"x1":"12","x2":"12","y1":"19","y2":"22"}],["circle",{"cx":"12","cy":"12","r":"7"}],["circle",{"cx":"12","cy":"12","r":"3"}]],"locateoff":[["line",{"x1":"2","x2":"5","y1":"12","y2":"12"}],["line",{"x1":"19","x2":"22","y1":"12","y2":"12"}],["line",{"x1":"12","x2":"12","y1":"2","y2":"5"}],["line",{"x1":"12","x2":"12","y1":"19","y2":"22"}],"M7.11 7.11C5.83 8.39 5 10.1 5 12c0 3.87 3.13 7 7 7 1.9 0 3.61-.83 4.89-2.11","M18.71 13.96c.19-.63.29-1.29.29-1.96 0-3.87-3.13-7-7-7-.67 0-1.33.1-1.96.29",["line",{"x1":"2","x2":"22","y1":"2","y2":"22"}]],"lock":[["rect",{"width":"18","height":"11","x":"3","y":"11","rx":"2","ry":"2"}],"M7 11V7a5 5 0 0 1 10 0v4"],"lockkeyhole":[["circle",{"cx":"12","cy":"16","r":"1"}],["rect",{"x":"3","y":"10","width":"18","height":"12","rx":"2"}],"M7 10V7a5 5 0 0 1 10 0v3"],"lockkeyholeopen":[["circle",{"cx":"12","cy":"16","r":"1"}],["rect",{"width":"18","height":"12","x":"3","y":"10","rx":"2"}],"M7 10V7a5 5 0 0 1 9.33-2.5"],"lockopen":[["rect",{"width":"18","height":"11","x":"3","y":"11","rx":"2","ry":"2"}],"M7 11V7a5 5 0 0 1 9.9-1"],"login":["M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4",["polyline",{"points":"10 17 15 12 10 7"}],["line",{"x1":"15","x2":"3","y1":"12","y2":"12"}]],"logout":["M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4",["polyline",{"points":"16 17 21 12 16 7"}],["line",{"x1":"21","x2":"9","y1":"12","y2":"12"}]],"logs":["M13 12h8","M13 18h8","M13 6h8","M3 12h1","M3 18h1","M3 6h1","M8 12h1","M8 18h1","M8 6h1"],"lollipop":[["circle",{"cx":"11","cy":"11","r":"8"}],"m21 21-4.3-4.3","M11 11a2 2 0 0 0 4 0 4 4 0 0 0-8 0 6 6 0 0 0 12 0"],"luggage":["M6 20a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2","M8 18V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v14","M10 20h4",["circle",{"cx":"16","cy":"20","r":"2"}],["circle",{"cx":"8","cy":"20","r":"2"}]],"magnet":["m6 15-4-4 6.75-6.77a7.79 7.79 0 0 1 11 11L13 22l-4-4 6.39-6.36a2.14 2.14 0 0 0-3-3L6 15","m5 8 4 4","m12 15 4 4"],"mail":[["rect",{"width":"20","height":"16","x":"2","y":"4","rx":"2"}],"m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"],"mailcheck":["M22 13V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v12c0 1.1.9 2 2 2h8","m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7","m16 19 2 2 4-4"],"mailminus":["M22 15V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v12c0 1.1.9 2 2 2h8","m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7","M16 19h6"],"mailopen":["M21.2 8.4c.5.38.8.97.8 1.6v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V10a2 2 0 0 1 .8-1.6l8-6a2 2 0 0 1 2.4 0l8 6Z","m22 10-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 10"],"mailplus":["M22 13V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v12c0 1.1.9 2 2 2h8","m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7","M19 16v6","M16 19h6"],"mailquestion":["M22 10.5V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v12c0 1.1.9 2 2 2h12.5","m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7","M18 15.28c.2-.4.5-.8.9-1a2.1 2.1 0 0 1 2.6.4c.3.4.5.8.5 1.3 0 1.3-2 2-2 2","M20 22v.01"],"mailsearch":["M22 12.5V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v12c0 1.1.9 2 2 2h7.5","m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7","M18 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z",["circle",{"cx":"18","cy":"18","r":"3"}],"m22 22-1.5-1.5"],"mailwarning":["M22 10.5V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v12c0 1.1.9 2 2 2h12.5","m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7","M20 14v4","M20 22v.01"],"mailx":["M22 13V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v12c0 1.1.9 2 2 2h9","m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7","m17 17 4 4","m21 17-4 4"],"mailbox":["M22 17a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9.5C2 7 4 5 6.5 5H18c2.2 0 4 1.8 4 4v8Z",["polyline",{"points":"15,9 18,9 18,11"}],"M6.5 5C9 5 11 7 11 9.5V17a2 2 0 0 1-2 2",["line",{"x1":"6","x2":"7","y1":"10","y2":"10"}]],"mails":[["rect",{"width":"16","height":"13","x":"6","y":"4","rx":"2"}],"m22 7-7.1 3.78c-.57.3-1.23.3-1.8 0L6 7","M2 8v11c0 1.1.9 2 2 2h14"],"map":["M14.106 5.553a2 2 0 0 0 1.788 0l3.659-1.83A1 1 0 0 1 21 4.619v12.764a1 1 0 0 1-.553.894l-4.553 2.277a2 2 0 0 1-1.788 0l-4.212-2.106a2 2 0 0 0-1.788 0l-3.659 1.83A1 1 0 0 1 3 19.381V6.618a1 1 0 0 1 .553-.894l4.553-2.277a2 2 0 0 1 1.788 0z","M15 5.764v15","M9 3.236v15"],"mappin":["M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0",["circle",{"cx":"12","cy":"10","r":"3"}]],"mappincheck":["M19.43 12.935c.357-.967.57-1.955.57-2.935a8 8 0 0 0-16 0c0 4.993 5.539 10.193 7.399 11.799a1 1 0 0 0 1.202 0 32.197 32.197 0 0 0 .813-.728",["circle",{"cx":"12","cy":"10","r":"3"}],"m16 18 2 2 4-4"],"mappincheckinside":["M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0","m9 10 2 2 4-4"],"mappinhouse":["M15 22a1 1 0 0 1-1-1v-4a1 1 0 0 1 .445-.832l3-2a1 1 0 0 1 1.11 0l3 2A1 1 0 0 1 22 17v4a1 1 0 0 1-1 1z","M18 10a8 8 0 0 0-16 0c0 4.993 5.539 10.193 7.399 11.799a1 1 0 0 0 .601.2","M18 22v-3",["circle",{"cx":"10","cy":"10","r":"3"}]],"mappinminus":["M18.977 14C19.6 12.701 20 11.343 20 10a8 8 0 0 0-16 0c0 4.993 5.539 10.193 7.399 11.799a1 1 0 0 0 1.202 0 32 32 0 0 0 .824-.738",["circle",{"cx":"12","cy":"10","r":"3"}],"M16 18h6"],"mappinminusinside":["M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0","M9 10h6"],"mappinoff":["M12.75 7.09a3 3 0 0 1 2.16 2.16","M17.072 17.072c-1.634 2.17-3.527 3.912-4.471 4.727a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 1.432-4.568","m2 2 20 20","M8.475 2.818A8 8 0 0 1 20 10c0 1.183-.31 2.377-.81 3.533","M9.13 9.13a3 3 0 0 0 3.74 3.74"],"mappinplus":["M19.914 11.105A7.298 7.298 0 0 0 20 10a8 8 0 0 0-16 0c0 4.993 5.539 10.193 7.399 11.799a1 1 0 0 0 1.202 0 32 32 0 0 0 .824-.738",["circle",{"cx":"12","cy":"10","r":"3"}],"M16 18h6","M19 15v6"],"mappinplusinside":["M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0","M12 7v6","M9 10h6"],"mappinx":["M19.752 11.901A7.78 7.78 0 0 0 20 10a8 8 0 0 0-16 0c0 4.993 5.539 10.193 7.399 11.799a1 1 0 0 0 1.202 0 19 19 0 0 0 .09-.077",["circle",{"cx":"12","cy":"10","r":"3"}],"m21.5 15.5-5 5","m21.5 20.5-5-5"],"mappinxinside":["M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0","m14.5 7.5-5 5","m9.5 7.5 5 5"],"mappinned":["M18 8c0 3.613-3.869 7.429-5.393 8.795a1 1 0 0 1-1.214 0C9.87 15.429 6 11.613 6 8a6 6 0 0 1 12 0",["circle",{"cx":"12","cy":"8","r":"2"}],"M8.714 14h-3.71a1 1 0 0 0-.948.683l-2.004 6A1 1 0 0 0 3 22h18a1 1 0 0 0 .948-1.316l-2-6a1 1 0 0 0-.949-.684h-3.712"],"martini":["M8 22h8","M12 11v11","m19 3-7 8-7-8Z"],"maximize":["M8 3H5a2 2 0 0 0-2 2v3","M21 8V5a2 2 0 0 0-2-2h-3","M3 16v3a2 2 0 0 0 2 2h3","M16 21h3a2 2 0 0 0 2-2v-3"],"maximize2":[["polyline",{"points":"15 3 21 3 21 9"}],["polyline",{"points":"9 21 3 21 3 15"}],["line",{"x1":"21","x2":"14","y1":"3","y2":"10"}],["line",{"x1":"3","x2":"10","y1":"21","y2":"14"}]],"medal":["M7.21 15 2.66 7.14a2 2 0 0 1 .13-2.2L4.4 2.8A2 2 0 0 1 6 2h12a2 2 0 0 1 1.6.8l1.6 2.14a2 2 0 0 1 .14 2.2L16.79 15","M11 12 5.12 2.2","m13 12 5.88-9.8","M8 7h8",["circle",{"cx":"12","cy":"17","r":"5"}],"M12 18v-2h-.5"],"megaphone":["m3 11 18-5v12L3 14v-3z","M11.6 16.8a3 3 0 1 1-5.8-1.6"],"megaphoneoff":["M9.26 9.26 3 11v3l14.14 3.14","M21 15.34V6l-7.31 2.03","M11.6 16.8a3 3 0 1 1-5.8-1.6",["line",{"x1":"2","x2":"22","y1":"2","y2":"22"}]],"meh":[["circle",{"cx":"12","cy":"12","r":"10"}],["line",{"x1":"8","x2":"16","y1":"15","y2":"15"}],["line",{"x1":"9","x2":"9.01","y1":"9","y2":"9"}],["line",{"x1":"15","x2":"15.01","y1":"9","y2":"9"}]],"memorystick":["M6 19v-3","M10 19v-3","M14 19v-3","M18 19v-3","M8 11V9","M16 11V9","M12 11V9","M2 15h20","M2 7a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v1.1a2 2 0 0 0 0 3.837V17a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-5.1a2 2 0 0 0 0-3.837Z"],"menu":[["line",{"x1":"4","x2":"20","y1":"12","y2":"12"}],["line",{"x1":"4","x2":"20","y1":"6","y2":"6"}],["line",{"x1":"4","x2":"20","y1":"18","y2":"18"}]],"merge":["m8 6 4-4 4 4","M12 2v10.3a4 4 0 0 1-1.172 2.872L4 22","m20 22-5-5"],"messagecircle":["M7.9 20A9 9 0 1 0 4 16.1L2 22Z"],"messagecirclecode":["M10 9.5 8 12l2 2.5","m14 9.5 2 2.5-2 2.5","M7.9 20A9 9 0 1 0 4 16.1L2 22z"],"messagecircledashed":["M13.5 3.1c-.5 0-1-.1-1.5-.1s-1 .1-1.6.0","M19.3 6.8a10.45 10.45 0 0 0-2.1-2.1","M20.9 13.5c.1-.5.1-1 .1-1.5s-.1-1-.1-1.5","M17.2 19.3a10.45 10.45 0 0 0 2.1-2.1","M10.5 20.9c.5.1 1 .1 1.6.0s1-.1 1.5-.1","M3.5 17.5 2 22l4.5-1.5","M3.1 10.5c0 .5-.1 1-.1 1.5s.1 1 .1 1.5","M6.8 4.7a10.45 10.45 0 0 0-2.1 2.1"],"messagecircleheart":["M7.9 20A9 9 0 1 0 4 16.1L2 22Z","M15.8 9.2a2.5 2.5 0 0 0-3.5 0l-.3.4-.35-.3a2.42 2.42 0 1 0-3.2 3.6l3.6 3.5 3.6-3.5c1.2-1.2 1.1-2.7.2-3.7"],"messagecirclemore":["M7.9 20A9 9 0 1 0 4 16.1L2 22Z","M8 12h.01","M12 12h.01","M16 12h.01"],"messagecircleoff":["M20.5 14.9A9 9 0 0 0 9.1 3.5","m2 2 20 20","M5.6 5.6C3 8.3 2.2 12.5 4 16l-2 6 6-2c3.4 1.8 7.6 1.1 10.3-1.7"],"messagecircleplus":["M7.9 20A9 9 0 1 0 4 16.1L2 22Z","M8 12h8","M12 8v8"],"messagecirclequestion":["M7.9 20A9 9 0 1 0 4 16.1L2 22Z","M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3","M12 17h.01"],"messagecirclereply":["M7.9 20A9 9 0 1 0 4 16.1L2 22Z","m10 15-3-3 3-3","M7 12h7a2 2 0 0 1 2 2v1"],"messagecirclewarning":["M7.9 20A9 9 0 1 0 4 16.1L2 22Z","M12 8v4","M12 16h.01"],"messagecirclex":["M7.9 20A9 9 0 1 0 4 16.1L2 22Z","m15 9-6 6","m9 9 6 6"],"messagesquare":["M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"],"messagesquarecode":["M10 7.5 8 10l2 2.5","m14 7.5 2 2.5-2 2.5","M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"],"messagesquaredashed":["M10 17H7l-4 4v-7","M14 17h1","M14 3h1","M19 3a2 2 0 0 1 2 2","M21 14v1a2 2 0 0 1-2 2","M21 9v1","M3 9v1","M5 3a2 2 0 0 0-2 2","M9 3h1"],"messagesquarediff":["m5 19-2 2V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2","M9 10h6","M12 7v6","M9 17h6"],"messagesquaredot":["M11.7 3H5a2 2 0 0 0-2 2v16l4-4h12a2 2 0 0 0 2-2v-2.7",["circle",{"cx":"18","cy":"6","r":"3"}]],"messagesquareheart":["M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z","M14.8 7.5a1.84 1.84 0 0 0-2.6 0l-.2.3-.3-.3a1.84 1.84 0 1 0-2.4 2.8L12 13l2.7-2.7c.9-.9.8-2.1.1-2.8"],"messagesquarelock":["M19 15v-2a2 2 0 1 0-4 0v2","M9 17H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v3.5",["rect",{"x":"13","y":"15","width":"8","height":"5","rx":"1"}]],"messagesquaremore":["M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z","M8 10h.01","M12 10h.01","M16 10h.01"],"messagesquareoff":["M21 15V5a2 2 0 0 0-2-2H9","m2 2 20 20","M3.6 3.6c-.4.3-.6.8-.6 1.4v16l4-4h10"],"messagesquareplus":["M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z","M12 7v6","M9 10h6"],"messagesquarequote":["M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z","M8 12a2 2 0 0 0 2-2V8H8","M14 12a2 2 0 0 0 2-2V8h-2"],"messagesquarereply":["M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z","m10 7-3 3 3 3","M17 13v-1a2 2 0 0 0-2-2H7"],"messagesquareshare":["M21 12v3a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h7","M16 3h5v5","m16 8 5-5"],"messagesquaretext":["M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z","M13 8H7","M17 12H7"],"messagesquarewarning":["M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z","M12 7v2","M12 13h.01"],"messagesquarex":["M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z","m14.5 7.5-5 5","m9.5 7.5 5 5"],"messagessquare":["M14 9a2 2 0 0 1-2 2H6l-4 4V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2z","M18 9h2a2 2 0 0 1 2 2v11l-4-4h-6a2 2 0 0 1-2-2v-1"],"mic":["M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z","M19 10v2a7 7 0 0 1-14 0v-2",["line",{"x1":"12","x2":"12","y1":"19","y2":"22"}]],"micoff":[["line",{"x1":"2","x2":"22","y1":"2","y2":"22"}],"M18.89 13.23A7.12 7.12 0 0 0 19 12v-2","M5 10v2a7 7 0 0 0 12 5","M15 9.34V5a3 3 0 0 0-5.68-1.33","M9 9v3a3 3 0 0 0 5.12 2.12",["line",{"x1":"12","x2":"12","y1":"19","y2":"22"}]],"micvocal":["m11 7.601-5.994 8.19a1 1 0 0 0 .1 1.298l.817.818a1 1 0 0 0 1.314.087L15.09 12","M16.5 21.174C15.5 20.5 14.372 20 13 20c-2.058 0-3.928 2.356-6 2-2.072-.356-2.775-3.369-1.5-4.5",["circle",{"cx":"16","cy":"7","r":"5"}]],"microchip":["M18 12h2","M18 16h2","M18 20h2","M18 4h2","M18 8h2","M4 12h2","M4 16h2","M4 20h2","M4 4h2","M4 8h2","M8 2a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2h-1.5c-.276 0-.494.227-.562.495a2 2 0 0 1-3.876 0C9.994 2.227 9.776 2 9.5 2z"],"microscope":["M6 18h8","M3 22h18","M14 22a7 7 0 1 0 0-14h-1","M9 14h2","M9 12a2 2 0 0 1-2-2V6h6v4a2 2 0 0 1-2 2Z","M12 6V3a1 1 0 0 0-1-1H9a1 1 0 0 0-1 1v3"],"microwave":[["rect",{"width":"20","height":"15","x":"2","y":"4","rx":"2"}],["rect",{"width":"8","height":"7","x":"6","y":"8","rx":"1"}],"M18 8v7","M6 19v2","M18 19v2"],"milestone":["M12 13v8","M12 3v3","M4 6a1 1 0 0 0-1 1v5a1 1 0 0 0 1 1h13a2 2 0 0 0 1.152-.365l3.424-2.317a1 1 0 0 0 0-1.635l-3.424-2.318A2 2 0 0 0 17 6z"],"milk":["M8 2h8","M9 2v2.789a4 4 0 0 1-.672 2.219l-.656.984A4 4 0 0 0 7 10.212V20a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2v-9.789a4 4 0 0 0-.672-2.219l-.656-.984A4 4 0 0 1 15 4.788V2","M7 15a6.472 6.472 0 0 1 5 0 6.47 6.47 0 0 0 5 0"],"milkoff":["M8 2h8","M9 2v1.343M15 2v2.789a4 4 0 0 0 .672 2.219l.656.984a4 4 0 0 1 .672 2.22v1.131M7.8 7.8l-.128.192A4 4 0 0 0 7 10.212V20a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2v-3","M7 15a6.47 6.47 0 0 1 5 0 6.472 6.472 0 0 0 3.435.435",["line",{"x1":"2","x2":"22","y1":"2","y2":"22"}]],"minimize":["M8 3v3a2 2 0 0 1-2 2H3","M21 8h-3a2 2 0 0 1-2-2V3","M3 16h3a2 2 0 0 1 2 2v3","M16 21v-3a2 2 0 0 1 2-2h3"],"minimize2":[["polyline",{"points":"4 14 10 14 10 20"}],["polyline",{"points":"20 10 14 10 14 4"}],["line",{"x1":"14","x2":"21","y1":"10","y2":"3"}],["line",{"x1":"3","x2":"10","y1":"21","y2":"14"}]],"minus":["M5 12h14"],"monitor":[["rect",{"width":"20","height":"14","x":"2","y":"3","rx":"2"}],["line",{"x1":"8","x2":"16","y1":"21","y2":"21"}],["line",{"x1":"12","x2":"12","y1":"17","y2":"21"}]],"monitorcheck":["m9 10 2 2 4-4",["rect",{"width":"20","height":"14","x":"2","y":"3","rx":"2"}],"M12 17v4","M8 21h8"],"monitorcog":["M12 17v4","m15.2 4.9-.9-.4","m15.2 7.1-.9.4","m16.9 3.2-.4-.9","m16.9 8.8-.4.9","m19.5 2.3-.4.9","m19.5 9.7-.4-.9","m21.7 4.5-.9.4","m21.7 7.5-.9-.4","M22 13v2a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7","M8 21h8",["circle",{"cx":"18","cy":"6","r":"3"}]],"monitordot":[["circle",{"cx":"19","cy":"6","r":"3"}],"M22 12v3a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h9","M12 17v4","M8 21h8"],"monitordown":["M12 13V7","m15 10-3 3-3-3",["rect",{"width":"20","height":"14","x":"2","y":"3","rx":"2"}],"M12 17v4","M8 21h8"],"monitoroff":["M17 17H4a2 2 0 0 1-2-2V5c0-1.5 1-2 1-2","M22 15V5a2 2 0 0 0-2-2H9","M8 21h8","M12 17v4","m2 2 20 20"],"monitorpause":["M10 13V7","M14 13V7",["rect",{"width":"20","height":"14","x":"2","y":"3","rx":"2"}],"M12 17v4","M8 21h8"],"monitorplay":["M10 7.75a.75.75 0 0 1 1.142-.638l3.664 2.249a.75.75 0 0 1 0 1.278l-3.664 2.25a.75.75 0 0 1-1.142-.64z","M12 17v4","M8 21h8",["rect",{"x":"2","y":"3","width":"20","height":"14","rx":"2"}]],"monitorsmartphone":["M18 8V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h8","M10 19v-3.96 3.15","M7 19h5",["rect",{"width":"6","height":"10","x":"16","y":"12","rx":"2"}]],"monitorspeaker":["M5.5 20H8","M17 9h.01",["rect",{"width":"10","height":"16","x":"12","y":"4","rx":"2"}],"M8 6H4a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h4",["circle",{"cx":"17","cy":"15","r":"1"}]],"monitorstop":["M12 17v4","M8 21h8",["rect",{"x":"2","y":"3","width":"20","height":"14","rx":"2"}],["rect",{"x":"9","y":"7","width":"6","height":"6","rx":"1"}]],"monitorup":["m9 10 3-3 3 3","M12 13V7",["rect",{"width":"20","height":"14","x":"2","y":"3","rx":"2"}],"M12 17v4","M8 21h8"],"monitorx":["m14.5 12.5-5-5","m9.5 12.5 5-5",["rect",{"width":"20","height":"14","x":"2","y":"3","rx":"2"}],"M12 17v4","M8 21h8"],"moon":["M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"],"moonstar":["M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9","M20 3v4","M22 5h-4"],"mountain":["m8 3 4 8 5-5 5 15H2L8 3z"],"mountainsnow":["m8 3 4 8 5-5 5 15H2L8 3z","M4.14 15.08c2.62-1.57 5.24-1.43 7.86.42 2.74 1.94 5.49 2 8.23.19"],"mouse":[["rect",{"x":"5","y":"2","width":"14","height":"20","rx":"7"}],"M12 6v4"],"mouseoff":["M12 6v.343","M18.218 18.218A7 7 0 0 1 5 15V9a7 7 0 0 1 .782-3.218","M19 13.343V9A7 7 0 0 0 8.56 2.902","M22 22 2 2"],"mousepointer":["M12.586 12.586 19 19","M3.688 3.037a.497.497 0 0 0-.651.651l6.5 15.999a.501.501 0 0 0 .947-.062l1.569-6.083a2 2 0 0 1 1.448-1.479l6.124-1.579a.5.5 0 0 0 .063-.947z"],"mousepointer2":["M4.037 4.688a.495.495 0 0 1 .651-.651l16 6.5a.5.5 0 0 1-.063.947l-6.124 1.58a2 2 0 0 0-1.438 1.435l-1.579 6.126a.5.5 0 0 1-.947.063z"],"mousepointerban":["M2.034 2.681a.498.498 0 0 1 .647-.647l9 3.5a.5.5 0 0 1-.033.944L8.204 7.545a1 1 0 0 0-.66.66l-1.066 3.443a.5.5 0 0 1-.944.033z",["circle",{"cx":"16","cy":"16","r":"6"}],"m11.8 11.8 8.4 8.4"],"mousepointerclick":["M14 4.1 12 6","m5.1 8-2.9-.8","m6 12-1.9 2","M7.2 2.2 8 5.1","M9.037 9.69a.498.498 0 0 1 .653-.653l11 4.5a.5.5 0 0 1-.074.949l-4.349 1.041a1 1 0 0 0-.74.739l-1.04 4.35a.5.5 0 0 1-.95.074z"],"move":["M12 2v20","m15 19-3 3-3-3","m19 9 3 3-3 3","M2 12h20","m5 9-3 3 3 3","m9 5 3-3 3 3"],"move3d":["M5 3v16h16","m5 19 6-6","m2 6 3-3 3 3","m18 16 3 3-3 3"],"movediagonal":["M11 19H5v-6","M13 5h6v6","M19 5 5 19"],"movediagonal2":["M19 13v6h-6","M5 11V5h6","m5 5 14 14"],"movedown":["M8 18L12 22L16 18","M12 2V22"],"movedownleft":["M11 19H5V13","M19 5L5 19"],"movedownright":["M19 13V19H13","M5 5L19 19"],"movehorizontal":["m18 8 4 4-4 4","M2 12h20","m6 8-4 4 4 4"],"moveleft":["M6 8L2 12L6 16","M2 12H22"],"moveright":["M18 8L22 12L18 16","M2 12H22"],"moveup":["M8 6L12 2L16 6","M12 2V22"],"moveupleft":["M5 11V5H11","M5 5L19 19"],"moveupright":["M13 5H19V11","M19 5L5 19"],"movevertical":["M12 2v20","m8 18 4 4 4-4","m8 6 4-4 4 4"],"music":["M9 18V5l12-2v13",["circle",{"cx":"6","cy":"18","r":"3"}],["circle",{"cx":"18","cy":"16","r":"3"}]],"music2":[["circle",{"cx":"8","cy":"18","r":"4"}],"M12 18V2l7 4"],"music3":[["circle",{"cx":"12","cy":"18","r":"4"}],"M16 18V2"],"music4":["M9 18V5l12-2v13","m9 9 12-2",["circle",{"cx":"6","cy":"18","r":"3"}],["circle",{"cx":"18","cy":"16","r":"3"}]],"navigation":[["polygon",{"points":"3 11 22 2 13 21 11 13 3 11"}]],"navigation2":[["polygon",{"points":"12 2 19 21 12 17 5 21 12 2"}]],"navigation2off":["M9.31 9.31 5 21l7-4 7 4-1.17-3.17","M14.53 8.88 12 2l-1.17 3.17",["line",{"x1":"2","x2":"22","y1":"2","y2":"22"}]],"navigationoff":["M8.43 8.43 3 11l8 2 2 8 2.57-5.43","M17.39 11.73 22 2l-9.73 4.61",["line",{"x1":"2","x2":"22","y1":"2","y2":"22"}]],"network":[["rect",{"x":"16","y":"16","width":"6","height":"6","rx":"1"}],["rect",{"x":"2","y":"16","width":"6","height":"6","rx":"1"}],["rect",{"x":"9","y":"2","width":"6","height":"6","rx":"1"}],"M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3","M12 12V8"],"newspaper":["M4 22h16a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2H8a2 2 0 0 0-2 2v16a2 2 0 0 1-2 2Zm0 0a2 2 0 0 1-2-2v-9c0-1.1.9-2 2-2h2","M18 14h-8","M15 18h-5","M10 6h8v4h-8V6Z"],"nfc":["M6 8.32a7.43 7.43 0 0 1 0 7.36","M9.46 6.21a11.76 11.76 0 0 1 0 11.58","M12.91 4.1a15.91 15.91 0 0 1 .01 15.8","M16.37 2a20.16 20.16 0 0 1 0 20"],"notebook":["M2 6h4","M2 10h4","M2 14h4","M2 18h4",["rect",{"width":"16","height":"20","x":"4","y":"2","rx":"2"}],"M16 2v20"],"notebookpen":["M13.4 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7.4","M2 6h4","M2 10h4","M2 14h4","M2 18h4","M21.378 5.626a1 1 0 1 0-3.004-3.004l-5.01 5.012a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506z"],"notebooktabs":["M2 6h4","M2 10h4","M2 14h4","M2 18h4",["rect",{"width":"16","height":"20","x":"4","y":"2","rx":"2"}],"M15 2v20","M15 7h5","M15 12h5","M15 17h5"],"notebooktext":["M2 6h4","M2 10h4","M2 14h4","M2 18h4",["rect",{"width":"16","height":"20","x":"4","y":"2","rx":"2"}],"M9.5 8h5","M9.5 12H16","M9.5 16H14"],"notepadtext":["M8 2v4","M12 2v4","M16 2v4",["rect",{"width":"16","height":"18","x":"4","y":"4","rx":"2"}],"M8 10h6","M8 14h8","M8 18h5"],"notepadtextdashed":["M8 2v4","M12 2v4","M16 2v4","M16 4h2a2 2 0 0 1 2 2v2","M20 12v2","M20 18v2a2 2 0 0 1-2 2h-1","M13 22h-2","M7 22H6a2 2 0 0 1-2-2v-2","M4 14v-2","M4 8V6a2 2 0 0 1 2-2h2","M8 10h6","M8 14h8","M8 18h5"],"nut":["M12 4V2","M5 10v4a7.004 7.004 0 0 0 5.277 6.787c.412.104.802.292 1.102.592L12 22l.621-.621c.3-.3.69-.488 1.102-.592A7.003 7.003 0 0 0 19 14v-4","M12 4C8 4 4.5 6 4 8c-.243.97-.919 1.952-2 3 1.31-.082 1.972-.29 3-1 .54.92.982 1.356 2 2 1.452-.647 1.954-1.098 2.5-2 .595.995 1.151 1.427 2.5 2 1.31-.621 1.862-1.058 2.5-2 .629.977 1.162 1.423 2.5 2 1.209-.548 1.68-.967 2-2 1.032.916 1.683 1.157 3 1-1.297-1.036-1.758-2.03-2-3-.5-2-4-4-8-4Z"],"nutoff":["M12 4V2","M5 10v4a7.004 7.004 0 0 0 5.277 6.787c.412.104.802.292 1.102.592L12 22l.621-.621c.3-.3.69-.488 1.102-.592a7.01 7.01 0 0 0 4.125-2.939","M19 10v3.343","M12 12c-1.349-.573-1.905-1.005-2.5-2-.546.902-1.048 1.353-2.5 2-1.018-.644-1.46-1.08-2-2-1.028.71-1.69.918-3 1 1.081-1.048 1.757-2.03 2-3 .194-.776.84-1.551 1.79-2.21m11.654 5.997c.887-.457 1.28-.891 1.556-1.787 1.032.916 1.683 1.157 3 1-1.297-1.036-1.758-2.03-2-3-.5-2-4-4-8-4-.74 0-1.461.068-2.15.192",["line",{"x1":"2","x2":"22","y1":"2","y2":"22"}]],"octagon":["M2.586 16.726A2 2 0 0 1 2 15.312V8.688a2 2 0 0 1 .586-1.414l4.688-4.688A2 2 0 0 1 8.688 2h6.624a2 2 0 0 1 1.414.586l4.688 4.688A2 2 0 0 1 22 8.688v6.624a2 2 0 0 1-.586 1.414l-4.688 4.688a2 2 0 0 1-1.414.586H8.688a2 2 0 0 1-1.414-.586z"],"octagonalert":["M12 16h.01","M12 8v4","M15.312 2a2 2 0 0 1 1.414.586l4.688 4.688A2 2 0 0 1 22 8.688v6.624a2 2 0 0 1-.586 1.414l-4.688 4.688a2 2 0 0 1-1.414.586H8.688a2 2 0 0 1-1.414-.586l-4.688-4.688A2 2 0 0 1 2 15.312V8.688a2 2 0 0 1 .586-1.414l4.688-4.688A2 2 0 0 1 8.688 2z"],"octagonminus":["M2.586 16.726A2 2 0 0 1 2 15.312V8.688a2 2 0 0 1 .586-1.414l4.688-4.688A2 2 0 0 1 8.688 2h6.624a2 2 0 0 1 1.414.586l4.688 4.688A2 2 0 0 1 22 8.688v6.624a2 2 0 0 1-.586 1.414l-4.688 4.688a2 2 0 0 1-1.414.586H8.688a2 2 0 0 1-1.414-.586z","M8 12h8"],"octagonpause":["M10 15V9","M14 15V9","M2.586 16.726A2 2 0 0 1 2 15.312V8.688a2 2 0 0 1 .586-1.414l4.688-4.688A2 2 0 0 1 8.688 2h6.624a2 2 0 0 1 1.414.586l4.688 4.688A2 2 0 0 1 22 8.688v6.624a2 2 0 0 1-.586 1.414l-4.688 4.688a2 2 0 0 1-1.414.586H8.688a2 2 0 0 1-1.414-.586z"],"octagonx":["m15 9-6 6","M2.586 16.726A2 2 0 0 1 2 15.312V8.688a2 2 0 0 1 .586-1.414l4.688-4.688A2 2 0 0 1 8.688 2h6.624a2 2 0 0 1 1.414.586l4.688 4.688A2 2 0 0 1 22 8.688v6.624a2 2 0 0 1-.586 1.414l-4.688 4.688a2 2 0 0 1-1.414.586H8.688a2 2 0 0 1-1.414-.586z","m9 9 6 6"],"omega":["M3 20h4.5a.5.5 0 0 0 .5-.5v-.282a.52.52 0 0 0-.247-.437 8 8 0 1 1 8.494-.001.52.52 0 0 0-.247.438v.282a.5.5 0 0 0 .5.5H21"],"option":["M3 3h6l6 18h6","M14 3h7"],"orbit":[["circle",{"cx":"12","cy":"12","r":"3"}],["circle",{"cx":"19","cy":"5","r":"2"}],["circle",{"cx":"5","cy":"19","r":"2"}],"M10.4 21.9a10 10 0 0 0 9.941-15.416","M13.5 2.1a10 10 0 0 0-9.841 15.416"],"origami":["M12 12V4a1 1 0 0 1 1-1h6.297a1 1 0 0 1 .651 1.759l-4.696 4.025","m12 21-7.414-7.414A2 2 0 0 1 4 12.172V6.415a1.002 1.002 0 0 1 1.707-.707L20 20.009","m12.214 3.381 8.414 14.966a1 1 0 0 1-.167 1.199l-1.168 1.163a1 1 0 0 1-.706.291H6.351a1 1 0 0 1-.625-.219L3.25 18.8a1 1 0 0 1 .631-1.781l4.165.027"],"package":["M11 21.73a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73z","M12 22V12","m3.3 7 7.703 4.734a2 2 0 0 0 1.994 0L20.7 7","m7.5 4.27 9 5.15"],"package2":["M3 9h18v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9Z","m3 9 2.45-4.9A2 2 0 0 1 7.24 3h9.52a2 2 0 0 1 1.8 1.1L21 9","M12 3v6"],"packagecheck":["m16 16 2 2 4-4","M21 10V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l2-1.14","m7.5 4.27 9 5.15",["polyline",{"points":"3.29 7 12 12 20.71 7"}],["line",{"x1":"12","x2":"12","y1":"22","y2":"12"}]],"packageminus":["M16 16h6","M21 10V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l2-1.14","m7.5 4.27 9 5.15",["polyline",{"points":"3.29 7 12 12 20.71 7"}],["line",{"x1":"12","x2":"12","y1":"22","y2":"12"}]],"packageopen":["M12 22v-9","M15.17 2.21a1.67 1.67 0 0 1 1.63 0L21 4.57a1.93 1.93 0 0 1 0 3.36L8.82 14.79a1.655 1.655 0 0 1-1.64 0L3 12.43a1.93 1.93 0 0 1 0-3.36z","M20 13v3.87a2.06 2.06 0 0 1-1.11 1.83l-6 3.08a1.93 1.93 0 0 1-1.78 0l-6-3.08A2.06 2.06 0 0 1 4 16.87V13","M21 12.43a1.93 1.93 0 0 0 0-3.36L8.83 2.2a1.64 1.64 0 0 0-1.63 0L3 4.57a1.93 1.93 0 0 0 0 3.36l12.18 6.86a1.636 1.636 0 0 0 1.63 0z"],"packageplus":["M16 16h6","M19 13v6","M21 10V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l2-1.14","m7.5 4.27 9 5.15",["polyline",{"points":"3.29 7 12 12 20.71 7"}],["line",{"x1":"12","x2":"12","y1":"22","y2":"12"}]],"packagesearch":["M21 10V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l2-1.14","m7.5 4.27 9 5.15",["polyline",{"points":"3.29 7 12 12 20.71 7"}],["line",{"x1":"12","x2":"12","y1":"22","y2":"12"}],["circle",{"cx":"18.5","cy":"15.5","r":"2.5"}],"M20.27 17.27 22 19"],"packagex":["M21 10V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l2-1.14","m7.5 4.27 9 5.15",["polyline",{"points":"3.29 7 12 12 20.71 7"}],["line",{"x1":"12","x2":"12","y1":"22","y2":"12"}],"m17 13 5 5m-5 0 5-5"],"paintbucket":["m19 11-8-8-8.6 8.6a2 2 0 0 0 0 2.8l5.2 5.2c.8.8 2 .8 2.8 0L19 11Z","m5 2 5 5","M2 13h15","M22 20a2 2 0 1 1-4 0c0-1.6 1.7-2.4 2-4 .3 1.6 2 2.4 2 4Z"],"paintroller":[["rect",{"width":"16","height":"6","x":"2","y":"2","rx":"2"}],"M10 16v-2a2 2 0 0 1 2-2h8a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2",["rect",{"width":"4","height":"6","x":"8","y":"16","rx":"1"}]],"paintbrush":["m14.622 17.897-10.68-2.913","M18.376 2.622a1 1 0 1 1 3.002 3.002L17.36 9.643a.5.5 0 0 0 0 .707l.944.944a2.41 2.41 0 0 1 0 3.408l-.944.944a.5.5 0 0 1-.707 0L8.354 7.348a.5.5 0 0 1 0-.707l.944-.944a2.41 2.41 0 0 1 3.408 0l.944.944a.5.5 0 0 0 .707 0z","M9 8c-1.804 2.71-3.97 3.46-6.583 3.948a.507.507 0 0 0-.302.819l7.32 8.883a1 1 0 0 0 1.185.204C12.735 20.405 16 16.792 16 15"],"paintbrushvertical":["M10 2v2","M14 2v4","M17 2a1 1 0 0 1 1 1v9H6V3a1 1 0 0 1 1-1z","M6 12a1 1 0 0 0-1 1v1a2 2 0 0 0 2 2h2a1 1 0 0 1 1 1v2.9a2 2 0 1 0 4 0V17a1 1 0 0 1 1-1h2a2 2 0 0 0 2-2v-1a1 1 0 0 0-1-1"],"palette":[["circle",{"cx":"13.5","cy":"6.5","r":".5","fill":"currentColor"}],["circle",{"cx":"17.5","cy":"10.5","r":".5","fill":"currentColor"}],["circle",{"cx":"8.5","cy":"7.5","r":".5","fill":"currentColor"}],["circle",{"cx":"6.5","cy":"12.5","r":".5","fill":"currentColor"}],"M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z"],"panelbottom":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M3 15h18"],"panelbottomclose":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M3 15h18","m15 8-3 3-3-3"],"panelbottomdashed":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M14 15h1","M19 15h2","M3 15h2","M9 15h1"],"panelbottomopen":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M3 15h18","m9 10 3-3 3 3"],"panelleft":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M9 3v18"],"panelleftclose":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M9 3v18","m16 15-3-3 3-3"],"panelleftdashed":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M9 14v1","M9 19v2","M9 3v2","M9 9v1"],"panelleftopen":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M9 3v18","m14 9 3 3-3 3"],"panelright":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M15 3v18"],"panelrightclose":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M15 3v18","m8 9 3 3-3 3"],"panelrightdashed":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M15 14v1","M15 19v2","M15 3v2","M15 9v1"],"panelrightopen":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M15 3v18","m10 15-3-3 3-3"],"paneltop":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M3 9h18"],"paneltopclose":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M3 9h18","m9 16 3-3 3 3"],"paneltopdashed":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M14 9h1","M19 9h2","M3 9h2","M9 9h1"],"paneltopopen":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M3 9h18","m15 14-3 3-3-3"],"panelsleftbottom":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M9 3v18","M9 15h12"],"panelsrightbottom":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M3 15h12","M15 3v18"],"panelstopleft":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M3 9h18","M9 21V9"],"paperclip":["M13.234 20.252 21 12.3","m16 6-8.414 8.586a2 2 0 0 0 0 2.828 2 2 0 0 0 2.828 0l8.414-8.586a4 4 0 0 0 0-5.656 4 4 0 0 0-5.656 0l-8.415 8.585a6 6 0 1 0 8.486 8.486"],"parentheses":["M8 21s-4-3-4-9 4-9 4-9","M16 3s4 3 4 9-4 9-4 9"],"parkingmeter":["M11 15h2","M12 12v3","M12 19v3","M15.282 19a1 1 0 0 0 .948-.68l2.37-6.988a7 7 0 1 0-13.2 0l2.37 6.988a1 1 0 0 0 .948.68z","M9 9a3 3 0 1 1 6 0"],"partypopper":["M5.8 11.3 2 22l10.7-3.79","M4 3h.01","M22 8h.01","M15 2h.01","M22 20h.01","m22 2-2.24.75a2.9 2.9 0 0 0-1.96 3.12c.1.86-.57 1.63-1.45 1.63h-.38c-.86 0-1.6.6-1.76 1.44L14 10","m22 13-.82-.33c-.86-.34-1.82.2-1.98 1.11c-.11.7-.72 1.22-1.43 1.22H17","m11 2 .33.82c.34.86-.2 1.82-1.11 1.98C9.52 4.9 9 5.52 9 6.23V7","M11 13c1.93 1.93 2.83 4.17 2 5-.83.83-3.07-.07-5-2-1.93-1.93-2.83-4.17-2-5 .83-.83 3.07.07 5 2Z"],"pause":[["rect",{"x":"14","y":"4","width":"4","height":"16","rx":"1"}],["rect",{"x":"6","y":"4","width":"4","height":"16","rx":"1"}]],"pawprint":[["circle",{"cx":"11","cy":"4","r":"2"}],["circle",{"cx":"18","cy":"8","r":"2"}],["circle",{"cx":"20","cy":"16","r":"2"}],"M9 10a5 5 0 0 1 5 5v3.5a3.5 3.5 0 0 1-6.84 1.045Q6.52 17.48 4.46 16.84A3.5 3.5 0 0 1 5.5 10Z"],"pccase":[["rect",{"width":"14","height":"20","x":"5","y":"2","rx":"2"}],"M15 14h.01","M9 6h6","M9 10h6"],"pen":["M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"],"penline":["M12 20h9","M16.376 3.622a1 1 0 0 1 3.002 3.002L7.368 18.635a2 2 0 0 1-.855.506l-2.872.838a.5.5 0 0 1-.62-.62l.838-2.872a2 2 0 0 1 .506-.854z"],"penoff":["m10 10-6.157 6.162a2 2 0 0 0-.5.833l-1.322 4.36a.5.5 0 0 0 .622.624l4.358-1.323a2 2 0 0 0 .83-.5L14 13.982","m12.829 7.172 4.359-4.346a1 1 0 1 1 3.986 3.986l-4.353 4.353","m2 2 20 20"],"pentool":["M15.707 21.293a1 1 0 0 1-1.414 0l-1.586-1.586a1 1 0 0 1 0-1.414l5.586-5.586a1 1 0 0 1 1.414 0l1.586 1.586a1 1 0 0 1 0 1.414z","m18 13-1.375-6.874a1 1 0 0 0-.746-.776L3.235 2.028a1 1 0 0 0-1.207 1.207L5.35 15.879a1 1 0 0 0 .776.746L13 18","m2.3 2.3 7.286 7.286",["circle",{"cx":"11","cy":"11","r":"2"}]],"pencil":["M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z","m15 5 4 4"],"pencilline":["M12 20h9","M16.376 3.622a1 1 0 0 1 3.002 3.002L7.368 18.635a2 2 0 0 1-.855.506l-2.872.838a.5.5 0 0 1-.62-.62l.838-2.872a2 2 0 0 1 .506-.854z","m15 5 3 3"],"penciloff":["m10 10-6.157 6.162a2 2 0 0 0-.5.833l-1.322 4.36a.5.5 0 0 0 .622.624l4.358-1.323a2 2 0 0 0 .83-.5L14 13.982","m12.829 7.172 4.359-4.346a1 1 0 1 1 3.986 3.986l-4.353 4.353","m15 5 4 4","m2 2 20 20"],"pencilruler":["M13 7 8.7 2.7a2.41 2.41 0 0 0-3.4 0L2.7 5.3a2.41 2.41 0 0 0 0 3.4L7 13","m8 6 2-2","m18 16 2-2","m17 11 4.3 4.3c.94.94.94 2.46 0 3.4l-2.6 2.6c-.94.94-2.46.94-3.4 0L11 17","M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z","m15 5 4 4"],"pentagon":["M10.83 2.38a2 2 0 0 1 2.34 0l8 5.74a2 2 0 0 1 .73 2.25l-3.04 9.26a2 2 0 0 1-1.9 1.37H7.04a2 2 0 0 1-1.9-1.37L2.1 10.37a2 2 0 0 1 .73-2.25z"],"percent":[["line",{"x1":"19","x2":"5","y1":"5","y2":"19"}],["circle",{"cx":"6.5","cy":"6.5","r":"2.5"}],["circle",{"cx":"17.5","cy":"17.5","r":"2.5"}]],"personstanding":[["circle",{"cx":"12","cy":"5","r":"1"}],"m9 20 3-6 3 6","m6 8 6 2 6-2","M12 10v4"],"philippinepeso":["M20 11H4","M20 7H4","M7 21V4a1 1 0 0 1 1-1h4a1 1 0 0 1 0 12H7"],"phone":["M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"],"phonecall":["M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z","M14.05 2a9 9 0 0 1 8 7.94","M14.05 6A5 5 0 0 1 18 10"],"phoneforwarded":[["polyline",{"points":"18 2 22 6 18 10"}],["line",{"x1":"14","x2":"22","y1":"6","y2":"6"}],"M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"],"phoneincoming":[["polyline",{"points":"16 2 16 8 22 8"}],["line",{"x1":"22","x2":"16","y1":"2","y2":"8"}],"M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"],"phonemissed":[["line",{"x1":"22","x2":"16","y1":"2","y2":"8"}],["line",{"x1":"16","x2":"22","y1":"2","y2":"8"}],"M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"],"phoneoff":["M10.68 13.31a16 16 0 0 0 3.41 2.6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7 2 2 0 0 1 1.72 2v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.42 19.42 0 0 1-3.33-2.67m-2.67-3.34a19.79 19.79 0 0 1-3.07-8.63A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91",["line",{"x1":"22","x2":"2","y1":"2","y2":"22"}]],"phoneoutgoing":[["polyline",{"points":"22 8 22 2 16 2"}],["line",{"x1":"16","x2":"22","y1":"8","y2":"2"}],"M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"],"pi":[["line",{"x1":"9","x2":"9","y1":"4","y2":"20"}],"M4 7c0-1.7 1.3-3 3-3h13","M18 20c-1.7 0-3-1.3-3-3V4"],"piano":["M18.5 8c-1.4 0-2.6-.8-3.2-2A6.87 6.87 0 0 0 2 9v11a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-8.5C22 9.6 20.4 8 18.5 8","M2 14h20","M6 14v4","M10 14v4","M14 14v4","M18 14v4"],"pickaxe":["M14.531 12.469 6.619 20.38a1 1 0 1 1-3-3l7.912-7.912","M15.686 4.314A12.5 12.5 0 0 0 5.461 2.958 1 1 0 0 0 5.58 4.71a22 22 0 0 1 6.318 3.393","M17.7 3.7a1 1 0 0 0-1.4 0l-4.6 4.6a1 1 0 0 0 0 1.4l2.6 2.6a1 1 0 0 0 1.4 0l4.6-4.6a1 1 0 0 0 0-1.4z","M19.686 8.314a12.501 12.501 0 0 1 1.356 10.225 1 1 0 0 1-1.751-.119 22 22 0 0 0-3.393-6.319"],"pictureinpicture":["M2 10h6V4","m2 4 6 6","M21 10V7a2 2 0 0 0-2-2h-7","M3 14v2a2 2 0 0 0 2 2h3",["rect",{"x":"12","y":"14","width":"10","height":"7","rx":"1"}]],"pictureinpicture2":["M21 9V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v10c0 1.1.9 2 2 2h4",["rect",{"width":"10","height":"7","x":"12","y":"13","rx":"2"}]],"piggybank":["M19 5c-1.5 0-2.8 1.4-3 2-3.5-1.5-11-.3-11 5 0 1.8 0 3 2 4.5V20h4v-2h3v2h4v-4c1-.5 1.7-1 2-2h2v-4h-2c0-1-.5-1.5-1-2V5z","M2 9v1c0 1.1.9 2 2 2h1","M16 11h.01"],"pilcrow":["M13 4v16","M17 4v16","M19 4H9.5a4.5 4.5 0 0 0 0 9H13"],"pilcrowleft":["M14 3v11","M14 9h-3a3 3 0 0 1 0-6h9","M18 3v11","M22 18H2l4-4","m6 22-4-4"],"pilcrowright":["M10 3v11","M10 9H7a1 1 0 0 1 0-6h8","M14 3v11","m18 14 4 4H2","m22 18-4 4"],"pill":["m10.5 20.5 10-10a4.95 4.95 0 1 0-7-7l-10 10a4.95 4.95 0 1 0 7 7Z","m8.5 8.5 7 7"],"pillbottle":["M18 11h-4a1 1 0 0 0-1 1v5a1 1 0 0 0 1 1h4","M6 7v13a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7",["rect",{"width":"16","height":"5","x":"4","y":"2","rx":"1"}]],"pin":["M12 17v5","M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"],"pinoff":["M12 17v5","M15 9.34V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H7.89","m2 2 20 20","M9 9v1.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h11"],"pipette":["m2 22 1-1h3l9-9","M3 21v-3l9-9","m15 6 3.4-3.4a2.1 2.1 0 1 1 3 3L18 9l.4.4a2.1 2.1 0 1 1-3 3l-3.8-3.8a2.1 2.1 0 1 1 3-3l.4.4Z"],"pizza":["m12 14-1 1","m13.75 18.25-1.25 1.42","M17.775 5.654a15.68 15.68 0 0 0-12.121 12.12","M18.8 9.3a1 1 0 0 0 2.1 7.7","M21.964 20.732a1 1 0 0 1-1.232 1.232l-18-5a1 1 0 0 1-.695-1.232A19.68 19.68 0 0 1 15.732 2.037a1 1 0 0 1 1.232.695z"],"plane":["M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z"],"planelanding":["M2 22h20","M3.77 10.77 2 9l2-4.5 1.1.55c.55.28.9.84.9 1.45s.35 1.17.9 1.45L8 8.5l3-6 1.05.53a2 2 0 0 1 1.09 1.52l.72 5.4a2 2 0 0 0 1.09 1.52l4.4 2.2c.42.22.78.55 1.01.96l.6 1.03c.49.88-.06 1.98-1.06 2.1l-1.18.15c-.47.06-.95-.02-1.37-.24L4.29 11.15a2 2 0 0 1-.52-.38Z"],"planetakeoff":["M2 22h20","M6.36 17.4 4 17l-2-4 1.1-.55a2 2 0 0 1 1.8 0l.17.1a2 2 0 0 0 1.8 0L8 12 5 6l.9-.45a2 2 0 0 1 2.09.2l4.02 3a2 2 0 0 0 2.1.2l4.19-2.06a2.41 2.41 0 0 1 1.73-.17L21 7a1.4 1.4 0 0 1 .87 1.99l-.38.76c-.23.46-.6.84-1.07 1.08L7.58 17.2a2 2 0 0 1-1.22.18Z"],"play":[["polygon",{"points":"6 3 20 12 6 21 6 3"}]],"plug":["M12 22v-5","M9 8V2","M15 8V2","M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"],"plug2":["M9 2v6","M15 2v6","M12 17v5","M5 8h14","M6 11V8h12v3a6 6 0 1 1-12 0Z"],"plugzap":["M6.3 20.3a2.4 2.4 0 0 0 3.4 0L12 18l-6-6-2.3 2.3a2.4 2.4 0 0 0 0 3.4Z","m2 22 3-3","M7.5 13.5 10 11","M10.5 16.5 13 14","m18 3-4 4h6l-4 4"],"plus":["M5 12h14","M12 5v14"],"pocket":["M4 3h16a2 2 0 0 1 2 2v6a10 10 0 0 1-10 10A10 10 0 0 1 2 11V5a2 2 0 0 1 2-2z",["polyline",{"points":"8 10 12 14 16 10"}]],"pocketknife":["M3 2v1c0 1 2 1 2 2S3 6 3 7s2 1 2 2-2 1-2 2 2 1 2 2","M18 6h.01","M6 18h.01","M20.83 8.83a4 4 0 0 0-5.66-5.66l-12 12a4 4 0 1 0 5.66 5.66Z","M18 11.66V22a4 4 0 0 0 4-4V6"],"podcast":["M16.85 18.58a9 9 0 1 0-9.7 0","M8 14a5 5 0 1 1 8 0",["circle",{"cx":"12","cy":"11","r":"1"}],"M13 17a1 1 0 1 0-2 0l.5 4.5a.5.5 0 1 0 1 0Z"],"pointer":["M22 14a8 8 0 0 1-8 8","M18 11v-1a2 2 0 0 0-2-2a2 2 0 0 0-2 2","M14 10V9a2 2 0 0 0-2-2a2 2 0 0 0-2 2v1","M10 9.5V4a2 2 0 0 0-2-2a2 2 0 0 0-2 2v10","M18 11a2 2 0 1 1 4 0v3a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"],"pointeroff":["M10 4.5V4a2 2 0 0 0-2.41-1.957","M13.9 8.4a2 2 0 0 0-1.26-1.295","M21.7 16.2A8 8 0 0 0 22 14v-3a2 2 0 1 0-4 0v-1a2 2 0 0 0-3.63-1.158","m7 15-1.8-1.8a2 2 0 0 0-2.79 2.86L6 19.7a7.74 7.74 0 0 0 6 2.3h2a8 8 0 0 0 5.657-2.343","M6 6v8","m2 2 20 20"],"popcorn":["M18 8a2 2 0 0 0 0-4 2 2 0 0 0-4 0 2 2 0 0 0-4 0 2 2 0 0 0-4 0 2 2 0 0 0 0 4","M10 22 9 8","m14 22 1-14","M20 8c.5 0 .9.4.8 1l-2.6 12c-.1.5-.7 1-1.2 1H7c-.6 0-1.1-.4-1.2-1L3.2 9c-.1-.6.3-1 .8-1Z"],"popsicle":["M18.6 14.4c.8-.8.8-2 0-2.8l-8.1-8.1a4.95 4.95 0 1 0-7.1 7.1l8.1 8.1c.9.7 2.1.7 2.9-.1Z","m22 22-5.5-5.5"],"poundsterling":["M18 7c0-5.333-8-5.333-8 0","M10 7v14","M6 21h12","M6 13h10"],"power":["M12 2v10","M18.4 6.6a9 9 0 1 1-12.77.04"],"poweroff":["M18.36 6.64A9 9 0 0 1 20.77 15","M6.16 6.16a9 9 0 1 0 12.68 12.68","M12 2v4","m2 2 20 20"],"presentation":["M2 3h20","M21 3v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V3","m7 21 5-5 5 5"],"printer":["M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2","M6 9V3a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v6",["rect",{"x":"6","y":"14","width":"12","height":"8","rx":"1"}]],"printercheck":["M13.5 22H7a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v.5","m16 19 2 2 4-4","M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v2","M6 9V3a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v6"],"projector":["M5 7 3 5","M9 6V3","m13 7 2-2",["circle",{"cx":"9","cy":"13","r":"3"}],"M11.83 12H20a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h2.17","M16 16h2"],"proportions":[["rect",{"width":"20","height":"16","x":"2","y":"4","rx":"2"}],"M12 9v11","M2 9h13a2 2 0 0 1 2 2v9"],"puzzle":["M15.39 4.39a1 1 0 0 0 1.68-.474 2.5 2.5 0 1 1 3.014 3.015 1 1 0 0 0-.474 1.68l1.683 1.682a2.414 2.414 0 0 1 0 3.414L19.61 15.39a1 1 0 0 1-1.68-.474 2.5 2.5 0 1 0-3.014 3.015 1 1 0 0 1 .474 1.68l-1.683 1.682a2.414 2.414 0 0 1-3.414 0L8.61 19.61a1 1 0 0 0-1.68.474 2.5 2.5 0 1 1-3.014-3.015 1 1 0 0 0 .474-1.68l-1.683-1.682a2.414 2.414 0 0 1 0-3.414L4.39 8.61a1 1 0 0 1 1.68.474 2.5 2.5 0 1 0 3.014-3.015 1 1 0 0 1-.474-1.68l1.683-1.682a2.414 2.414 0 0 1 3.414 0z"],"pyramid":["M2.5 16.88a1 1 0 0 1-.32-1.43l9-13.02a1 1 0 0 1 1.64 0l9 13.01a1 1 0 0 1-.32 1.44l-8.51 4.86a2 2 0 0 1-1.98 0Z","M12 2v20"],"qrcode":[["rect",{"width":"5","height":"5","x":"3","y":"3","rx":"1"}],["rect",{"width":"5","height":"5","x":"16","y":"3","rx":"1"}],["rect",{"width":"5","height":"5","x":"3","y":"16","rx":"1"}],"M21 16h-3a2 2 0 0 0-2 2v3","M21 21v.01","M12 7v3a2 2 0 0 1-2 2H7","M3 12h.01","M12 3h.01","M12 16v.01","M16 12h1","M21 12v.01","M12 21v-1"],"quote":["M16 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z","M5 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z"],"rabbit":["M13 16a3 3 0 0 1 2.24 5","M18 12h.01","M18 21h-8a4 4 0 0 1-4-4 7 7 0 0 1 7-7h.2L9.6 6.4a1 1 0 1 1 2.8-2.8L15.8 7h.2c3.3 0 6 2.7 6 6v1a2 2 0 0 1-2 2h-1a3 3 0 0 0-3 3","M20 8.54V4a2 2 0 1 0-4 0v3","M7.612 12.524a3 3 0 1 0-1.6 4.3"],"radar":["M19.07 4.93A10 10 0 0 0 6.99 3.34","M4 6h.01","M2.29 9.62A10 10 0 1 0 21.31 8.35","M16.24 7.76A6 6 0 1 0 8.23 16.67","M12 18h.01","M17.99 11.66A6 6 0 0 1 15.77 16.67",["circle",{"cx":"12","cy":"12","r":"2"}],"m13.41 10.59 5.66-5.66"],"radiation":["M12 12h.01","M7.5 4.2c-.3-.5-.9-.7-1.3-.4C3.9 5.5 2.3 8.1 2 11c-.1.5.4 1 1 1h5c0-1.5.8-2.8 2-3.4-1.1-1.9-2-3.5-2.5-4.4z","M21 12c.6 0 1-.4 1-1-.3-2.9-1.8-5.5-4.1-7.1-.4-.3-1.1-.2-1.3.3-.6.9-1.5 2.5-2.6 4.3 1.2.7 2 2 2 3.5h5z","M7.5 19.8c-.3.5-.1 1.1.4 1.3 2.6 1.2 5.6 1.2 8.2 0 .5-.2.7-.8.4-1.3-.5-.9-1.4-2.5-2.5-4.3-1.2.7-2.8.7-4 0-1.1 1.8-2 3.4-2.5 4.3z"],"radical":["M3 12h3.28a1 1 0 0 1 .948.684l2.298 7.934a.5.5 0 0 0 .96-.044L13.82 4.771A1 1 0 0 1 14.792 4H21"],"radio":["M4.9 19.1C1 15.2 1 8.8 4.9 4.9","M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5",["circle",{"cx":"12","cy":"12","r":"2"}],"M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5","M19.1 4.9C23 8.8 23 15.1 19.1 19"],"radioreceiver":["M5 16v2","M19 16v2",["rect",{"width":"20","height":"8","x":"2","y":"8","rx":"2"}],"M18 12h.01"],"radiotower":["M4.9 16.1C1 12.2 1 5.8 4.9 1.9","M7.8 4.7a6.14 6.14 0 0 0-.8 7.5",["circle",{"cx":"12","cy":"9","r":"2"}],"M16.2 4.8c2 2 2.26 5.11.8 7.47","M19.1 1.9a9.96 9.96 0 0 1 0 14.1","M9.5 18h5","m8 22 4-11 4 11"],"radius":["M20.34 17.52a10 10 0 1 0-2.82 2.82",["circle",{"cx":"19","cy":"19","r":"2"}],"m13.41 13.41 4.18 4.18",["circle",{"cx":"12","cy":"12","r":"2"}]],"railsymbol":["M5 15h14","M5 9h14","m14 20-5-5 6-6-5-5"],"rainbow":["M22 17a10 10 0 0 0-20 0","M6 17a6 6 0 0 1 12 0","M10 17a2 2 0 0 1 4 0"],"rat":["M17 5c0-1.7-1.3-3-3-3s-3 1.3-3 3c0 .8.3 1.5.8 2H11c-3.9 0-7 3.1-7 7c0 2.2 1.8 4 4 4","M16.8 3.9c.3-.3.6-.5 1-.7 1.5-.6 3.3.1 3.9 1.6.6 1.5-.1 3.3-1.6 3.9l1.6 2.8c.2.3.2.7.2 1-.2.8-.9 1.2-1.7 1.1 0 0-1.6-.3-2.7-.6H17c-1.7 0-3 1.3-3 3","M13.2 18a3 3 0 0 0-2.2-5","M13 22H4a2 2 0 0 1 0-4h12","M16 9h.01"],"ratio":[["rect",{"width":"12","height":"20","x":"6","y":"2","rx":"2"}],["rect",{"width":"20","height":"12","x":"2","y":"6","rx":"2"}]],"receipt":["M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1Z","M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8","M12 17.5v-11"],"receiptcent":["M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1Z","M12 6.5v11","M15 9.4a4 4 0 1 0 0 5.2"],"receipteuro":["M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1Z","M8 12h5","M16 9.5a4 4 0 1 0 0 5.2"],"receiptindianrupee":["M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1Z","M8 7h8","M12 17.5 8 15h1a4 4 0 0 0 0-8","M8 11h8"],"receiptjapaneseyen":["M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1Z","m12 10 3-3","m9 7 3 3v7.5","M9 11h6","M9 15h6"],"receiptpoundsterling":["M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1Z","M8 13h5","M10 17V9.5a2.5 2.5 0 0 1 5 0","M8 17h7"],"receiptrussianruble":["M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1Z","M8 15h5","M8 11h5a2 2 0 1 0 0-4h-3v10"],"receiptswissfranc":["M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1Z","M10 17V7h5","M10 11h4","M8 15h5"],"receipttext":["M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1Z","M14 8H8","M16 12H8","M13 16H8"],"rectangleellipsis":[["rect",{"width":"20","height":"12","x":"2","y":"6","rx":"2"}],"M12 12h.01","M17 12h.01","M7 12h.01"],"rectanglehorizontal":[["rect",{"width":"20","height":"12","x":"2","y":"6","rx":"2"}]],"rectanglevertical":[["rect",{"width":"12","height":"20","x":"6","y":"2","rx":"2"}]],"recycle":["M7 19H4.815a1.83 1.83 0 0 1-1.57-.881 1.785 1.785 0 0 1-.004-1.784L7.196 9.5","M11 19h8.203a1.83 1.83 0 0 0 1.556-.89 1.784 1.784 0 0 0 0-1.775l-1.226-2.12","m14 16-3 3 3 3","M8.293 13.596 7.196 9.5 3.1 10.598","m9.344 5.811 1.093-1.892A1.83 1.83 0 0 1 11.985 3a1.784 1.784 0 0 1 1.546.888l3.943 6.843","m13.378 9.633 4.096 1.098 1.097-4.096"],"redo":["M21 7v6h-6","M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3l3 2.7"],"redo2":["m15 14 5-5-5-5","M20 9H9.5A5.5 5.5 0 0 0 4 14.5A5.5 5.5 0 0 0 9.5 20H13"],"redodot":[["circle",{"cx":"12","cy":"17","r":"1"}],"M21 7v6h-6","M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3l3 2.7"],"refreshccw":["M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8","M3 3v5h5","M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16","M16 16h5v5"],"refreshccwdot":["M3 2v6h6","M21 12A9 9 0 0 0 6 5.3L3 8","M21 22v-6h-6","M3 12a9 9 0 0 0 15 6.7l3-2.7",["circle",{"cx":"12","cy":"12","r":"1"}]],"refreshcw":["M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8","M21 3v5h-5","M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16","M8 16H3v5"],"refreshcwoff":["M21 8L18.74 5.74A9.75 9.75 0 0 0 12 3C11 3 10.03 3.16 9.13 3.47","M8 16H3v5","M3 12C3 9.51 4 7.26 5.64 5.64","m3 16 2.26 2.26A9.75 9.75 0 0 0 12 21c2.49 0 4.74-1 6.36-2.64","M21 12c0 1-.16 1.97-.47 2.87","M21 3v5h-5","M22 22 2 2"],"refrigerator":["M5 6a4 4 0 0 1 4-4h6a4 4 0 0 1 4 4v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6Z","M5 10h14","M15 7v6"],"regex":["M17 3v10","m12.67 5.5 8.66 5","m12.67 10.5 8.66-5","M9 17a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v2a2 2 0 0 0 2 2h2a2 2 0 0 0 2-2v-2z"],"removeformatting":["M4 7V4h16v3","M5 20h6","M13 4 8 20","m15 15 5 5","m20 15-5 5"],"repeat":["m17 2 4 4-4 4","M3 11v-1a4 4 0 0 1 4-4h14","m7 22-4-4 4-4","M21 13v1a4 4 0 0 1-4 4H3"],"repeat1":["m17 2 4 4-4 4","M3 11v-1a4 4 0 0 1 4-4h14","m7 22-4-4 4-4","M21 13v1a4 4 0 0 1-4 4H3","M11 10h1v4"],"repeat2":["m2 9 3-3 3 3","M13 18H7a2 2 0 0 1-2-2V6","m22 15-3 3-3-3","M11 6h6a2 2 0 0 1 2 2v10"],"replace":["M14 4a2 2 0 0 1 2-2","M16 10a2 2 0 0 1-2-2","M20 2a2 2 0 0 1 2 2","M22 8a2 2 0 0 1-2 2","m3 7 3 3 3-3","M6 10V5a3 3 0 0 1 3-3h1",["rect",{"x":"2","y":"14","width":"8","height":"8","rx":"2"}]],"replaceall":["M14 14a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2","M14 4a2 2 0 0 1 2-2","M16 10a2 2 0 0 1-2-2","M20 14a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2","M20 2a2 2 0 0 1 2 2","M22 8a2 2 0 0 1-2 2","m3 7 3 3 3-3","M6 10V5a 3 3 0 0 1 3-3h1",["rect",{"x":"2","y":"14","width":"8","height":"8","rx":"2"}]],"reply":[["polyline",{"points":"9 17 4 12 9 7"}],"M20 18v-2a4 4 0 0 0-4-4H4"],"replyall":[["polyline",{"points":"7 17 2 12 7 7"}],["polyline",{"points":"12 17 7 12 12 7"}],"M22 18v-2a4 4 0 0 0-4-4H7"],"rewind":[["polygon",{"points":"11 19 2 12 11 5 11 19"}],["polygon",{"points":"22 19 13 12 22 5 22 19"}]],"ribbon":["M12 11.22C11 9.997 10 9 10 8a2 2 0 0 1 4 0c0 1-.998 2.002-2.01 3.22","m12 18 2.57-3.5","M6.243 9.016a7 7 0 0 1 11.507-.009","M9.35 14.53 12 11.22","M9.35 14.53C7.728 12.246 6 10.221 6 7a6 5 0 0 1 12 0c-.005 3.22-1.778 5.235-3.43 7.5l3.557 4.527a1 1 0 0 1-.203 1.43l-1.894 1.36a1 1 0 0 1-1.384-.215L12 18l-2.679 3.593a1 1 0 0 1-1.39.213l-1.865-1.353a1 1 0 0 1-.203-1.422z"],"rocket":["M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z","m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z","M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0","M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5"],"rockingchair":[["polyline",{"points":"3.5 2 6.5 12.5 18 12.5"}],["line",{"x1":"9.5","x2":"5.5","y1":"12.5","y2":"20"}],["line",{"x1":"15","x2":"18.5","y1":"12.5","y2":"20"}],"M2.75 18a13 13 0 0 0 18.5 0"],"rollercoaster":["M6 19V5","M10 19V6.8","M14 19v-7.8","M18 5v4","M18 19v-6","M22 19V9","M2 19V9a4 4 0 0 1 4-4c2 0 4 1.33 6 4s4 4 6 4a4 4 0 1 0-3-6.65"],"rotate3d":["M16.466 7.5C15.643 4.237 13.952 2 12 2 9.239 2 7 6.477 7 12s2.239 10 5 10c.342 0 .677-.069 1-.2","m15.194 13.707 3.814 1.86-1.86 3.814","M19 15.57c-1.804.885-4.274 1.43-7 1.43-5.523 0-10-2.239-10-5s4.477-5 10-5c4.838 0 8.873 1.718 9.8 4"],"rotateccw":["M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8","M3 3v5h5"],"rotateccwsquare":["M20 9V7a2 2 0 0 0-2-2h-6","m15 2-3 3 3 3","M20 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h2"],"rotatecw":["M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8","M21 3v5h-5"],"rotatecwsquare":["M12 5H6a2 2 0 0 0-2 2v3","m9 8 3-3-3-3","M4 14v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2"],"route":[["circle",{"cx":"6","cy":"19","r":"3"}],"M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15",["circle",{"cx":"18","cy":"5","r":"3"}]],"routeoff":[["circle",{"cx":"6","cy":"19","r":"3"}],"M9 19h8.5c.4 0 .9-.1 1.3-.2","M5.2 5.2A3.5 3.53 0 0 0 6.5 12H12","m2 2 20 20","M21 15.3a3.5 3.5 0 0 0-3.3-3.3","M15 5h-4.3",["circle",{"cx":"18","cy":"5","r":"3"}]],"router":[["rect",{"width":"20","height":"8","x":"2","y":"14","rx":"2"}],"M6.01 18H6","M10.01 18H10","M15 10v4","M17.84 7.17a4 4 0 0 0-5.66 0","M20.66 4.34a8 8 0 0 0-11.31 0"],"rows2":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M3 12h18"],"rows3":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M21 9H3","M21 15H3"],"rows4":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M21 7.5H3","M21 12H3","M21 16.5H3"],"rss":["M4 11a9 9 0 0 1 9 9","M4 4a16 16 0 0 1 16 16",["circle",{"cx":"5","cy":"19","r":"1"}]],"ruler":["M21.3 15.3a2.4 2.4 0 0 1 0 3.4l-2.6 2.6a2.4 2.4 0 0 1-3.4 0L2.7 8.7a2.41 2.41 0 0 1 0-3.4l2.6-2.6a2.41 2.41 0 0 1 3.4 0Z","m14.5 12.5 2-2","m11.5 9.5 2-2","m8.5 6.5 2-2","m17.5 15.5 2-2"],"russianruble":["M6 11h8a4 4 0 0 0 0-8H9v18","M6 15h8"],"sailboat":["M22 18H2a4 4 0 0 0 4 4h12a4 4 0 0 0 4-4Z","M21 14 10 2 3 14h18Z","M10 2v16"],"salad":["M7 21h10","M12 21a9 9 0 0 0 9-9H3a9 9 0 0 0 9 9Z","M11.38 12a2.4 2.4 0 0 1-.4-4.77 2.4 2.4 0 0 1 3.2-2.77 2.4 2.4 0 0 1 3.47-.63 2.4 2.4 0 0 1 3.37 3.37 2.4 2.4 0 0 1-1.1 3.7 2.51 2.51 0 0 1 .03 1.1","m13 12 4-4","M10.9 7.25A3.99 3.99 0 0 0 4 10c0 .73.2 1.41.54 2"],"sandwich":["m2.37 11.223 8.372-6.777a2 2 0 0 1 2.516 0l8.371 6.777","M21 15a1 1 0 0 1 1 1v2a1 1 0 0 1-1 1h-5.25","M3 15a1 1 0 0 0-1 1v2a1 1 0 0 0 1 1h9","m6.67 15 6.13 4.6a2 2 0 0 0 2.8-.4l3.15-4.2",["rect",{"width":"20","height":"4","x":"2","y":"11","rx":"1"}]],"satellite":["M13 7 9 3 5 7l4 4","m17 11 4 4-4 4-4-4","m8 12 4 4 6-6-4-4Z","m16 8 3-3","M9 21a6 6 0 0 0-6-6"],"satellitedish":["M4 10a7.31 7.31 0 0 0 10 10Z","m9 15 3-3","M17 13a6 6 0 0 0-6-6","M21 13A10 10 0 0 0 11 3"],"save":["M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z","M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7","M7 3v4a1 1 0 0 0 1 1h7"],"saveall":["M10 2v3a1 1 0 0 0 1 1h5","M18 18v-6a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6","M18 22H4a2 2 0 0 1-2-2V6","M8 18a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9.172a2 2 0 0 1 1.414.586l2.828 2.828A2 2 0 0 1 22 6.828V16a2 2 0 0 1-2.01 2z"],"saveoff":["M13 13H8a1 1 0 0 0-1 1v7","M14 8h1","M17 21v-4","m2 2 20 20","M20.41 20.41A2 2 0 0 1 19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 .59-1.41","M29.5 11.5s5 5 4 5","M9 3h6.2a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V15"],"scale":["m16 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z","m2 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z","M7 21h10","M12 3v18","M3 7h2c2 0 5-1 7-2 2 1 5 2 7 2h2"],"scale3d":["M5 7v11a1 1 0 0 0 1 1h11","M5.293 18.707 11 13",["circle",{"cx":"19","cy":"19","r":"2"}],["circle",{"cx":"5","cy":"5","r":"2"}]],"scaling":["M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7","M14 15H9v-5","M16 3h5v5","M21 3 9 15"],"scan":["M3 7V5a2 2 0 0 1 2-2h2","M17 3h2a2 2 0 0 1 2 2v2","M21 17v2a2 2 0 0 1-2 2h-2","M7 21H5a2 2 0 0 1-2-2v-2"],"scanbarcode":["M3 7V5a2 2 0 0 1 2-2h2","M17 3h2a2 2 0 0 1 2 2v2","M21 17v2a2 2 0 0 1-2 2h-2","M7 21H5a2 2 0 0 1-2-2v-2","M8 7v10","M12 7v10","M17 7v10"],"scaneye":["M3 7V5a2 2 0 0 1 2-2h2","M17 3h2a2 2 0 0 1 2 2v2","M21 17v2a2 2 0 0 1-2 2h-2","M7 21H5a2 2 0 0 1-2-2v-2",["circle",{"cx":"12","cy":"12","r":"1"}],"M18.944 12.33a1 1 0 0 0 0-.66 7.5 7.5 0 0 0-13.888 0 1 1 0 0 0 0 .66 7.5 7.5 0 0 0 13.888 0"],"scanface":["M3 7V5a2 2 0 0 1 2-2h2","M17 3h2a2 2 0 0 1 2 2v2","M21 17v2a2 2 0 0 1-2 2h-2","M7 21H5a2 2 0 0 1-2-2v-2","M8 14s1.5 2 4 2 4-2 4-2","M9 9h.01","M15 9h.01"],"scanheart":["M11.246 16.657a1 1 0 0 0 1.508 0l3.57-4.101A2.75 2.75 0 1 0 12 9.168a2.75 2.75 0 1 0-4.324 3.388z","M17 3h2a2 2 0 0 1 2 2v2","M21 17v2a2 2 0 0 1-2 2h-2","M3 7V5a2 2 0 0 1 2-2h2","M7 21H5a2 2 0 0 1-2-2v-2"],"scanline":["M3 7V5a2 2 0 0 1 2-2h2","M17 3h2a2 2 0 0 1 2 2v2","M21 17v2a2 2 0 0 1-2 2h-2","M7 21H5a2 2 0 0 1-2-2v-2","M7 12h10"],"scanqrcode":["M17 12v4a1 1 0 0 1-1 1h-4","M17 3h2a2 2 0 0 1 2 2v2","M17 8V7","M21 17v2a2 2 0 0 1-2 2h-2","M3 7V5a2 2 0 0 1 2-2h2","M7 17h.01","M7 21H5a2 2 0 0 1-2-2v-2",["rect",{"x":"7","y":"7","width":"5","height":"5","rx":"1"}]],"scansearch":["M3 7V5a2 2 0 0 1 2-2h2","M17 3h2a2 2 0 0 1 2 2v2","M21 17v2a2 2 0 0 1-2 2h-2","M7 21H5a2 2 0 0 1-2-2v-2",["circle",{"cx":"12","cy":"12","r":"3"}],"m16 16-1.9-1.9"],"scantext":["M3 7V5a2 2 0 0 1 2-2h2","M17 3h2a2 2 0 0 1 2 2v2","M21 17v2a2 2 0 0 1-2 2h-2","M7 21H5a2 2 0 0 1-2-2v-2","M7 8h8","M7 12h10","M7 16h6"],"school":["M14 22v-4a2 2 0 1 0-4 0v4","m18 10 3.447 1.724a1 1 0 0 1 .553.894V20a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-7.382a1 1 0 0 1 .553-.894L6 10","M18 5v17","m4 6 7.106-3.553a2 2 0 0 1 1.788 0L20 6","M6 5v17",["circle",{"cx":"12","cy":"9","r":"2"}]],"scissors":[["circle",{"cx":"6","cy":"6","r":"3"}],"M8.12 8.12 12 12","M20 4 8.12 15.88",["circle",{"cx":"6","cy":"18","r":"3"}],"M14.8 14.8 20 20"],"scissorslinedashed":["M5.42 9.42 8 12",["circle",{"cx":"4","cy":"8","r":"2"}],"m14 6-8.58 8.58",["circle",{"cx":"4","cy":"16","r":"2"}],"M10.8 14.8 14 18","M16 12h-2","M22 12h-2"],"screenshare":["M13 3H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-3","M8 21h8","M12 17v4","m17 8 5-5","M17 3h5v5"],"screenshareoff":["M13 3H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-3","M8 21h8","M12 17v4","m22 3-5 5","m17 3 5 5"],"scroll":["M19 17V5a2 2 0 0 0-2-2H4","M8 21h12a2 2 0 0 0 2-2v-1a1 1 0 0 0-1-1H11a1 1 0 0 0-1 1v1a2 2 0 1 1-4 0V5a2 2 0 1 0-4 0v2a1 1 0 0 0 1 1h3"],"scrolltext":["M15 12h-5","M15 8h-5","M19 17V5a2 2 0 0 0-2-2H4","M8 21h12a2 2 0 0 0 2-2v-1a1 1 0 0 0-1-1H11a1 1 0 0 0-1 1v1a2 2 0 1 1-4 0V5a2 2 0 1 0-4 0v2a1 1 0 0 0 1 1h3"],"search":[["circle",{"cx":"11","cy":"11","r":"8"}],"m21 21-4.3-4.3"],"searchcheck":["m8 11 2 2 4-4",["circle",{"cx":"11","cy":"11","r":"8"}],"m21 21-4.3-4.3"],"searchcode":["m13 13.5 2-2.5-2-2.5","m21 21-4.3-4.3","M9 8.5 7 11l2 2.5",["circle",{"cx":"11","cy":"11","r":"8"}]],"searchslash":["m13.5 8.5-5 5",["circle",{"cx":"11","cy":"11","r":"8"}],"m21 21-4.3-4.3"],"searchx":["m13.5 8.5-5 5","m8.5 8.5 5 5",["circle",{"cx":"11","cy":"11","r":"8"}],"m21 21-4.3-4.3"],"section":["M16 5a4 3 0 0 0-8 0c0 4 8 3 8 7a4 3 0 0 1-8 0","M8 19a4 3 0 0 0 8 0c0-4-8-3-8-7a4 3 0 0 1 8 0"],"send":["M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z","m21.854 2.147-10.94 10.939"],"sendhorizontal":["M3.714 3.048a.498.498 0 0 0-.683.627l2.843 7.627a2 2 0 0 1 0 1.396l-2.842 7.627a.498.498 0 0 0 .682.627l18-8.5a.5.5 0 0 0 0-.904z","M6 12h16"],"sendtoback":[["rect",{"x":"14","y":"14","width":"8","height":"8","rx":"2"}],["rect",{"x":"2","y":"2","width":"8","height":"8","rx":"2"}],"M7 14v1a2 2 0 0 0 2 2h1","M14 7h1a2 2 0 0 1 2 2v1"],"separatorhorizontal":[["line",{"x1":"3","x2":"21","y1":"12","y2":"12"}],["polyline",{"points":"8 8 12 4 16 8"}],["polyline",{"points":"16 16 12 20 8 16"}]],"separatorvertical":[["line",{"x1":"12","x2":"12","y1":"3","y2":"21"}],["polyline",{"points":"8 8 4 12 8 16"}],["polyline",{"points":"16 16 20 12 16 8"}]],"server":[["rect",{"width":"20","height":"8","x":"2","y":"2","rx":"2","ry":"2"}],["rect",{"width":"20","height":"8","x":"2","y":"14","rx":"2","ry":"2"}],["line",{"x1":"6","x2":"6.01","y1":"6","y2":"6"}],["line",{"x1":"6","x2":"6.01","y1":"18","y2":"18"}]],"servercog":[["circle",{"cx":"12","cy":"12","r":"3"}],"M4.5 10H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-.5","M4.5 14H4a2 2 0 0 0-2 2v4a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-4a2 2 0 0 0-2-2h-.5","M6 6h.01","M6 18h.01","m15.7 13.4-.9-.3","m9.2 10.9-.9-.3","m10.6 15.7.3-.9","m13.6 15.7-.4-1","m10.8 9.3-.4-1","m8.3 13.6 1-.4","m14.7 10.8 1-.4","m13.4 8.3-.3.9"],"servercrash":["M6 10H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-2","M6 14H4a2 2 0 0 0-2 2v4a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-4a2 2 0 0 0-2-2h-2","M6 6h.01","M6 18h.01","m13 6-4 6h6l-4 6"],"serveroff":["M7 2h13a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-5","M10 10 2.5 2.5C2 2 2 2.5 2 5v3a2 2 0 0 0 2 2h6z","M22 17v-1a2 2 0 0 0-2-2h-1","M4 14a2 2 0 0 0-2 2v4a2 2 0 0 0 2 2h16.5l1-.5.5.5-8-8H4z","M6 18h.01","m2 2 20 20"],"settings":["M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z",["circle",{"cx":"12","cy":"12","r":"3"}]],"settings2":["M20 7h-9","M14 17H5",["circle",{"cx":"17","cy":"17","r":"3"}],["circle",{"cx":"7","cy":"7","r":"3"}]],"shapes":["M8.3 10a.7.7 0 0 1-.626-1.079L11.4 3a.7.7 0 0 1 1.198-.043L16.3 8.9a.7.7 0 0 1-.572 1.1Z",["rect",{"x":"3","y":"14","width":"7","height":"7","rx":"1"}],["circle",{"cx":"17.5","cy":"17.5","r":"3.5"}]],"share":["M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8",["polyline",{"points":"16 6 12 2 8 6"}],["line",{"x1":"12","x2":"12","y1":"2","y2":"15"}]],"share2":[["circle",{"cx":"18","cy":"5","r":"3"}],["circle",{"cx":"6","cy":"12","r":"3"}],["circle",{"cx":"18","cy":"19","r":"3"}],["line",{"x1":"8.59","x2":"15.42","y1":"13.51","y2":"17.49"}],["line",{"x1":"15.41","x2":"8.59","y1":"6.51","y2":"10.49"}]],"sheet":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2","ry":"2"}],["line",{"x1":"3","x2":"21","y1":"9","y2":"9"}],["line",{"x1":"3","x2":"21","y1":"15","y2":"15"}],["line",{"x1":"9","x2":"9","y1":"9","y2":"21"}],["line",{"x1":"15","x2":"15","y1":"9","y2":"21"}]],"shell":["M14 11a2 2 0 1 1-4 0 4 4 0 0 1 8 0 6 6 0 0 1-12 0 8 8 0 0 1 16 0 10 10 0 1 1-20 0 11.93 11.93 0 0 1 2.42-7.22 2 2 0 1 1 3.16 2.44"],"shield":["M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"],"shieldalert":["M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z","M12 8v4","M12 16h.01"],"shieldban":["M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z","m4.243 5.21 14.39 12.472"],"shieldcheck":["M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z","m9 12 2 2 4-4"],"shieldellipsis":["M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z","M8 12h.01","M12 12h.01","M16 12h.01"],"shieldhalf":["M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z","M12 22V2"],"shieldminus":["M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z","M9 12h6"],"shieldoff":["m2 2 20 20","M5 5a1 1 0 0 0-1 1v7c0 5 3.5 7.5 7.67 8.94a1 1 0 0 0 .67.01c2.35-.82 4.48-1.97 5.9-3.71","M9.309 3.652A12.252 12.252 0 0 0 11.24 2.28a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1v7a9.784 9.784 0 0 1-.08 1.264"],"shieldplus":["M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z","M9 12h6","M12 9v6"],"shieldquestion":["M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z","M9.1 9a3 3 0 0 1 5.82 1c0 2-3 3-3 3","M12 17h.01"],"shieldx":["M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z","m14.5 9.5-5 5","m9.5 9.5 5 5"],"ship":["M12 10.189V14","M12 2v3","M19 13V7a2 2 0 0 0-2-2H7a2 2 0 0 0-2 2v6","M19.38 20A11.6 11.6 0 0 0 21 14l-8.188-3.639a2 2 0 0 0-1.624 0L3 14a11.6 11.6 0 0 0 2.81 7.76","M2 21c.6.5 1.2 1 2.5 1 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1s1.2 1 2.5 1c2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1"],"shipwheel":[["circle",{"cx":"12","cy":"12","r":"8"}],"M12 2v7.5","m19 5-5.23 5.23","M22 12h-7.5","m19 19-5.23-5.23","M12 14.5V22","M10.23 13.77 5 19","M9.5 12H2","M10.23 10.23 5 5",["circle",{"cx":"12","cy":"12","r":"2.5"}]],"shirt":["M20.38 3.46 16 2a4 4 0 0 1-8 0L3.62 3.46a2 2 0 0 0-1.34 2.23l.58 3.47a1 1 0 0 0 .99.84H6v10c0 1.1.9 2 2 2h8a2 2 0 0 0 2-2V10h2.15a1 1 0 0 0 .99-.84l.58-3.47a2 2 0 0 0-1.34-2.23z"],"shoppingbag":["M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z","M3 6h18","M16 10a4 4 0 0 1-8 0"],"shoppingbasket":["m15 11-1 9","m19 11-4-7","M2 11h20","m3.5 11 1.6 7.4a2 2 0 0 0 2 1.6h9.8a2 2 0 0 0 2-1.6l1.7-7.4","M4.5 15.5h15","m5 11 4-7","m9 11 1 9"],"shoppingcart":[["circle",{"cx":"8","cy":"21","r":"1"}],["circle",{"cx":"19","cy":"21","r":"1"}],"M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12"],"shovel":["M2 22v-5l5-5 5 5-5 5z","M9.5 14.5 16 8","m17 2 5 5-.5.5a3.53 3.53 0 0 1-5 0s0 0 0 0a3.53 3.53 0 0 1 0-5L17 2"],"showerhead":["m4 4 2.5 2.5","M13.5 6.5a4.95 4.95 0 0 0-7 7","M15 5 5 15","M14 17v.01","M10 16v.01","M13 13v.01","M16 10v.01","M11 20v.01","M17 14v.01","M20 11v.01"],"shrink":["m15 15 6 6m-6-6v4.8m0-4.8h4.8","M9 19.8V15m0 0H4.2M9 15l-6 6","M15 4.2V9m0 0h4.8M15 9l6-6","M9 4.2V9m0 0H4.2M9 9 3 3"],"shrub":["M12 22v-7l-2-2","M17 8v.8A6 6 0 0 1 13.8 20H10A6.5 6.5 0 0 1 7 8a5 5 0 0 1 10 0Z","m14 14-2 2"],"shuffle":["m18 14 4 4-4 4","m18 2 4 4-4 4","M2 18h1.973a4 4 0 0 0 3.3-1.7l5.454-8.6a4 4 0 0 1 3.3-1.7H22","M2 6h1.972a4 4 0 0 1 3.6 2.2","M22 18h-6.041a4 4 0 0 1-3.3-1.8l-.359-.45"],"sigma":["M18 7V5a1 1 0 0 0-1-1H6.5a.5.5 0 0 0-.4.8l4.5 6a2 2 0 0 1 0 2.4l-4.5 6a.5.5 0 0 0 .4.8H17a1 1 0 0 0 1-1v-2"],"signal":["M2 20h.01","M7 20v-4","M12 20v-8","M17 20V8","M22 4v16"],"signalhigh":["M2 20h.01","M7 20v-4","M12 20v-8","M17 20V8"],"signallow":["M2 20h.01","M7 20v-4"],"signalmedium":["M2 20h.01","M7 20v-4","M12 20v-8"],"signalzero":["M2 20h.01"],"signature":["m21 17-2.156-1.868A.5.5 0 0 0 18 15.5v.5a1 1 0 0 1-1 1h-2a1 1 0 0 1-1-1c0-2.545-3.991-3.97-8.5-4a1 1 0 0 0 0 5c4.153 0 4.745-11.295 5.708-13.5a2.5 2.5 0 1 1 3.31 3.284","M3 21h18"],"signpost":["M12 13v8","M12 3v3","M18 6a2 2 0 0 1 1.387.56l2.307 2.22a1 1 0 0 1 0 1.44l-2.307 2.22A2 2 0 0 1 18 13H6a2 2 0 0 1-1.387-.56l-2.306-2.22a1 1 0 0 1 0-1.44l2.306-2.22A2 2 0 0 1 6 6z"],"signpostbig":["M10 9H4L2 7l2-2h6","M14 5h6l2 2-2 2h-6","M10 22V4a2 2 0 1 1 4 0v18","M8 22h8"],"siren":["M7 18v-6a5 5 0 1 1 10 0v6","M5 21a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-1a2 2 0 0 0-2-2H7a2 2 0 0 0-2 2z","M21 12h1","M18.5 4.5 18 5","M2 12h1","M12 2v1","m4.929 4.929.707.707","M12 12v6"],"skipback":[["polygon",{"points":"19 20 9 12 19 4 19 20"}],["line",{"x1":"5","x2":"5","y1":"19","y2":"5"}]],"skipforward":[["polygon",{"points":"5 4 15 12 5 20 5 4"}],["line",{"x1":"19","x2":"19","y1":"5","y2":"19"}]],"skull":["m12.5 17-.5-1-.5 1h1z","M15 22a1 1 0 0 0 1-1v-1a2 2 0 0 0 1.56-3.25 8 8 0 1 0-11.12 0A2 2 0 0 0 8 20v1a1 1 0 0 0 1 1z",["circle",{"cx":"15","cy":"12","r":"1"}],["circle",{"cx":"9","cy":"12","r":"1"}]],"slack":[["rect",{"width":"3","height":"8","x":"13","y":"2","rx":"1.5"}],"M19 8.5V10h1.5A1.5 1.5 0 1 0 19 8.5",["rect",{"width":"3","height":"8","x":"8","y":"14","rx":"1.5"}],"M5 15.5V14H3.5A1.5 1.5 0 1 0 5 15.5",["rect",{"width":"8","height":"3","x":"14","y":"13","rx":"1.5"}],"M15.5 19H14v1.5a1.5 1.5 0 1 0 1.5-1.5",["rect",{"width":"8","height":"3","x":"2","y":"8","rx":"1.5"}],"M8.5 5H10V3.5A1.5 1.5 0 1 0 8.5 5"],"slash":["M22 2 2 22"],"slice":["M11 16.586V19a1 1 0 0 1-1 1H2L18.37 3.63a1 1 0 1 1 3 3l-9.663 9.663a1 1 0 0 1-1.414 0L8 14"],"slidershorizontal":[["line",{"x1":"21","x2":"14","y1":"4","y2":"4"}],["line",{"x1":"10","x2":"3","y1":"4","y2":"4"}],["line",{"x1":"21","x2":"12","y1":"12","y2":"12"}],["line",{"x1":"8","x2":"3","y1":"12","y2":"12"}],["line",{"x1":"21","x2":"16","y1":"20","y2":"20"}],["line",{"x1":"12","x2":"3","y1":"20","y2":"20"}],["line",{"x1":"14","x2":"14","y1":"2","y2":"6"}],["line",{"x1":"8","x2":"8","y1":"10","y2":"14"}],["line",{"x1":"16","x2":"16","y1":"18","y2":"22"}]],"slidersvertical":[["line",{"x1":"4","x2":"4","y1":"21","y2":"14"}],["line",{"x1":"4","x2":"4","y1":"10","y2":"3"}],["line",{"x1":"12","x2":"12","y1":"21","y2":"12"}],["line",{"x1":"12","x2":"12","y1":"8","y2":"3"}],["line",{"x1":"20","x2":"20","y1":"21","y2":"16"}],["line",{"x1":"20","x2":"20","y1":"12","y2":"3"}],["line",{"x1":"2","x2":"6","y1":"14","y2":"14"}],["line",{"x1":"10","x2":"14","y1":"8","y2":"8"}],["line",{"x1":"18","x2":"22","y1":"16","y2":"16"}]],"smartphone":[["rect",{"width":"14","height":"20","x":"5","y":"2","rx":"2","ry":"2"}],"M12 18h.01"],"smartphonecharging":[["rect",{"width":"14","height":"20","x":"5","y":"2","rx":"2","ry":"2"}],"M12.667 8 10 12h4l-2.667 4"],"smartphonenfc":[["rect",{"width":"7","height":"12","x":"2","y":"6","rx":"1"}],"M13 8.32a7.43 7.43 0 0 1 0 7.36","M16.46 6.21a11.76 11.76 0 0 1 0 11.58","M19.91 4.1a15.91 15.91 0 0 1 .01 15.8"],"smile":[["circle",{"cx":"12","cy":"12","r":"10"}],"M8 14s1.5 2 4 2 4-2 4-2",["line",{"x1":"9","x2":"9.01","y1":"9","y2":"9"}],["line",{"x1":"15","x2":"15.01","y1":"9","y2":"9"}]],"smileplus":["M22 11v1a10 10 0 1 1-9-10","M8 14s1.5 2 4 2 4-2 4-2",["line",{"x1":"9","x2":"9.01","y1":"9","y2":"9"}],["line",{"x1":"15","x2":"15.01","y1":"9","y2":"9"}],"M16 5h6","M19 2v6"],"snail":["M2 13a6 6 0 1 0 12 0 4 4 0 1 0-8 0 2 2 0 0 0 4 0",["circle",{"cx":"10","cy":"13","r":"8"}],"M2 21h12c4.4 0 8-3.6 8-8V7a2 2 0 1 0-4 0v6","M18 3 19.1 5.2","M22 3 20.9 5.2"],"snowflake":[["line",{"x1":"2","x2":"22","y1":"12","y2":"12"}],["line",{"x1":"12","x2":"12","y1":"2","y2":"22"}],"m20 16-4-4 4-4","m4 8 4 4-4 4","m16 4-4 4-4-4","m8 20 4-4 4 4"],"sofa":["M20 9V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v3","M2 16a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-5a2 2 0 0 0-4 0v1.5a.5.5 0 0 1-.5.5h-11a.5.5 0 0 1-.5-.5V11a2 2 0 0 0-4 0z","M4 18v2","M20 18v2","M12 4v9"],"soup":["M12 21a9 9 0 0 0 9-9H3a9 9 0 0 0 9 9Z","M7 21h10","M19.5 12 22 6","M16.25 3c.27.1.8.53.75 1.36-.06.83-.93 1.2-1 2.02-.05.78.34 1.24.73 1.62","M11.25 3c.27.1.8.53.74 1.36-.05.83-.93 1.2-.98 2.02-.06.78.33 1.24.72 1.62","M6.25 3c.27.1.8.53.75 1.36-.06.83-.93 1.2-1 2.02-.05.78.34 1.24.74 1.62"],"space":["M22 17v1c0 .5-.5 1-1 1H3c-.5 0-1-.5-1-1v-1"],"spade":["M5 9c-1.5 1.5-3 3.2-3 5.5A5.5 5.5 0 0 0 7.5 20c1.8 0 3-.5 4.5-2 1.5 1.5 2.7 2 4.5 2a5.5 5.5 0 0 0 5.5-5.5c0-2.3-1.5-4-3-5.5l-7-7-7 7Z","M12 18v4"],"sparkle":["M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"],"sparkles":["M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z","M20 3v4","M22 5h-4","M4 17v2","M5 18H3"],"speaker":[["rect",{"width":"16","height":"20","x":"4","y":"2","rx":"2"}],"M12 6h.01",["circle",{"cx":"12","cy":"14","r":"4"}],"M12 14h.01"],"speech":["M8.8 20v-4.1l1.9.2a2.3 2.3 0 0 0 2.164-2.1V8.3A5.37 5.37 0 0 0 2 8.25c0 2.8.656 3.054 1 4.55a5.77 5.77 0 0 1 .029 2.758L2 20","M19.8 17.8a7.5 7.5 0 0 0 .003-10.603","M17 15a3.5 3.5 0 0 0-.025-4.975"],"spellcheck":["m6 16 6-12 6 12","M8 12h8","m16 20 2 2 4-4"],"spellcheck2":["m6 16 6-12 6 12","M8 12h8","M4 21c1.1 0 1.1-1 2.3-1s1.1 1 2.3 1c1.1 0 1.1-1 2.3-1 1.1 0 1.1 1 2.3 1 1.1 0 1.1-1 2.3-1 1.1 0 1.1 1 2.3 1 1.1 0 1.1-1 2.3-1"],"spline":[["circle",{"cx":"19","cy":"5","r":"2"}],["circle",{"cx":"5","cy":"19","r":"2"}],"M5 17A12 12 0 0 1 17 5"],"split":["M16 3h5v5","M8 3H3v5","M12 22v-8.3a4 4 0 0 0-1.172-2.872L3 3","m15 9 6-6"],"spraycan":["M3 3h.01","M7 5h.01","M11 7h.01","M3 7h.01","M7 9h.01","M3 11h.01",["rect",{"width":"4","height":"4","x":"15","y":"5"}],"m19 9 2 2v10c0 .6-.4 1-1 1h-6c-.6 0-1-.4-1-1V11l2-2","m13 14 8-2","m13 19 8-2"],"sprout":["M7 20h10","M10 20c5.5-2.5.8-6.4 3-10","M9.5 9.4c1.1.8 1.8 2.2 2.3 3.7-2 .4-3.5.4-4.8-.3-1.2-.6-2.3-1.9-3-4.2 2.8-.5 4.4 0 5.5.8z","M14.1 6a7 7 0 0 0-1.1 4c1.9-.1 3.3-.6 4.3-1.4 1-1 1.6-2.3 1.7-4.6-2.7.1-4 1-4.9 2z"],"square":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}]],"squareactivity":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M17 12h-2l-2 5-2-10-2 5H7"],"squarearrowdown":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M12 8v8","m8 12 4 4 4-4"],"squarearrowdownleft":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"m16 8-8 8","M16 16H8V8"],"squarearrowdownright":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"m8 8 8 8","M16 8v8H8"],"squarearrowleft":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"m12 8-4 4 4 4","M16 12H8"],"squarearrowoutdownleft":["M13 21h6a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v6","m3 21 9-9","M9 21H3v-6"],"squarearrowoutdownright":["M21 11V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h6","m21 21-9-9","M21 15v6h-6"],"squarearrowoutupleft":["M13 3h6a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-6","m3 3 9 9","M3 9V3h6"],"squarearrowoutupright":["M21 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h6","m21 3-9 9","M15 3h6v6"],"squarearrowright":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M8 12h8","m12 16 4-4-4-4"],"squarearrowup":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"m16 12-4-4-4 4","M12 16V8"],"squarearrowupleft":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M8 16V8h8","M16 16 8 8"],"squarearrowupright":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M8 8h8v8","m8 16 8-8"],"squareasterisk":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M12 8v8","m8.5 14 7-4","m8.5 10 7 4"],"squarebottomdashedscissors":["M4 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2","M10 22H8","M16 22h-2",["circle",{"cx":"8","cy":"8","r":"2"}],"M9.414 9.414 12 12","M14.8 14.8 18 18",["circle",{"cx":"8","cy":"16","r":"2"}],"m18 6-8.586 8.586"],"squarechartgantt":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M9 8h7","M8 12h6","M11 16h5"],"squarecheck":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"m9 12 2 2 4-4"],"squarecheckbig":["M21 10.5V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h12.5","m9 11 3 3L22 4"],"squarechevrondown":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"m16 10-4 4-4-4"],"squarechevronleft":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"m14 16-4-4 4-4"],"squarechevronright":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"m10 8 4 4-4 4"],"squarechevronup":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"m8 14 4-4 4 4"],"squarecode":["M10 9.5 8 12l2 2.5","m14 9.5 2 2.5-2 2.5",["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}]],"squaredashed":["M5 3a2 2 0 0 0-2 2","M19 3a2 2 0 0 1 2 2","M21 19a2 2 0 0 1-2 2","M5 21a2 2 0 0 1-2-2","M9 3h1","M9 21h1","M14 3h1","M14 21h1","M3 9v1","M21 9v1","M3 14v1","M21 14v1"],"squaredashedbottom":["M5 21a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2","M9 21h1","M14 21h1"],"squaredashedbottomcode":["M10 9.5 8 12l2 2.5","M14 21h1","m14 9.5 2 2.5-2 2.5","M5 21a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2","M9 21h1"],"squaredashedkanban":["M8 7v7","M12 7v4","M16 7v9","M5 3a2 2 0 0 0-2 2","M9 3h1","M14 3h1","M19 3a2 2 0 0 1 2 2","M21 9v1","M21 14v1","M21 19a2 2 0 0 1-2 2","M14 21h1","M9 21h1","M5 21a2 2 0 0 1-2-2","M3 14v1","M3 9v1"],"squaredashedmousepointer":["M12.034 12.681a.498.498 0 0 1 .647-.647l9 3.5a.5.5 0 0 1-.033.943l-3.444 1.068a1 1 0 0 0-.66.66l-1.067 3.443a.5.5 0 0 1-.943.033z","M5 3a2 2 0 0 0-2 2","M19 3a2 2 0 0 1 2 2","M5 21a2 2 0 0 1-2-2","M9 3h1","M9 21h2","M14 3h1","M3 9v1","M21 9v2","M3 14v1"],"squaredivide":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2","ry":"2"}],["line",{"x1":"8","x2":"16","y1":"12","y2":"12"}],["line",{"x1":"12","x2":"12","y1":"16","y2":"16"}],["line",{"x1":"12","x2":"12","y1":"8","y2":"8"}]],"squaredot":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],["circle",{"cx":"12","cy":"12","r":"1"}]],"squareequal":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M7 10h10","M7 14h10"],"squarefunction":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2","ry":"2"}],"M9 17c2 0 2.8-1 2.8-2.8V10c0-2 1-3.3 3.2-3","M9 11.2h5.7"],"squarekanban":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M8 7v7","M12 7v4","M16 7v9"],"squarelibrary":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M7 7v10","M11 7v10","m15 7 2 10"],"squarem":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M8 16V8l4 4 4-4v8"],"squaremenu":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M7 8h10","M7 12h10","M7 16h10"],"squareminus":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M8 12h8"],"squaremousepointer":["M12.034 12.681a.498.498 0 0 1 .647-.647l9 3.5a.5.5 0 0 1-.033.943l-3.444 1.068a1 1 0 0 0-.66.66l-1.067 3.443a.5.5 0 0 1-.943.033z","M21 11V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h6"],"squareparking":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M9 17V7h4a3 3 0 0 1 0 6H9"],"squareparkingoff":["M3.6 3.6A2 2 0 0 1 5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-.59 1.41","M3 8.7V19a2 2 0 0 0 2 2h10.3","m2 2 20 20","M13 13a3 3 0 1 0 0-6H9v2","M9 17v-2.3"],"squarepen":["M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7","M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z"],"squarepercent":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"m15 9-6 6","M9 9h.01","M15 15h.01"],"squarepi":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M7 7h10","M10 7v10","M16 17a2 2 0 0 1-2-2V7"],"squarepilcrow":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M12 12H9.5a2.5 2.5 0 0 1 0-5H17","M12 7v10","M16 7v10"],"squareplay":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"m9 8 6 4-6 4Z"],"squareplus":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M8 12h8","M12 8v8"],"squarepower":["M12 7v4","M7.998 9.003a5 5 0 1 0 8-.005",["rect",{"x":"3","y":"3","width":"18","height":"18","rx":"2"}]],"squareradical":["M7 12h2l2 5 2-10h4",["rect",{"x":"3","y":"3","width":"18","height":"18","rx":"2"}]],"squarescissors":[["rect",{"width":"20","height":"20","x":"2","y":"2","rx":"2"}],["circle",{"cx":"8","cy":"8","r":"2"}],"M9.414 9.414 12 12","M14.8 14.8 18 18",["circle",{"cx":"8","cy":"16","r":"2"}],"m18 6-8.586 8.586"],"squaresigma":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M16 8.9V7H8l4 5-4 5h8v-1.9"],"squareslash":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],["line",{"x1":"9","x2":"15","y1":"15","y2":"9"}]],"squaresplithorizontal":["M8 19H5c-1 0-2-1-2-2V7c0-1 1-2 2-2h3","M16 5h3c1 0 2 1 2 2v10c0 1-1 2-2 2h-3",["line",{"x1":"12","x2":"12","y1":"4","y2":"20"}]],"squaresplitvertical":["M5 8V5c0-1 1-2 2-2h10c1 0 2 1 2 2v3","M19 16v3c0 1-1 2-2 2H7c-1 0-2-1-2-2v-3",["line",{"x1":"4","x2":"20","y1":"12","y2":"12"}]],"squaresquare":[["rect",{"x":"3","y":"3","width":"18","height":"18","rx":"2"}],["rect",{"x":"8","y":"8","width":"8","height":"8","rx":"1"}]],"squarestack":["M4 10c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h4c1.1 0 2 .9 2 2","M10 16c-1.1 0-2-.9-2-2v-4c0-1.1.9-2 2-2h4c1.1 0 2 .9 2 2",["rect",{"width":"8","height":"8","x":"14","y":"14","rx":"2"}]],"squareterminal":["m7 11 2-2-2-2","M11 13h4",["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2","ry":"2"}]],"squareuser":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],["circle",{"cx":"12","cy":"10","r":"3"}],"M7 21v-2a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v2"],"squareuserround":["M18 21a6 6 0 0 0-12 0",["circle",{"cx":"12","cy":"11","r":"4"}],["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}]],"squarex":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2","ry":"2"}],"m15 9-6 6","m9 9 6 6"],"squircle":["M12 3c7.2 0 9 1.8 9 9s-1.8 9-9 9-9-1.8-9-9 1.8-9 9-9"],"squirrel":["M15.236 22a3 3 0 0 0-2.2-5","M16 20a3 3 0 0 1 3-3h1a2 2 0 0 0 2-2v-2a4 4 0 0 0-4-4V4","M18 13h.01","M18 6a4 4 0 0 0-4 4 7 7 0 0 0-7 7c0-5 4-5 4-10.5a4.5 4.5 0 1 0-9 0 2.5 2.5 0 0 0 5 0C7 10 3 11 3 17c0 2.8 2.2 5 5 5h10"],"stamp":["M5 22h14","M19.27 13.73A2.5 2.5 0 0 0 17.5 13h-11A2.5 2.5 0 0 0 4 15.5V17a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-1.5c0-.66-.26-1.3-.73-1.77Z","M14 13V8.5C14 7 15 7 15 5a3 3 0 0 0-3-3c-1.66 0-3 1-3 3s1 2 1 3.5V13"],"star":["M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z"],"starhalf":["M12 18.338a2.1 2.1 0 0 0-.987.244L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.12 2.12 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.12 2.12 0 0 0 1.597-1.16l2.309-4.679A.53.53 0 0 1 12 2"],"staroff":["M8.34 8.34 2 9.27l5 4.87L5.82 21 12 17.77 18.18 21l-.59-3.43","M18.42 12.76 22 9.27l-6.91-1L12 2l-1.44 2.91",["line",{"x1":"2","x2":"22","y1":"2","y2":"22"}]],"stepback":[["line",{"x1":"18","x2":"18","y1":"20","y2":"4"}],["polygon",{"points":"14,20 4,12 14,4"}]],"stepforward":[["line",{"x1":"6","x2":"6","y1":"4","y2":"20"}],["polygon",{"points":"10,4 20,12 10,20"}]],"stethoscope":["M11 2v2","M5 2v2","M5 3H4a2 2 0 0 0-2 2v4a6 6 0 0 0 12 0V5a2 2 0 0 0-2-2h-1","M8 15a6 6 0 0 0 12 0v-3",["circle",{"cx":"20","cy":"10","r":"2"}]],"sticker":["M15.5 3H5a2 2 0 0 0-2 2v14c0 1.1.9 2 2 2h14a2 2 0 0 0 2-2V8.5L15.5 3Z","M14 3v4a2 2 0 0 0 2 2h4","M8 13h.01","M16 13h.01","M10 16s.8 1 2 1c1.3 0 2-1 2-1"],"stickynote":["M16 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V8Z","M15 3v4a2 2 0 0 0 2 2h4"],"store":["m2 7 4.41-4.41A2 2 0 0 1 7.83 2h8.34a2 2 0 0 1 1.42.59L22 7","M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8","M15 22v-4a2 2 0 0 0-2-2h-2a2 2 0 0 0-2 2v4","M2 7h20","M22 7v3a2 2 0 0 1-2 2a2.7 2.7 0 0 1-1.59-.63.7.7 0 0 0-.82 0A2.7 2.7 0 0 1 16 12a2.7 2.7 0 0 1-1.59-.63.7.7 0 0 0-.82 0A2.7 2.7 0 0 1 12 12a2.7 2.7 0 0 1-1.59-.63.7.7 0 0 0-.82 0A2.7 2.7 0 0 1 8 12a2.7 2.7 0 0 1-1.59-.63.7.7 0 0 0-.82 0A2.7 2.7 0 0 1 4 12a2 2 0 0 1-2-2V7"],"stretchhorizontal":[["rect",{"width":"20","height":"6","x":"2","y":"4","rx":"2"}],["rect",{"width":"20","height":"6","x":"2","y":"14","rx":"2"}]],"stretchvertical":[["rect",{"width":"6","height":"20","x":"4","y":"2","rx":"2"}],["rect",{"width":"6","height":"20","x":"14","y":"2","rx":"2"}]],"strikethrough":["M16 4H9a3 3 0 0 0-2.83 4","M14 12a4 4 0 0 1 0 8H6",["line",{"x1":"4","x2":"20","y1":"12","y2":"12"}]],"subscript":["m4 5 8 8","m12 5-8 8","M20 19h-4c0-1.5.44-2 1.5-2.5S20 15.33 20 14c0-.47-.17-.93-.48-1.29a2.11 2.11 0 0 0-2.62-.44c-.42.24-.74.62-.9 1.07"],"sun":[["circle",{"cx":"12","cy":"12","r":"4"}],"M12 2v2","M12 20v2","m4.93 4.93 1.41 1.41","m17.66 17.66 1.41 1.41","M2 12h2","M20 12h2","m6.34 17.66-1.41 1.41","m19.07 4.93-1.41 1.41"],"sundim":[["circle",{"cx":"12","cy":"12","r":"4"}],"M12 4h.01","M20 12h.01","M12 20h.01","M4 12h.01","M17.657 6.343h.01","M17.657 17.657h.01","M6.343 17.657h.01","M6.343 6.343h.01"],"sunmedium":[["circle",{"cx":"12","cy":"12","r":"4"}],"M12 3v1","M12 20v1","M3 12h1","M20 12h1","m18.364 5.636-.707.707","m6.343 17.657-.707.707","m5.636 5.636.707.707","m17.657 17.657.707.707"],"sunmoon":["M12 8a2.83 2.83 0 0 0 4 4 4 4 0 1 1-4-4","M12 2v2","M12 20v2","m4.9 4.9 1.4 1.4","m17.7 17.7 1.4 1.4","M2 12h2","M20 12h2","m6.3 17.7-1.4 1.4","m19.1 4.9-1.4 1.4"],"sunsnow":["M10 9a3 3 0 1 0 0 6","M2 12h1","M14 21V3","M10 4V3","M10 21v-1","m3.64 18.36.7-.7","m4.34 6.34-.7-.7","M14 12h8","m17 4-3 3","m14 17 3 3","m21 15-3-3 3-3"],"sunrise":["M12 2v8","m4.93 10.93 1.41 1.41","M2 18h2","M20 18h2","m19.07 10.93-1.41 1.41","M22 22H2","m8 6 4-4 4 4","M16 18a4 4 0 0 0-8 0"],"sunset":["M12 10V2","m4.93 10.93 1.41 1.41","M2 18h2","M20 18h2","m19.07 10.93-1.41 1.41","M22 22H2","m16 6-4 4-4-4","M16 18a4 4 0 0 0-8 0"],"superscript":["m4 19 8-8","m12 19-8-8","M20 12h-4c0-1.5.442-2 1.5-2.5S20 8.334 20 7.002c0-.472-.17-.93-.484-1.29a2.105 2.105 0 0 0-2.617-.436c-.42.239-.738.614-.899 1.06"],"swatchbook":["M11 17a4 4 0 0 1-8 0V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2Z","M16.7 13H19a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H7","M 7 17h.01","m11 8 2.3-2.3a2.4 2.4 0 0 1 3.404.004L18.6 7.6a2.4 2.4 0 0 1 .026 3.434L9.9 19.8"],"swissfranc":["M10 21V3h8","M6 16h9","M10 9.5h7"],"switchcamera":["M11 19H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h5","M13 5h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-5",["circle",{"cx":"12","cy":"12","r":"3"}],"m18 22-3-3 3-3","m6 2 3 3-3 3"],"sword":[["polyline",{"points":"14.5 17.5 3 6 3 3 6 3 17.5 14.5"}],["line",{"x1":"13","x2":"19","y1":"19","y2":"13"}],["line",{"x1":"16","x2":"20","y1":"16","y2":"20"}],["line",{"x1":"19","x2":"21","y1":"21","y2":"19"}]],"swords":[["polyline",{"points":"14.5 17.5 3 6 3 3 6 3 17.5 14.5"}],["line",{"x1":"13","x2":"19","y1":"19","y2":"13"}],["line",{"x1":"16","x2":"20","y1":"16","y2":"20"}],["line",{"x1":"19","x2":"21","y1":"21","y2":"19"}],["polyline",{"points":"14.5 6.5 18 3 21 3 21 6 17.5 9.5"}],["line",{"x1":"5","x2":"9","y1":"14","y2":"18"}],["line",{"x1":"7","x2":"4","y1":"17","y2":"20"}],["line",{"x1":"3","x2":"5","y1":"19","y2":"21"}]],"syringe":["m18 2 4 4","m17 7 3-3","M19 9 8.7 19.3c-1 1-2.5 1-3.4 0l-.6-.6c-1-1-1-2.5 0-3.4L15 5","m9 11 4 4","m5 19-3 3","m14 4 6 6"],"table":["M12 3v18",["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M3 9h18","M3 15h18"],"table2":["M9 3H5a2 2 0 0 0-2 2v4m6-6h10a2 2 0 0 1 2 2v4M9 3v18m0 0h10a2 2 0 0 0 2-2V9M9 21H5a2 2 0 0 1-2-2V9m0 0h18"],"tablecellsmerge":["M12 21v-6","M12 9V3","M3 15h18","M3 9h18",["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}]],"tablecellssplit":["M12 15V9","M3 15h18","M3 9h18",["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}]],"tablecolumnssplit":["M14 14v2","M14 20v2","M14 2v2","M14 8v2","M2 15h8","M2 3h6a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H2","M2 9h8","M22 15h-4","M22 3h-2a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h2","M22 9h-4","M5 3v18"],"tableofcontents":["M16 12H3","M16 18H3","M16 6H3","M21 12h.01","M21 18h.01","M21 6h.01"],"tableproperties":["M15 3v18",["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M21 9H3","M21 15H3"],"tablerowssplit":["M14 10h2","M15 22v-8","M15 2v4","M2 10h2","M20 10h2","M3 19h18","M3 22v-6a2 2 135 0 1 2-2h14a2 2 45 0 1 2 2v6","M3 2v2a2 2 45 0 0 2 2h14a2 2 135 0 0 2-2V2","M8 10h2","M9 22v-8","M9 2v4"],"tablet":[["rect",{"width":"16","height":"20","x":"4","y":"2","rx":"2","ry":"2"}],["line",{"x1":"12","x2":"12.01","y1":"18","y2":"18"}]],"tabletsmartphone":[["rect",{"width":"10","height":"14","x":"3","y":"8","rx":"2"}],"M5 4a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2h-2.4","M8 18h.01"],"tablets":[["circle",{"cx":"7","cy":"7","r":"5"}],["circle",{"cx":"17","cy":"17","r":"5"}],"M12 17h10","m3.46 10.54 7.08-7.08"],"tag":["M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z",["circle",{"cx":"7.5","cy":"7.5","r":".5","fill":"currentColor"}]],"tags":["m15 5 6.3 6.3a2.4 2.4 0 0 1 0 3.4L17 19","M9.586 5.586A2 2 0 0 0 8.172 5H3a1 1 0 0 0-1 1v5.172a2 2 0 0 0 .586 1.414L8.29 18.29a2.426 2.426 0 0 0 3.42 0l3.58-3.58a2.426 2.426 0 0 0 0-3.42z",["circle",{"cx":"6.5","cy":"9.5","r":".5","fill":"currentColor"}]],"tally1":["M4 4v16"],"tally2":["M4 4v16","M9 4v16"],"tally3":["M4 4v16","M9 4v16","M14 4v16"],"tally4":["M4 4v16","M9 4v16","M14 4v16","M19 4v16"],"tally5":["M4 4v16","M9 4v16","M14 4v16","M19 4v16","M22 6 2 18"],"tangent":[["circle",{"cx":"17","cy":"4","r":"2"}],"M15.59 5.41 5.41 15.59",["circle",{"cx":"4","cy":"17","r":"2"}],"M12 22s-4-9-1.5-11.5S22 12 22 12"],"target":[["circle",{"cx":"12","cy":"12","r":"10"}],["circle",{"cx":"12","cy":"12","r":"6"}],["circle",{"cx":"12","cy":"12","r":"2"}]],"telescope":["m10.065 12.493-6.18 1.318a.934.934 0 0 1-1.108-.702l-.537-2.15a1.07 1.07 0 0 1 .691-1.265l13.504-4.44","m13.56 11.747 4.332-.924","m16 21-3.105-6.21","M16.485 5.94a2 2 0 0 1 1.455-2.425l1.09-.272a1 1 0 0 1 1.212.727l1.515 6.06a1 1 0 0 1-.727 1.213l-1.09.272a2 2 0 0 1-2.425-1.455z","m6.158 8.633 1.114 4.456","m8 21 3.105-6.21",["circle",{"cx":"12","cy":"13","r":"2"}]],"tent":["M3.5 21 14 3","M20.5 21 10 3","M15.5 21 12 15l-3.5 6","M2 21h20"],"tenttree":[["circle",{"cx":"4","cy":"4","r":"2"}],"m14 5 3-3 3 3","m14 10 3-3 3 3","M17 14V2","M17 14H7l-5 8h20Z","M8 14v8","m9 14 5 8"],"terminal":[["polyline",{"points":"4 17 10 11 4 5"}],["line",{"x1":"12","x2":"20","y1":"19","y2":"19"}]],"testtube":["M14.5 2v17.5c0 1.4-1.1 2.5-2.5 2.5c-1.4 0-2.5-1.1-2.5-2.5V2","M8.5 2h7","M14.5 16h-5"],"testtubediagonal":["M21 7 6.82 21.18a2.83 2.83 0 0 1-3.99-.01a2.83 2.83 0 0 1 0-4L17 3","m16 2 6 6","M12 16H4"],"testtubes":["M9 2v17.5A2.5 2.5 0 0 1 6.5 22A2.5 2.5 0 0 1 4 19.5V2","M20 2v17.5a2.5 2.5 0 0 1-2.5 2.5a2.5 2.5 0 0 1-2.5-2.5V2","M3 2h7","M14 2h7","M9 16H4","M20 16h-5"],"text":["M17 6.1H3","M21 12.1H3","M15.1 18H3"],"textcursor":["M17 22h-1a4 4 0 0 1-4-4V6a4 4 0 0 1 4-4h1","M7 22h1a4 4 0 0 0 4-4v-1","M7 2h1a4 4 0 0 1 4 4v1"],"textcursorinput":["M5 4h1a3 3 0 0 1 3 3 3 3 0 0 1 3-3h1","M13 20h-1a3 3 0 0 1-3-3 3 3 0 0 1-3 3H5","M5 16H4a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h1","M13 8h7a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-7","M9 7v10"],"textquote":["M17 6H3","M21 12H8","M21 18H8","M3 12v6"],"textsearch":["M21 6H3","M10 12H3","M10 18H3",["circle",{"cx":"17","cy":"15","r":"3"}],"m21 19-1.9-1.9"],"textselect":["M5 3a2 2 0 0 0-2 2","M19 3a2 2 0 0 1 2 2","M21 19a2 2 0 0 1-2 2","M5 21a2 2 0 0 1-2-2","M9 3h1","M9 21h1","M14 3h1","M14 21h1","M3 9v1","M21 9v1","M3 14v1","M21 14v1",["line",{"x1":"7","x2":"15","y1":"8","y2":"8"}],["line",{"x1":"7","x2":"17","y1":"12","y2":"12"}],["line",{"x1":"7","x2":"13","y1":"16","y2":"16"}]],"theater":["M2 10s3-3 3-8","M22 10s-3-3-3-8","M10 2c0 4.4-3.6 8-8 8","M14 2c0 4.4 3.6 8 8 8","M2 10s2 2 2 5","M22 10s-2 2-2 5","M8 15h8","M2 22v-1a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v1","M14 22v-1a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v1"],"thermometer":["M14 4v10.54a4 4 0 1 1-4 0V4a2 2 0 0 1 4 0Z"],"thermometersnowflake":["M2 12h10","M9 4v16","m3 9 3 3-3 3","M12 6 9 9 6 6","m6 18 3-3 1.5 1.5","M20 4v10.54a4 4 0 1 1-4 0V4a2 2 0 0 1 4 0Z"],"thermometersun":["M12 9a4 4 0 0 0-2 7.5","M12 3v2","m6.6 18.4-1.4 1.4","M20 4v10.54a4 4 0 1 1-4 0V4a2 2 0 0 1 4 0Z","M4 13H2","M6.34 7.34 4.93 5.93"],"thumbsdown":["M17 14V2","M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22a3.13 3.13 0 0 1-3-3.88Z"],"thumbsup":["M7 10v12","M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z"],"ticket":["M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z","M13 5v2","M13 17v2","M13 11v2"],"ticketcheck":["M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z","m9 12 2 2 4-4"],"ticketminus":["M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z","M9 12h6"],"ticketpercent":["M2 9a3 3 0 1 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 1 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z","M9 9h.01","m15 9-6 6","M15 15h.01"],"ticketplus":["M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z","M9 12h6","M12 9v6"],"ticketslash":["M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z","m9.5 14.5 5-5"],"ticketx":["M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z","m9.5 14.5 5-5","m9.5 9.5 5 5"],"tickets":["m4.5 8 10.58-5.06a1 1 0 0 1 1.342.488L18.5 8","M6 10V8","M6 14v1","M6 19v2",["rect",{"x":"2","y":"8","width":"20","height":"13","rx":"2"}]],"ticketsplane":["M10.5 17h1.227a2 2 0 0 0 1.345-.52L18 12","m12 13.5 3.75.5","m4.5 8 10.58-5.06a1 1 0 0 1 1.342.488L18.5 8","M6 10V8","M6 14v1","M6 19v2",["rect",{"x":"2","y":"8","width":"20","height":"13","rx":"2"}]],"timer":[["line",{"x1":"10","x2":"14","y1":"2","y2":"2"}],["line",{"x1":"12","x2":"15","y1":"14","y2":"11"}],["circle",{"cx":"12","cy":"14","r":"8"}]],"timeroff":["M10 2h4","M4.6 11a8 8 0 0 0 1.7 8.7 8 8 0 0 0 8.7 1.7","M7.4 7.4a8 8 0 0 1 10.3 1 8 8 0 0 1 .9 10.2","m2 2 20 20","M12 12v-2"],"timerreset":["M10 2h4","M12 14v-4","M4 13a8 8 0 0 1 8-7 8 8 0 1 1-5.3 14L4 17.6","M9 17H4v5"],"toggleleft":[["rect",{"width":"20","height":"12","x":"2","y":"6","rx":"6","ry":"6"}],["circle",{"cx":"8","cy":"12","r":"2"}]],"toggleright":[["rect",{"width":"20","height":"12","x":"2","y":"6","rx":"6","ry":"6"}],["circle",{"cx":"16","cy":"12","r":"2"}]],"toilet":["M7 12h13a1 1 0 0 1 1 1 5 5 0 0 1-5 5h-.598a.5.5 0 0 0-.424.765l1.544 2.47a.5.5 0 0 1-.424.765H5.402a.5.5 0 0 1-.424-.765L7 18","M8 18a5 5 0 0 1-5-5V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v8"],"tornado":["M21 4H3","M18 8H6","M19 12H9","M16 16h-6","M11 20H9"],"torus":[["ellipse",{"cx":"12","cy":"11","rx":"3","ry":"2"}],["ellipse",{"cx":"12","cy":"12.5","rx":"10","ry":"8.5"}]],"touchpad":[["rect",{"width":"20","height":"16","x":"2","y":"4","rx":"2"}],"M2 14h20","M12 20v-6"],"touchpadoff":["M4 4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16","M2 14h12","M22 14h-2","M12 20v-6","m2 2 20 20","M22 16V6a2 2 0 0 0-2-2H10"],"towercontrol":["M18.2 12.27 20 6H4l1.8 6.27a1 1 0 0 0 .95.73h10.5a1 1 0 0 0 .96-.73Z","M8 13v9","M16 22v-9","m9 6 1 7","m15 6-1 7","M12 6V2","M13 2h-2"],"toybrick":[["rect",{"width":"18","height":"12","x":"3","y":"8","rx":"1"}],"M10 8V5c0-.6-.4-1-1-1H6a1 1 0 0 0-1 1v3","M19 8V5c0-.6-.4-1-1-1h-3a1 1 0 0 0-1 1v3"],"tractor":["m10 11 11 .9a1 1 0 0 1 .8 1.1l-.665 4.158a1 1 0 0 1-.988.842H20","M16 18h-5","M18 5a1 1 0 0 0-1 1v5.573","M3 4h8.129a1 1 0 0 1 .99.863L13 11.246","M4 11V4","M7 15h.01","M8 10.1V4",["circle",{"cx":"18","cy":"18","r":"2"}],["circle",{"cx":"7","cy":"15","r":"5"}]],"trafficcone":["M9.3 6.2a4.55 4.55 0 0 0 5.4 0","M7.9 10.7c.9.8 2.4 1.3 4.1 1.3s3.2-.5 4.1-1.3","M13.9 3.5a1.93 1.93 0 0 0-3.8-.1l-3 10c-.1.2-.1.4-.1.6 0 1.7 2.2 3 5 3s5-1.3 5-3c0-.2 0-.4-.1-.5Z","m7.5 12.2-4.7 2.7c-.5.3-.8.7-.8 1.1s.3.8.8 1.1l7.6 4.5c.9.5 2.1.5 3 0l7.6-4.5c.7-.3 1-.7 1-1.1s-.3-.8-.8-1.1l-4.7-2.8"],"trainfront":["M8 3.1V7a4 4 0 0 0 8 0V3.1","m9 15-1-1","m15 15 1-1","M9 19c-2.8 0-5-2.2-5-5v-4a8 8 0 0 1 16 0v4c0 2.8-2.2 5-5 5Z","m8 19-2 3","m16 19 2 3"],"trainfronttunnel":["M2 22V12a10 10 0 1 1 20 0v10","M15 6.8v1.4a3 2.8 0 1 1-6 0V6.8","M10 15h.01","M14 15h.01","M10 19a4 4 0 0 1-4-4v-3a6 6 0 1 1 12 0v3a4 4 0 0 1-4 4Z","m9 19-2 3","m15 19 2 3"],"traintrack":["M2 17 17 2","m2 14 8 8","m5 11 8 8","m8 8 8 8","m11 5 8 8","m14 2 8 8","M7 22 22 7"],"tramfront":[["rect",{"width":"16","height":"16","x":"4","y":"3","rx":"2"}],"M4 11h16","M12 3v8","m8 19-2 3","m18 22-2-3","M8 15h.01","M16 15h.01"],"trash":["M3 6h18","M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6","M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"],"trash2":["M3 6h18","M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6","M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2",["line",{"x1":"10","x2":"10","y1":"11","y2":"17"}],["line",{"x1":"14","x2":"14","y1":"11","y2":"17"}]],"treedeciduous":["M8 19a4 4 0 0 1-2.24-7.32A3.5 3.5 0 0 1 9 6.03V6a3 3 0 1 1 6 0v.04a3.5 3.5 0 0 1 3.24 5.65A4 4 0 0 1 16 19Z","M12 19v3"],"treepalm":["M13 8c0-2.76-2.46-5-5.5-5S2 5.24 2 8h2l1-1 1 1h4","M13 7.14A5.82 5.82 0 0 1 16.5 6c3.04 0 5.5 2.24 5.5 5h-3l-1-1-1 1h-3","M5.89 9.71c-2.15 2.15-2.3 5.47-.35 7.43l4.24-4.25.7-.7.71-.71 2.12-2.12c-1.95-1.96-5.27-1.8-7.42.35","M11 15.5c.5 2.5-.17 4.5-1 6.5h4c2-5.5-.5-12-1-14"],"treepine":["m17 14 3 3.3a1 1 0 0 1-.7 1.7H4.7a1 1 0 0 1-.7-1.7L7 14h-.3a1 1 0 0 1-.7-1.7L9 9h-.2A1 1 0 0 1 8 7.3L12 3l4 4.3a1 1 0 0 1-.8 1.7H15l3 3.3a1 1 0 0 1-.7 1.7H17Z","M12 22v-3"],"trees":["M10 10v.2A3 3 0 0 1 8.9 16H5a3 3 0 0 1-1-5.8V10a3 3 0 0 1 6 0Z","M7 16v6","M13 19v3","M12 19h8.3a1 1 0 0 0 .7-1.7L18 14h.3a1 1 0 0 0 .7-1.7L16 9h.2a1 1 0 0 0 .8-1.7L13 3l-1.4 1.5"],"trello":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2","ry":"2"}],["rect",{"width":"3","height":"9","x":"7","y":"7"}],["rect",{"width":"3","height":"5","x":"14","y":"7"}]],"trendingdown":[["polyline",{"points":"22 17 13.5 8.5 8.5 13.5 2 7"}],["polyline",{"points":"16 17 22 17 22 11"}]],"trendingup":[["polyline",{"points":"22 7 13.5 15.5 8.5 10.5 2 17"}],["polyline",{"points":"16 7 22 7 22 13"}]],"trendingupdown":["M14.828 14.828 21 21","M21 16v5h-5","m21 3-9 9-4-4-6 6","M21 8V3h-5"],"triangle":["M13.73 4a2 2 0 0 0-3.46 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"],"trianglealert":["m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3","M12 9v4","M12 17h.01"],"triangleright":["M22 18a2 2 0 0 1-2 2H3c-1.1 0-1.3-.6-.4-1.3L20.4 4.3c.9-.7 1.6-.4 1.6.7Z"],"trophy":["M6 9H4.5a2.5 2.5 0 0 1 0-5H6","M18 9h1.5a2.5 2.5 0 0 0 0-5H18","M4 22h16","M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22","M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22","M18 2H6v7a6 6 0 0 0 12 0V2Z"],"truck":["M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2","M15 18H9","M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.624l-3.48-4.35A1 1 0 0 0 17.52 8H14",["circle",{"cx":"17","cy":"18","r":"2"}],["circle",{"cx":"7","cy":"18","r":"2"}]],"turtle":["m12 10 2 4v3a1 1 0 0 0 1 1h2a1 1 0 0 0 1-1v-3a8 8 0 1 0-16 0v3a1 1 0 0 0 1 1h2a1 1 0 0 0 1-1v-3l2-4h4Z","M4.82 7.9 8 10","M15.18 7.9 12 10","M16.93 10H20a2 2 0 0 1 0 4H2"],"tv":[["rect",{"width":"20","height":"15","x":"2","y":"7","rx":"2","ry":"2"}],["polyline",{"points":"17 2 12 7 7 2"}]],"tvminimal":["M7 21h10",["rect",{"width":"20","height":"14","x":"2","y":"3","rx":"2"}]],"tvminimalplay":["M10 7.75a.75.75 0 0 1 1.142-.638l3.664 2.249a.75.75 0 0 1 0 1.278l-3.664 2.25a.75.75 0 0 1-1.142-.64z","M7 21h10",["rect",{"width":"20","height":"14","x":"2","y":"3","rx":"2"}]],"twitch":["M21 2H3v16h5v4l4-4h5l4-4V2zm-10 9V7m5 4V7"],"twitter":["M22 4s-.7 2.1-2 3.4c1.6 10-9.4 17.3-18 11.6 2.2.1 4.4-.6 6-2C3 15.5.5 9.6 3 5c2.2 2.6 5.6 4.1 9 4-.9-4.2 4-6.6 7-3.8 1.1 0 3-1.2 3-1.2z"],"type":[["polyline",{"points":"4 7 4 4 20 4 20 7"}],["line",{"x1":"9","x2":"15","y1":"20","y2":"20"}],["line",{"x1":"12","x2":"12","y1":"4","y2":"20"}]],"typeoutline":["M14 16.5a.5.5 0 0 0 .5.5h.5a2 2 0 0 1 0 4H9a2 2 0 0 1 0-4h.5a.5.5 0 0 0 .5-.5v-9a.5.5 0 0 0-.5-.5h-3a.5.5 0 0 0-.5.5V8a2 2 0 0 1-4 0V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v3a2 2 0 0 1-4 0v-.5a.5.5 0 0 0-.5-.5h-3a.5.5 0 0 0-.5.5Z"],"umbrella":["M22 12a10.06 10.06 1 0 0-20 0Z","M12 12v8a2 2 0 0 0 4 0","M12 2v1"],"umbrellaoff":["M12 2v1","M15.5 21a1.85 1.85 0 0 1-3.5-1v-8H2a10 10 0 0 1 3.428-6.575","M17.5 12H22A10 10 0 0 0 9.004 3.455","m2 2 20 20"],"underline":["M6 4v6a6 6 0 0 0 12 0V4",["line",{"x1":"4","x2":"20","y1":"20","y2":"20"}]],"undo":["M3 7v6h6","M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"],"undo2":["M9 14 4 9l5-5","M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11"],"undodot":["M21 17a9 9 0 0 0-15-6.7L3 13","M3 7v6h6",["circle",{"cx":"12","cy":"17","r":"1"}]],"unfoldhorizontal":["M16 12h6","M8 12H2","M12 2v2","M12 8v2","M12 14v2","M12 20v2","m19 15 3-3-3-3","m5 9-3 3 3 3"],"unfoldvertical":["M12 22v-6","M12 8V2","M4 12H2","M10 12H8","M16 12h-2","M22 12h-2","m15 19-3 3-3-3","m15 5-3-3-3 3"],"ungroup":[["rect",{"width":"8","height":"6","x":"5","y":"4","rx":"1"}],["rect",{"width":"8","height":"6","x":"11","y":"14","rx":"1"}]],"university":[["circle",{"cx":"12","cy":"10","r":"1"}],"M22 20V8h-4l-6-4-6 4H2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2","M6 17v.01","M6 13v.01","M18 17v.01","M18 13v.01","M14 22v-5a2 2 0 0 0-2-2a2 2 0 0 0-2 2v5"],"unlink":["m18.84 12.25 1.72-1.71h-.02a5.004 5.004 0 0 0-.12-7.07 5.006 5.006 0 0 0-6.95 0l-1.72 1.71","m5.17 11.75-1.71 1.71a5.004 5.004 0 0 0 .12 7.07 5.006 5.006 0 0 0 6.95 0l1.71-1.71",["line",{"x1":"8","x2":"8","y1":"2","y2":"5"}],["line",{"x1":"2","x2":"5","y1":"8","y2":"8"}],["line",{"x1":"16","x2":"16","y1":"19","y2":"22"}],["line",{"x1":"19","x2":"22","y1":"16","y2":"16"}]],"unlink2":["M15 7h2a5 5 0 0 1 0 10h-2m-6 0H7A5 5 0 0 1 7 7h2"],"unplug":["m19 5 3-3","m2 22 3-3","M6.3 20.3a2.4 2.4 0 0 0 3.4 0L12 18l-6-6-2.3 2.3a2.4 2.4 0 0 0 0 3.4Z","M7.5 13.5 10 11","M10.5 16.5 13 14","m12 6 6 6 2.3-2.3a2.4 2.4 0 0 0 0-3.4l-2.6-2.6a2.4 2.4 0 0 0-3.4 0Z"],"upload":["M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4",["polyline",{"points":"17 8 12 3 7 8"}],["line",{"x1":"12","x2":"12","y1":"3","y2":"15"}]],"usb":[["circle",{"cx":"10","cy":"7","r":"1"}],["circle",{"cx":"4","cy":"20","r":"1"}],"M4.7 19.3 19 5","m21 3-3 1 2 2Z","M9.26 7.68 5 12l2 5","m10 14 5 2 3.5-3.5","m18 12 1-1 1 1-1 1Z"],"user":["M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2",["circle",{"cx":"12","cy":"7","r":"4"}]],"usercheck":["M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2",["circle",{"cx":"9","cy":"7","r":"4"}],["polyline",{"points":"16 11 18 13 22 9"}]],"usercog":[["circle",{"cx":"18","cy":"15","r":"3"}],["circle",{"cx":"9","cy":"7","r":"4"}],"M10 15H6a4 4 0 0 0-4 4v2","m21.7 16.4-.9-.3","m15.2 13.9-.9-.3","m16.6 18.7.3-.9","m19.1 12.2.3-.9","m19.6 18.7-.4-1","m16.8 12.3-.4-1","m14.3 16.6 1-.4","m20.7 13.8 1-.4"],"userminus":["M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2",["circle",{"cx":"9","cy":"7","r":"4"}],["line",{"x1":"22","x2":"16","y1":"11","y2":"11"}]],"userpen":["M11.5 15H7a4 4 0 0 0-4 4v2","M21.378 16.626a1 1 0 0 0-3.004-3.004l-4.01 4.012a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506z",["circle",{"cx":"10","cy":"7","r":"4"}]],"userplus":["M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2",["circle",{"cx":"9","cy":"7","r":"4"}],["line",{"x1":"19","x2":"19","y1":"8","y2":"14"}],["line",{"x1":"22","x2":"16","y1":"11","y2":"11"}]],"userround":[["circle",{"cx":"12","cy":"8","r":"5"}],"M20 21a8 8 0 0 0-16 0"],"userroundcheck":["M2 21a8 8 0 0 1 13.292-6",["circle",{"cx":"10","cy":"8","r":"5"}],"m16 19 2 2 4-4"],"userroundcog":["M2 21a8 8 0 0 1 10.434-7.62",["circle",{"cx":"10","cy":"8","r":"5"}],["circle",{"cx":"18","cy":"18","r":"3"}],"m19.5 14.3-.4.9","m16.9 20.8-.4.9","m21.7 19.5-.9-.4","m15.2 16.9-.9-.4","m21.7 16.5-.9.4","m15.2 19.1-.9.4","m19.5 21.7-.4-.9","m16.9 15.2-.4-.9"],"userroundminus":["M2 21a8 8 0 0 1 13.292-6",["circle",{"cx":"10","cy":"8","r":"5"}],"M22 19h-6"],"userroundpen":["M2 21a8 8 0 0 1 10.821-7.487","M21.378 16.626a1 1 0 0 0-3.004-3.004l-4.01 4.012a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506z",["circle",{"cx":"10","cy":"8","r":"5"}]],"userroundplus":["M2 21a8 8 0 0 1 13.292-6",["circle",{"cx":"10","cy":"8","r":"5"}],"M19 16v6","M22 19h-6"],"userroundsearch":[["circle",{"cx":"10","cy":"8","r":"5"}],"M2 21a8 8 0 0 1 10.434-7.62",["circle",{"cx":"18","cy":"18","r":"3"}],"m22 22-1.9-1.9"],"userroundx":["M2 21a8 8 0 0 1 11.873-7",["circle",{"cx":"10","cy":"8","r":"5"}],"m17 17 5 5","m22 17-5 5"],"usersearch":[["circle",{"cx":"10","cy":"7","r":"4"}],"M10.3 15H7a4 4 0 0 0-4 4v2",["circle",{"cx":"17","cy":"17","r":"3"}],"m21 21-1.9-1.9"],"userx":["M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2",["circle",{"cx":"9","cy":"7","r":"4"}],["line",{"x1":"17","x2":"22","y1":"8","y2":"13"}],["line",{"x1":"22","x2":"17","y1":"8","y2":"13"}]],"users":["M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2",["circle",{"cx":"9","cy":"7","r":"4"}],"M22 21v-2a4 4 0 0 0-3-3.87","M16 3.13a4 4 0 0 1 0 7.75"],"usersround":["M18 21a8 8 0 0 0-16 0",["circle",{"cx":"10","cy":"8","r":"5"}],"M22 20c0-3.37-2-6.5-4-8a5 5 0 0 0-.45-8.3"],"utensils":["M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2","M7 2v20","M21 15V2a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7"],"utensilscrossed":["m16 2-2.3 2.3a3 3 0 0 0 0 4.2l1.8 1.8a3 3 0 0 0 4.2 0L22 8","M15 15 3.3 3.3a4.2 4.2 0 0 0 0 6l7.3 7.3c.7.7 2 .7 2.8 0L15 15Zm0 0 7 7","m2.1 21.8 6.4-6.3","m19 5-7 7"],"utilitypole":["M12 2v20","M2 5h20","M3 3v2","M7 3v2","M17 3v2","M21 3v2","m19 5-7 7-7-7"],"variable":["M8 21s-4-3-4-9 4-9 4-9","M16 3s4 3 4 9-4 9-4 9",["line",{"x1":"15","x2":"9","y1":"9","y2":"15"}],["line",{"x1":"9","x2":"15","y1":"9","y2":"15"}]],"vault":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],["circle",{"cx":"7.5","cy":"7.5","r":".5","fill":"currentColor"}],"m7.9 7.9 2.7 2.7",["circle",{"cx":"16.5","cy":"7.5","r":".5","fill":"currentColor"}],"m13.4 10.6 2.7-2.7",["circle",{"cx":"7.5","cy":"16.5","r":".5","fill":"currentColor"}],"m7.9 16.1 2.7-2.7",["circle",{"cx":"16.5","cy":"16.5","r":".5","fill":"currentColor"}],"m13.4 13.4 2.7 2.7",["circle",{"cx":"12","cy":"12","r":"2"}]],"vegan":["M16 8q6 0 6-6-6 0-6 6","M17.41 3.59a10 10 0 1 0 3 3","M2 2a26.6 26.6 0 0 1 10 20c.9-6.82 1.5-9.5 4-14"],"venetianmask":["M18 11c-1.5 0-2.5.5-3 2","M4 6a2 2 0 0 0-2 2v4a5 5 0 0 0 5 5 8 8 0 0 1 5 2 8 8 0 0 1 5-2 5 5 0 0 0 5-5V8a2 2 0 0 0-2-2h-3a8 8 0 0 0-5 2 8 8 0 0 0-5-2z","M6 11c1.5 0 2.5.5 3 2"],"vibrate":["m2 8 2 2-2 2 2 2-2 2","m22 8-2 2 2 2-2 2 2 2",["rect",{"width":"8","height":"14","x":"8","y":"5","rx":"1"}]],"vibrateoff":["m2 8 2 2-2 2 2 2-2 2","m22 8-2 2 2 2-2 2 2 2","M8 8v10c0 .55.45 1 1 1h6c.55 0 1-.45 1-1v-2","M16 10.34V6c0-.55-.45-1-1-1h-4.34",["line",{"x1":"2","x2":"22","y1":"2","y2":"22"}]],"video":["m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5",["rect",{"x":"2","y":"6","width":"14","height":"12","rx":"2"}]],"videooff":["M10.66 6H14a2 2 0 0 1 2 2v2.5l5.248-3.062A.5.5 0 0 1 22 7.87v8.196","M16 16a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h2","m2 2 20 20"],"videotape":[["rect",{"width":"20","height":"16","x":"2","y":"4","rx":"2"}],"M2 8h20",["circle",{"cx":"8","cy":"14","r":"2"}],"M8 12h8",["circle",{"cx":"16","cy":"14","r":"2"}]],"view":["M21 17v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-2","M21 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v2",["circle",{"cx":"12","cy":"12","r":"1"}],"M18.944 12.33a1 1 0 0 0 0-.66 7.5 7.5 0 0 0-13.888 0 1 1 0 0 0 0 .66 7.5 7.5 0 0 0 13.888 0"],"voicemail":[["circle",{"cx":"6","cy":"12","r":"4"}],["circle",{"cx":"18","cy":"12","r":"4"}],["line",{"x1":"6","x2":"18","y1":"16","y2":"16"}]],"volleyball":["M11.1 7.1a16.55 16.55 0 0 1 10.9 4","M12 12a12.6 12.6 0 0 1-8.7 5","M16.8 13.6a16.55 16.55 0 0 1-9 7.5","M20.7 17a12.8 12.8 0 0 0-8.7-5 13.3 13.3 0 0 1 0-10","M6.3 3.8a16.55 16.55 0 0 0 1.9 11.5",["circle",{"cx":"12","cy":"12","r":"10"}]],"volume":["M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z"],"volume1":["M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z","M16 9a5 5 0 0 1 0 6"],"volume2":["M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z","M16 9a5 5 0 0 1 0 6","M19.364 18.364a9 9 0 0 0 0-12.728"],"volumeoff":["M16 9a5 5 0 0 1 .95 2.293","M19.364 5.636a9 9 0 0 1 1.889 9.96","m2 2 20 20","m7 7-.587.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298V11","M9.828 4.172A.686.686 0 0 1 11 4.657v.686"],"volumex":["M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z",["line",{"x1":"22","x2":"16","y1":"9","y2":"15"}],["line",{"x1":"16","x2":"22","y1":"9","y2":"15"}]],"vote":["m9 12 2 2 4-4","M5 7c0-1.1.9-2 2-2h10a2 2 0 0 1 2 2v12H5V7Z","M22 19H2"],"wallet":["M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1","M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4"],"walletcards":[["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}],"M3 9a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2","M3 11h3c.8 0 1.6.3 2.1.9l1.1.9c1.6 1.6 4.1 1.6 5.7 0l1.1-.9c.5-.5 1.3-.9 2.1-.9H21"],"walletminimal":["M17 14h.01","M7 7h12a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h14"],"wallpaper":[["circle",{"cx":"8","cy":"9","r":"2"}],"m9 17 6.1-6.1a2 2 0 0 1 2.81.01L22 15V5a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2","M8 21h8","M12 17v4"],"wand":["M15 4V2","M15 16v-2","M8 9h2","M20 9h2","M17.8 11.8 19 13","M15 9h.01","M17.8 6.2 19 5","m3 21 9-9","M12.2 6.2 11 5"],"wandsparkles":["m21.64 3.64-1.28-1.28a1.21 1.21 0 0 0-1.72 0L2.36 18.64a1.21 1.21 0 0 0 0 1.72l1.28 1.28a1.2 1.2 0 0 0 1.72 0L21.64 5.36a1.2 1.2 0 0 0 0-1.72","m14 7 3 3","M5 6v4","M19 14v4","M10 2v2","M7 8H3","M21 16h-4","M11 3H9"],"warehouse":["M22 8.35V20a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8.35A2 2 0 0 1 3.26 6.5l8-3.2a2 2 0 0 1 1.48 0l8 3.2A2 2 0 0 1 22 8.35Z","M6 18h12","M6 14h12",["rect",{"width":"12","height":"12","x":"6","y":"10"}]],"washingmachine":["M3 6h3","M17 6h.01",["rect",{"width":"18","height":"20","x":"3","y":"2","rx":"2"}],["circle",{"cx":"12","cy":"13","r":"5"}],"M12 18a2.5 2.5 0 0 0 0-5 2.5 2.5 0 0 1 0-5"],"watch":[["circle",{"cx":"12","cy":"12","r":"6"}],["polyline",{"points":"12 10 12 12 13 13"}],"m16.13 7.66-.81-4.05a2 2 0 0 0-2-1.61h-2.68a2 2 0 0 0-2 1.61l-.78 4.05","m7.88 16.36.8 4a2 2 0 0 0 2 1.61h2.72a2 2 0 0 0 2-1.61l.81-4.05"],"waves":["M2 6c.6.5 1.2 1 2.5 1C7 7 7 5 9.5 5c2.6 0 2.4 2 5 2 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1","M2 12c.6.5 1.2 1 2.5 1 2.5 0 2.5-2 5-2 2.6 0 2.4 2 5 2 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1","M2 18c.6.5 1.2 1 2.5 1 2.5 0 2.5-2 5-2 2.6 0 2.4 2 5 2 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1"],"wavesladder":["M19 5a2 2 0 0 0-2 2v11","M2 18c.6.5 1.2 1 2.5 1 2.5 0 2.5-2 5-2 2.6 0 2.4 2 5 2 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1","M7 13h10","M7 9h10","M9 5a2 2 0 0 0-2 2v11"],"waypoints":[["circle",{"cx":"12","cy":"4.5","r":"2.5"}],"m10.2 6.3-3.9 3.9",["circle",{"cx":"4.5","cy":"12","r":"2.5"}],"M7 12h10",["circle",{"cx":"19.5","cy":"12","r":"2.5"}],"m13.8 17.7 3.9-3.9",["circle",{"cx":"12","cy":"19.5","r":"2.5"}]],"webcam":[["circle",{"cx":"12","cy":"10","r":"8"}],["circle",{"cx":"12","cy":"10","r":"3"}],"M7 22h10","M12 22v-4"],"webhook":["M18 16.98h-5.99c-1.1 0-1.95.94-2.48 1.9A4 4 0 0 1 2 17c.01-.7.2-1.4.57-2","m6 17 3.13-5.78c.53-.97.1-2.18-.5-3.1a4 4 0 1 1 6.89-4.06","m12 6 3.13 5.73C15.66 12.7 16.9 13 18 13a4 4 0 0 1 0 8"],"webhookoff":["M17 17h-5c-1.09-.02-1.94.92-2.5 1.9A3 3 0 1 1 2.57 15","M9 3.4a4 4 0 0 1 6.52.66","m6 17 3.1-5.8a2.5 2.5 0 0 0 .057-2.05","M20.3 20.3a4 4 0 0 1-2.3.7","M18.6 13a4 4 0 0 1 3.357 3.414","m12 6 .6 1","m2 2 20 20"],"weight":[["circle",{"cx":"12","cy":"5","r":"3"}],"M6.5 8a2 2 0 0 0-1.905 1.46L2.1 18.5A2 2 0 0 0 4 21h16a2 2 0 0 0 1.925-2.54L19.4 9.5A2 2 0 0 0 17.48 8Z"],"wheat":["M2 22 16 8","M3.47 12.53 5 11l1.53 1.53a3.5 3.5 0 0 1 0 4.94L5 19l-1.53-1.53a3.5 3.5 0 0 1 0-4.94Z","M7.47 8.53 9 7l1.53 1.53a3.5 3.5 0 0 1 0 4.94L9 15l-1.53-1.53a3.5 3.5 0 0 1 0-4.94Z","M11.47 4.53 13 3l1.53 1.53a3.5 3.5 0 0 1 0 4.94L13 11l-1.53-1.53a3.5 3.5 0 0 1 0-4.94Z","M20 2h2v2a4 4 0 0 1-4 4h-2V6a4 4 0 0 1 4-4Z","M11.47 17.47 13 19l-1.53 1.53a3.5 3.5 0 0 1-4.94 0L5 19l1.53-1.53a3.5 3.5 0 0 1 4.94 0Z","M15.47 13.47 17 15l-1.53 1.53a3.5 3.5 0 0 1-4.94 0L9 15l1.53-1.53a3.5 3.5 0 0 1 4.94 0Z","M19.47 9.47 21 11l-1.53 1.53a3.5 3.5 0 0 1-4.94 0L13 11l1.53-1.53a3.5 3.5 0 0 1 4.94 0Z"],"wheatoff":["m2 22 10-10","m16 8-1.17 1.17","M3.47 12.53 5 11l1.53 1.53a3.5 3.5 0 0 1 0 4.94L5 19l-1.53-1.53a3.5 3.5 0 0 1 0-4.94Z","m8 8-.53.53a3.5 3.5 0 0 0 0 4.94L9 15l1.53-1.53c.55-.55.88-1.25.98-1.97","M10.91 5.26c.15-.26.34-.51.56-.73L13 3l1.53 1.53a3.5 3.5 0 0 1 .28 4.62","M20 2h2v2a4 4 0 0 1-4 4h-2V6a4 4 0 0 1 4-4Z","M11.47 17.47 13 19l-1.53 1.53a3.5 3.5 0 0 1-4.94 0L5 19l1.53-1.53a3.5 3.5 0 0 1 4.94 0Z","m16 16-.53.53a3.5 3.5 0 0 1-4.94 0L9 15l1.53-1.53a3.49 3.49 0 0 1 1.97-.98","M18.74 13.09c.26-.15.51-.34.73-.56L21 11l-1.53-1.53a3.5 3.5 0 0 0-4.62-.28",["line",{"x1":"2","x2":"22","y1":"2","y2":"22"}]],"wholeword":[["circle",{"cx":"7","cy":"12","r":"3"}],"M10 9v6",["circle",{"cx":"17","cy":"12","r":"3"}],"M14 7v8","M22 17v1c0 .5-.5 1-1 1H3c-.5 0-1-.5-1-1v-1"],"wifi":["M12 20h.01","M2 8.82a15 15 0 0 1 20 0","M5 12.859a10 10 0 0 1 14 0","M8.5 16.429a5 5 0 0 1 7 0"],"wifihigh":["M12 20h.01","M5 12.859a10 10 0 0 1 14 0","M8.5 16.429a5 5 0 0 1 7 0"],"wifilow":["M12 20h.01","M8.5 16.429a5 5 0 0 1 7 0"],"wifioff":["M12 20h.01","M8.5 16.429a5 5 0 0 1 7 0","M5 12.859a10 10 0 0 1 5.17-2.69","M19 12.859a10 10 0 0 0-2.007-1.523","M2 8.82a15 15 0 0 1 4.177-2.643","M22 8.82a15 15 0 0 0-11.288-3.764","m2 2 20 20"],"wifizero":["M12 20h.01"],"wind":["M12.8 19.6A2 2 0 1 0 14 16H2","M17.5 8a2.5 2.5 0 1 1 2 4H2","M9.8 4.4A2 2 0 1 1 11 8H2"],"windarrowdown":["M10 2v8","M12.8 21.6A2 2 0 1 0 14 18H2","M17.5 10a2.5 2.5 0 1 1 2 4H2","m6 6 4 4 4-4"],"wine":["M8 22h8","M7 10h10","M12 15v7","M12 15a5 5 0 0 0 5-5c0-2-.5-4-2-8H9c-1.5 4-2 6-2 8a5 5 0 0 0 5 5Z"],"wineoff":["M8 22h8","M7 10h3m7 0h-1.343","M12 15v7","M7.307 7.307A12.33 12.33 0 0 0 7 10a5 5 0 0 0 7.391 4.391M8.638 2.981C8.75 2.668 8.872 2.34 9 2h6c1.5 4 2 6 2 8 0 .407-.05.809-.145 1.198",["line",{"x1":"2","x2":"22","y1":"2","y2":"22"}]],"workflow":[["rect",{"width":"8","height":"8","x":"3","y":"3","rx":"2"}],"M7 11v4a2 2 0 0 0 2 2h4",["rect",{"width":"8","height":"8","x":"13","y":"13","rx":"2"}]],"worm":["m19 12-1.5 3","M19.63 18.81 22 20","M6.47 8.23a1.68 1.68 0 0 1 2.44 1.93l-.64 2.08a6.76 6.76 0 0 0 10.16 7.67l.42-.27a1 1 0 1 0-2.73-4.21l-.42.27a1.76 1.76 0 0 1-2.63-1.99l.64-2.08A6.66 6.66 0 0 0 3.94 3.9l-.7.4a1 1 0 1 0 2.55 4.34z"],"wraptext":[["line",{"x1":"3","x2":"21","y1":"6","y2":"6"}],"M3 12h15a3 3 0 1 1 0 6h-4",["polyline",{"points":"16 16 14 18 16 20"}],["line",{"x1":"3","x2":"10","y1":"18","y2":"18"}]],"wrench":["M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"],"x":["M18 6 6 18","m6 6 12 12"],"youtube":["M2.5 17a24.12 24.12 0 0 1 0-10 2 2 0 0 1 1.4-1.4 49.56 49.56 0 0 1 16.2 0A2 2 0 0 1 21.5 7a24.12 24.12 0 0 1 0 10 2 2 0 0 1-1.4 1.4 49.55 49.55 0 0 1-16.2 0A2 2 0 0 1 2.5 17","m10 15 5-3-5-3z"],"zap":["M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"],"zapoff":["M10.513 4.856 13.12 2.17a.5.5 0 0 1 .86.46l-1.377 4.317","M15.656 10H20a1 1 0 0 1 .78 1.63l-1.72 1.773","M16.273 16.273 10.88 21.83a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14H4a1 1 0 0 1-.78-1.63l4.507-4.643","m2 2 20 20"],"zoomin":[["circle",{"cx":"11","cy":"11","r":"8"}],["line",{"x1":"21","x2":"16.65","y1":"21","y2":"16.65"}],["line",{"x1":"11","x2":"11","y1":"8","y2":"14"}],["line",{"x1":"8","x2":"14","y1":"11","y2":"11"}]],"zoomout":[["circle",{"cx":"11","cy":"11","r":"8"}],["line",{"x1":"21","x2":"16.65","y1":"21","y2":"16.65"}],["line",{"x1":"8","x2":"14","y1":"11","y2":"11"}]]};
        const skillIconCategories = {
            dev: ["squareterminal", "light-dark(#594bc9,#b0a7ff)"],
            search: ["search", "light-dark(#1165bf,#8dc4ff)"],
            office: ["filetext", "light-dark(#0076a6,#82d9fc)"],
            content: ["penline", "light-dark(#b13772,#ff9acc)"],
            data: ["chartcolumn", "light-dark(#087b80,#73d9d9)"],
            knowledge: ["bookopen", "light-dark(#16804b,#7cdda8)"],
            agent: ["bot", "light-dark(#405fdb,#97abff)"],
            other: ["blocks", "light-dark(#576782,#b4c1da)"],
        };
        const skillIconRules = [
            [/\b(?:ab test|a b test|experiment|experiments)\b|实验/, "flaskconical", "data"],
            [/\b(?:accessibility|a11y|wcag)\b|无障碍/, "accessibility", "dev"],
            [/\b(?:browser|playwright|selenium)\b|浏览器/, "appwindow", "search"],
            [/\b(?:debugging|debug|diagnos\w*)\b|调试|诊断/, "bug", "content"],
            [/\b(?:evals?|evaluation|benchmark|performance)\b|评测|性能/, "gauge", "data"],
            [/\b(?:harness|architecture|framework)\b|架构|框架/, "network", "agent"],
            [/\b(?:workflows?|automation|orchestration)\b|工作流|自动化/, "workflow", "knowledge"],
            [/\b(?:security|audit|privacy|permissions?)\b|安全|审计/, "shieldcheck", "knowledge"],
            [/\b(?:tests?|testing|qa|tdd)\b|测试/, "clipboardcheck", "data"],
            [/\b(?:git|github|commit|merge)\b|版本控制/, "gitbranch", "dev"],
            [/\b(?:sql|database|postgres|mysql)\b|数据库/, "database", "data"],
            [/\b(?:xlsx|excel|csv|spreadsheet)\b|表格/, "sheet", "knowledge"],
            [/\b(?:pptx|slides?|presentation)\b|演示/, "presentation", "office"],
            [/\b(?:video|animation)\b|视频|动画/, "video", "content"],
            [/\b(?:audio|music|speech)\b|音频|音乐|语音/, "audiolines", "dev"],
            [/\b(?:image|images|imagegen|photo)\b|图像|图片/, "image", "search"],
            [/\b(?:design|brand|ui|ux)\b|设计|品牌/, "palette", "content"],
        ];
        function skillIconStyle(item) {
            const name = [item.name,item.title].join(" ").toLowerCase().replace(/[-_/]+/g, " ");
            const match = skillIconRules.find(([pattern])=>pattern.test(name));
            if (!match) return skillIconCategories[skillCategoryOf(item)];
            return [match[1],skillIconCategories[match[2]][1]];
        }
        function skillIconSvg(key, size) {
            return createElement("svg", { width:size, height:size, viewBox:"0 0 24 24",
                stroke:"currentColor", strokeWidth:1.85, strokeLinecap:"round", strokeLinejoin:"round", fill:"none" },
                skillLucide[key].map((node,index)=>typeof node === "string" ? createElement("path",{d:node,key:index})
                    : createElement(node[0],{...node[1],key:index})));
        }
        function SkillIcon({ item, size = 48 }) {
            const [glyph, color] = skillIconStyle(item);
            const iconSize = Math.round(size * .6);
            const key = typeof item.lucide === "string" ? item.lucide.replace(/^lucide:/i, "").replaceAll("-", "").toLowerCase() : "";
            const declared = Array.isArray(skillLucide[key]);
            const symbol = declared ? skillIconSvg(key,iconSize) : item.emoji;
            const issue = item.iconIssue || (item.lucide && !declared ? "未收录的图标 " + item.lucide : undefined);
            const fallback = createElement("span", { "aria-hidden": true, "data-skill-icon": declared ? key : item.emoji ? "emoji" : glyph,
                style: { width:size, height:size, flexShrink:0, display:"grid", placeItems:"center", borderRadius:8,
                    background:"color-mix(in srgb, currentColor 11%, transparent)", color, fontSize:iconSize } },
                symbol || skillIconSvg(glyph,iconSize));
            return createElement(Avatar, { item: {...item, iconIssue:issue}, src:item.icon, size, fallback,
                symbolTitle:symbol ? (declared ? item.lucide : "技能图标") : undefined, ownerAvatar:item.ownerAvatar });
        }

        function useMarketControls(resetPage, preferences, saved) {
            const [state, setState] = useState(saved ?? { layout:"grid", status:"all", history:[] });
            return {
                ...state, preferences,
                change(patch) {
                    setState(old => ({ ...old, ...patch }));
                    if (resetPage && patch.status) resetPage(0);
                },
                remember(query) {
                    const term = query.trim();
                    if (!term || term.length > 64 || term.includes("://")) return;
                    preferences.record("search",{name:term});
                    setState(old => ({...old, history:[term, ...old.history.filter(s=>s!==term)].slice(0,5)}));
                },
            };
        }
        function includesState(status, installed, update) {
            if (status === "update") return Boolean(update);
            return status === "all" || (status === "installed") === Boolean(installed);
        }
        function highlighted(text, query) {
            if (typeof query !== "string" || typeof text !== "string") return text;
            const term = query.trim();
            if (!term || !text) return text;
            const start = text.toLowerCase().indexOf(term.toLowerCase());
            if (start < 0) return text;
            return createElement("span", null, text.slice(0,start),createElement("mark", null, text.slice(start,start+term.length)),text.slice(start+term.length));
        }
        function Recommendations({ rows, render, onVisible }) {
            const [group, setGroup] = useState(0);
            const count = Math.max(1,Math.ceil(rows.length/2));
            const start = (group % count)*2;
            const picks = rows.slice(start,start+2);
            if (picks.length===1 && rows.length>1) picks.push(rows[0]);
            useEffect(()=>{ onVisible?.(picks.map(row=>row.item)); }, [picks[0]?.item.id,picks[1]?.item.id]);
            if (!rows.length) return null;
            return createElement("div", { className:"omkt-recommendations" },
                picks.map(({item,reason},i)=>render(item,i,reason)),
                count>1 && [-1,1].map(dir =>
                    createElement("button", {key:dir,type:"button",className:"omkt-cycle","aria-label":dir>0?"下一组推荐":"上一组推荐",
                        onClick:()=>setGroup(current=>(current+count+dir)%count)},createElement(UiIcon,{name:dir>0?"right":"left",size:16}))));
        }

        function MarketToolbar({ query, onQuery, onSearch, busy, skill = false, source, onSource, sources, category, onCategory, categories, sort, onSort, sorts, onRefresh, favOnly, onFavorite, controls, counts, suggestions = [], installation, refreshHint }) {
            const allCategory = categories[0]?.[0] ?? "";
            const preferred = skill ? ["开发编程", "内容创作", "设计与媒体", "办公与文档", "知识与笔记"] : ["搜索与知识", "开发工具", "办公协作", "数据与存储", "多媒体创作"];
            const quick = categories.slice(1).slice().sort((a, b) => {
                const left = preferred.indexOf(a[1]), right = preferred.indexOf(b[1]);
                return (left < 0 ? 99 : left) - (right < 0 ? 99 : right);
            }).slice(0, 5);
            const input = useRef(null);
            useEffect(() => {
                if (typeof document === "undefined" || !input.current) return;
                const focus = event => {
                    if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey || event.target.matches("input,textarea,select,[contenteditable=true]")) return;
                    if (input.current.closest(".omkt-page")?.querySelector('[role="dialog"]')) return;
                    event.preventDefault();
                    input.current.focus();
                };
                document.addEventListener("keydown", focus);
                return () => document.removeEventListener("keydown", focus);
            }, []);
            const count = value => counts?.has(value) ? createElement("small", { "aria-hidden":true, title:skill ? "当前来源和关键词下收录的技能数" : "符合筛选条件的连接器数" }, compactCount(counts.get(value))) : null;
            const listId = skill ? "omkt-skill-searches" : "omkt-mcp-searches";
            return createElement("div", { style: { display: "grid", gap: 12 } }, [
                controls.preferences?.failure && createElement("div",{key:"preference-error",role:"alert",style:styles.error},controls.preferences.failure),
                createElement("form", { key: "search", className: "omkt-market-search", style: { gridTemplateColumns: onFavorite ? "minmax(0,1fr) 188px 188px 56px 56px" : "minmax(0,1fr) 188px 188px 56px" }, onSubmit: event => { event.preventDefault(); controls.remember(query); onSearch(); } }, [
                    createElement("div", { key: "searchbox", className: "omkt-search", style: styles.searchWrap }, [
                        createElement("button", { key: "submit", type: "submit", style: { ...styles.textBtn, padding: 0, color: T.text3 }, disabled: busy, "aria-label": "搜索" }, createElement(UiIcon, { name: "search", size: 18 })),
                        createElement("input", { key: "input", type: "search", ref: input, list: listId, autoComplete: "off", className: "omkt-input", style: styles.searchInput, value: query, placeholder: skill ? "搜索 Skill 名称、用途或作者…" : "搜索名称、用途或开发者…", "aria-label": "搜索市场", onChange: event => onQuery(event.target.value) }),
                    createElement("datalist", { key: "history", id: listId }, [...new Set([...controls.history, ...suggestions])].slice(0, 8).map(term => createElement("option", { key: term, value: term }))),
                    !query && createElement("kbd", {key:"shortcut"}, "/"),
                    createElement("button", { key: "refresh", type: "button", className:"omkt-refresh",style:styles.textBtn, "aria-label": "刷新市场", title: refreshHint || "刷新市场", disabled: busy, onClick: onRefresh }, createElement(UiIcon, { name: "refresh" })),
                    ]),

                    createElement("select", { key: "source", className: "omkt-select", style: { ...styles.select, height: 42, width: "100%" }, value: source, "aria-label": "按来源筛选市场", onChange: event => onSource(event.target.value) }, sources.map(([value, label]) => createElement("option", { key: value, value }, label))),
                createElement("select", {key:"install-state", className:"omkt-select", value: controls.status, style: styles.select,
                    "aria-label": skill ? "本页安装状态" : "安装状态", onChange: e => controls.change({status:e.target.value})},
                    [["all","全部状态"],["installed","已安装"],["new","未安装"],["update","可更新"]].map(([id,label]) =>
                        createElement("option",{key:id,value:id},(skill ? "本页 · " : "") + label))),
                    onFavorite ? createElement("button", { key: "favorite", type: "button", style: { ...styles.button, height: 42, padding: "0 12px", color: favOnly ? T.brand : T.text2, background: favOnly ? MCP_SOFT : T.cardBg }, "aria-label": "仅看收藏", "aria-pressed": Boolean(favOnly), title: "仅看收藏", onClick: onFavorite }, createElement(UiIcon, { name: "heart", size:16 }), "收藏") : null,
                installation,
                    createElement("div", {key:"layout", className:"omkt-layout"}, ["grid","list"].map((mode,i)=>createElement("button", {
                    key:"layout-"+mode, type:"button", "aria-pressed":controls.layout===mode, "aria-label":i?"列表布局":"卡片布局",
                    onClick:()=>controls.change({layout:mode})},createElement(UiIcon,{name:mode,size:17})))),

                createElement("div", { key: "quick", className: "omkt-market-categories" }, [
                    createElement("button", { key: "all", type:"button", "aria-label":"全部", style: { ...styles.textBtn, fontSize: 15, fontWeight: 600, borderRadius: 18, padding: "5px 16px", ...(category === allCategory ? { background: MCP_SOFT, color: T.brand } : {}) }, "aria-pressed": category === allCategory, onClick: () => onCategory(allCategory) }, "全部", count(allCategory)),
                    ...quick.map(([value, label]) => createElement("button", { key: value, type: "button", style: { ...styles.textBtn, fontSize: 15, padding: "5px 10px", ...(category === value ? { background: MCP_SOFT, color: T.brand, borderRadius: 18 } : {}) }, title: label, "aria-label":label, "aria-pressed": category === value, onClick: () => onCategory(value) }, label, count(value))),
                    createElement("select", { key: "category", className: "omkt-select", style: { ...styles.select, height: 32, maxWidth: 120, fontSize: 13 }, value: category, "aria-label": "按分类筛选市场", onChange: event => onCategory(event.target.value) }, categories.map(([value, label]) => createElement("option", { key: value, value }, label))),
                    controls.preferences?.profile.events.length > 0 && createElement("button", {key:"clear", type:"button","aria-label":"清除推荐记录", style:styles.textBtn,
                        title:"清除这个市场用于推荐的搜索和浏览主题，保留收藏和调用记录",
                        onClick:()=>{ controls.change({history:[]}); void controls.preferences.request({kind:"clear"}); }},createElement(UiIcon,{name:"trash",size:15})),
                    onSort && createElement("span",{key:"sort-icon",className:"omkt-sort-icon"},createElement(UiIcon,{name:"sort",size:15})),
                    onSort ? createElement("select", { key: "sort", className: `omkt-select${sort !== "default" ? " omkt-select-on" : ""}`, style: { ...styles.select, marginLeft: 0, background: sort !== "default" ? MCP_SOFT : "transparent", border: 0, height: 34, padding: "0 4px", color: sort !== "default" ? T.brand : T.text2, maxWidth: 180 }, value: sort, "aria-label": "市场排序", onChange: event => onSort(event.target.value) }, sorts.map(([value, label]) => createElement("option", { key: value, value }, label))) : null,
                ]),
                ]),
            ]);
        }

        function PageFooter({ page, pageCount, pageSize, onPage, onPageSize, note, marketplace = false, info }) {
            const pages = [...new Set([0, page - 1, page, page + 1, pageCount - 1])].filter(value => value >= 0 && value < pageCount).sort((a, b) => a - b);
            return createElement("div", { key: "pager", style: styles.pager, className:marketplace?"omkt-pager":undefined }, [
                onPageSize ? createElement("select", { key: "size", className: "omkt-select", style: { ...styles.select, height: 36 }, value: pageSize, "aria-label": "每页条数", onChange: event => onPageSize(Number(event.target.value)) }, [6, 8, 9, 12, 20, 50, 100].map(value => createElement("option", { key: value, value }, `每页 ${value} 条`))) : null,
                note ? createElement("span", { key: "note",title:info, style: { fontSize: onPageSize ? 13 : 14, color: T.text3, marginLeft: onPageSize ? 20 : 0 } }, note, info && createElement("span",{className:"omkt-visually-hidden"},info)) : null,
                createElement("span", { key: "spacer", style: styles.spacer }),
                marketplace && createElement("div",{key:"pages",className:"omkt-page-buttons"},[
                    createElement("button",{key:"prev",type:"button","aria-label":"上一页",disabled:page<=0,onClick:()=>onPage(page-1)},createElement(UiIcon,{name:"left",size:16})),
                    ...pages.flatMap((value,index)=>[
                        index>0 && value>pages[index-1]+1 ? createElement("span",{key:"gap"+value},"…") : null,
                        createElement("button",{key:value,type:"button","aria-current":value===page?"page":undefined,"aria-label":"第 "+(value+1)+" 页",onClick:()=>onPage(value)},String(value+1))
                    ]),
                    createElement("button",{key:"next",type:"button","aria-label":"下一页",disabled:page>=pageCount-1,onClick:()=>onPage(page+1)},createElement(UiIcon,{name:"right",size:16})),
                ]),
                ...marketplace ? [] : [
                createElement("button", { key: "previous", type: "button", style: { ...styles.button, minHeight: 36, fontSize: 13 }, disabled: page <= 0, onClick: () => onPage(page - 1) }, "‹ 上一页"),
                ...pages.flatMap((value, index) => [index > 0 && value > pages[index - 1] + 1 ? createElement("span", { key: `gap-${value}`, style: { color: T.text3 } }, "…") : null,
                    createElement("button", { key: `page-${value}`, type: "button", "aria-current": value === page ? "page" : undefined, "aria-label": `第 ${value + 1} 页`, onClick: () => onPage(value), style: { ...styles.textBtn, minWidth: 32, height: 34, padding: "0 8px", ...(value === page ? { ...styles.primary } : {}) } }, String(value + 1))]),
                createElement("button", { key: "next", type: "button", style: { ...styles.button, minHeight: 36, fontSize: 13 }, disabled: page >= pageCount - 1, onClick: () => onPage(page + 1) }, "下一页 ›"),
                ],
            ]);
        }

        function PageHeading({ title, hint, actions, compact = false }) {
            return createElement("div", { className: compact ? "omkt-summary" : undefined, style: styles.sectionHead }, [
                createElement("div", { key: "heading-text", style: { display: "flex", alignItems: "baseline", gap: 14, flexWrap: "wrap", minWidth: 0 } }, [
                    createElement("h2", { key: "title", className: "omkt-section-title", style: styles.sectionTitle }, title),
                    hint ? createElement("p", { key: "hint", style: styles.sectionHint }, hint) : null,
                ]),
                actions ? createElement("div", { key: "actions", style: styles.toolbar }, actions) : null,
            ]);
        }

        // Native disclosure provides Enter/Space support. Clicking an action
        // closes the menu before starting work; Escape closes it and returns focus.
        function ActionMenu({ label = "更多操作", children }) {
            const close = (details, focus = false) => {
                const menu = details.querySelector('[popover]');
                if (menu.matches(':popover-open')) menu.hidePopover();
                details.open = false;
                if (focus) details.querySelector('summary').focus();
            };
            return createElement("details", {
                className: "omkt-menu", style: styles.menu,
                onKeyDown: event => {
                    if (event.key === "Escape") { event.preventDefault(); close(event.currentTarget, true); }
                },
            }, [
                createElement("summary", {
                    key: "toggle", style: { ...styles.textBtn, padding: "3px 6px", fontSize: 20, lineHeight: 1, minWidth: 26 }, "aria-label": label, title: label,
                    onClick: event => {
                        event.preventDefault();
                        const details = event.currentTarget.parentElement;
                        const menu = details.querySelector('[popover]');
                        if (menu.matches(':popover-open')) { close(details); return; }
                        details.open = true;
                        // React's host version only wires native toggle events
                        // for details. Listen on the popover itself so outside
                        // clicks and Escape also keep the disclosure in sync.
                        menu.ontoggle = () => { if (!menu.matches(':popover-open')) details.open = false; };
                        menu.showPopover();
                        const anchor = event.currentTarget.getBoundingClientRect();
                        const box = menu.getBoundingClientRect();
                        // Placement is native UI geometry; it carries no product
                        // state and must not participate in the row's layout.
                        Object.assign(menu.style, { position: "fixed", top: Math.max(8, Math.min(anchor.bottom + box.height + 6 <= window.innerHeight - 8 ? anchor.bottom + 6 : anchor.top - box.height - 6, window.innerHeight - box.height - 8)) + "px", left: Math.max(8, Math.min(anchor.right - box.width, window.innerWidth - box.width - 8)) + "px", right: "auto", bottom: "auto" });
                    },
                }, "⋯"),
                createElement("div", {
                    key: "items", popover: "auto", style: { ...styles.menuList, margin: 0, maxHeight: "calc(100vh - 16px)", maxWidth: "calc(100vw - 16px)", overflowY: "auto" },
                    onClick: event => { if (event.target.closest("button,a")) close(event.currentTarget.parentElement); },
                }, children),
            ]);
        }

        function connectionState(server) {
            if (server.enabled === false) return "off";
            if (server.error) return "error";
            if (server.providedExternally) return "external";
            if (server.starting) return "starting";
            if (server.health?.ok === false) return "unhealthy";
            return server.connected ? "on" : "idle";
        }
        const pendingStates = [["starting","正在连接"],["external","外部提供"],["idle","未连接"]];

		function ServerRow({ server, busy, checking, hinting, job, onToggle, onRemove, onUpdate, onConfigure, onHealth }) {
			const enabled = server.enabled !== false;
			const provided = server.providedExternally === true;
            const state = connectionState(server);
            const failed = state === "error";
            const unhealthy = state === "unhealthy";
            const starting = state === "starting";
            const status = {
                error: `连接失败：${server.error}`, external: "已由其他插件提供（跳过重复挂载）",
                starting: "正在连接（握手未完成）", unhealthy: server.connected ? "已连接 · 检查未通过" : "未连接 · 检查未通过",
                on: "已连接", idle: "未连接", off: "已停用",
            }[state];
			const prefix = server.serverName ? `工具前缀 mcp__${server.serverName}__` : "";
			const pkg = server.package ? `${server.package.name}@${server.package.version ?? "latest"}` : "";
			const update = server.update;
			// A row the last scan proved its own source no longer defines. It is a
			// leftover, so it must not advertise an update: nothing would ever
			// re-import it, and offering to update a ghost is exactly the confusing
			// badge the first report was about.
			const orphan = server.orphan === true;
			// 「待配置」: a required setting the server declared is still empty. The
			// row says so before anything is clicked — this is the failure mode
			// where the install succeeded, the row read 已连接, and every tool call
			// then answered `401`.
			const needsConfig = server.needConfig === true;
			const configMissing = server.config?.missing ?? [];
			const newVersion = !orphan && update?.updateAvailable ? update.latest : null;
			// The last lookup for this row errored, so its version state is
			// unknown — not current. `latest` is null and `error` says why (see
			// lib/updates.js checkEntryUpdate).
			const checkFailed = !orphan && update?.error ? String(update.error) : null;
			// This row's place in the queue, if it is in one. A queued row says
			// 「等待中」 and the one being rewritten says 「更新中…」, both muted and
			// unclickable: the button is where a reader looks for that state, and
			// a control that stays live while the host already owns the entry is
			// an invitation to write the registry twice.
			const rowStatus = job?.status === "running" || job?.status === "pending" ? job.status : null;
			// An answered row stops advertising the badge it was clicked from —
			// that version has been dealt with — and says what happened instead
			// where its button was. 「无需更新」 is not an event, so it earns no
			// label; the badge going away is the whole statement.
			const settled = job?.answered === true && (job.status === "updated" || job.status === "skipped");
			const badge = settled ? null : newVersion;
			const didUpdate = settled && job.status === "updated" ? job.outcome : null;
			// 「这个 MCP 是干什么的」: the host resolves this from the server's own
			// MCP instructions, then its registered tools, then its launch
			// command, and reports which one it used (`aboutLabel`).
			const about = server.about?.text ? server.about : null;
			const toolCount = about?.toolCount ? `${about.toolCount} 个工具` : "";
			// `omkt-s*` classes (s = server row) are the hooks the browser probes
			// select on: they are the only way to tell the purpose line from the
			// facts line once the styles are inlined as attributes, and they are
			// what proves in a real engine that the line clamp survived.
            const hasConfig = Boolean(server.config || server.channel === "cli-json");
            const healthAction = createElement("button", { key: "health", type: "button", style: { ...styles.textBtn, color: T.brand, padding: "4px 0", fontSize: 14 }, disabled: busy || checking, title: "检查挂载、握手、工具与声明的要求", onClick: () => onHealth(server) }, checking ? "检查中…" : "检查");
            const configAction = hasConfig ? createElement("button", { key: "cfg", type: "button", style: needsConfig ? { ...styles.smallPrimary } : { ...styles.textBtn, color: T.brand, padding: "4px 0", fontSize: 14 }, disabled: busy || checking || hinting, title: needsConfig ? `填写 ${configMissing.join("、") || "必填项"}` : "查看或修改配置", onClick: () => onConfigure(server) }, hinting ? "确认中…" : "配置") : null;
            const updateAction = newVersion && !settled ? createElement("button", { key: "update", type: "button", style: { ...styles.smallPrimary, ...(rowStatus ? styles.buttonBusy : {}) }, disabled: busy || checking || rowStatus !== null, title: rowStatus === "running" ? "这一台正在更新" : rowStatus === "pending" ? "已排队，轮到时自动开始" : undefined, onClick: () => onUpdate(server) }, rowStatus === "running" ? "更新中…" : rowStatus === "pending" ? "等待中" : "更新") : null;
            const source = sourceLabel(server.source);
            return createElement("div", { className: "omkt-srow", style: { borderBottom: `1px solid ${T.line2}` } }, [
                createElement("div", { key: "main", className: "omkt-srow-main omkt-reg-columns" }, [
                    createElement("div", { key: "identity", style: { display: "flex", alignItems: "center", gap: 12, minWidth: 0 } }, [
                        createElement(ProductIcon, { key: "icon", item: server, size: 34 }),
                        createElement("div", { key: "text", style: { minWidth: 0 } }, [
                            createElement("div", { key: "name", className: "omkt-sname", style: { fontSize: 15, lineHeight: 1.15, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, server.name),
                            about ? createElement("div", { key: "about", className: "omkt-sabout", style: { ...styles.about, fontSize: 14, lineHeight: 1.2, color: T.text3, display: "block", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }, title: [server.aboutLabel, about.original].filter(Boolean).join("\n\n") || undefined }, about.text) : null,
                            createElement("div", { key: "mobile-meta", className: "omkt-reg-mobile", style: { fontSize: 12, color: T.text3 } }, `${source} · ${status}`),
                        ]),
                    ]),
                    createElement("span", { key: "source", className: "omkt-reg-source", style: { fontSize: 15, color: T.text2 } }, source),
                    createElement("span", {key:"version",className:"omkt-version",title:server.package?.version},server.package?.version || "—"),
                    recentUsage(server.recent,server.usageReady,false),
                    createElement("div", { key: "status", "data-state":state, className: "omkt-reg-status", style: { display: "flex", gap: 7, alignItems: "center", fontSize: 13, color: failed || unhealthy ? T.red : T.text2 }, title: status }, [
                        createElement("span", { key: "dot", style: styles.dot(state) }),
                        createElement("span", { key: "label" }, failed ? "连接异常" : unhealthy ? "检查未通过" : starting ? "正在连接" : state === "external" ? "外部提供" : status),
                    ]),
                    createElement(Switch, { key: "enabled", on: enabled, disabled: busy || checking, title: provided ? "只影响本插件记录；工具由其他插件提供" : enabled ? "停用连接器" : "启用连接器", onToggle: () => onToggle(server, !enabled) }),
                    createElement("div", { key: "actions", "data-omkt": "server-actions", style: { display: "flex", gap: 12, alignItems: "center", justifyContent: "flex-start" } }, [
                        updateAction || configAction || healthAction,
                        createElement(ActionMenu, { key: "more", label: `${server.name} 更多操作` }, [
                            configAction || updateAction ? healthAction : null,
                            updateAction ? configAction : null,
                            createElement("div", { key: "meta", className: "omkt-smeta", title: [server.transport, prefix, pkg, toolCount].filter(Boolean).join(" · "), style: { fontSize: 12, color: T.text3, padding: 6, overflowWrap: "anywhere" } }, [server.transport, prefix, pkg, toolCount].filter(Boolean).join(" · ")),
                            createElement("button", { key: "remove", type: "button", style: styles.textBtn, disabled: busy || checking, title: provided ? "只移除本插件记录，工具仍由其他插件提供" : undefined, onClick: () => onRemove(server) }, "移除"),
                        ]),
                    ]),
                ]),
                createElement("div", { key: "notices", style: { display: "flex", gap: 8, flexWrap: "wrap", padding: needsConfig || badge || orphan || checkFailed || didUpdate || server.health || failed ? "0 20px 10px 66px" : 0 } }, [
				needsConfig
					? createElement("span", {
						key: "needcfg", style: styles.configBadge,
						title: `还缺 ${configMissing.join("、") || "必填项"}：这台服务器的工具调用在填好并重新挂载前不会通。`,
					}, "待配置")
					: (server.config?.pending?.length > 0
						? createElement("span", {
							key: "pendingcfg", style: styles.pendingBadge,
							title: `这台服务器还可配置 ${server.config.pending.join("、")}。`,
						}, `可配置 ${server.config.pending.length} 项`)
						: null),
				badge
					? createElement("span", { key: "newv", style: styles.updateBadge }, `可更新 → ${badge}`)
					: orphan
						? createElement("span", {
								key: "orphan",
								style: styles.orphanBadge,
								title: `最近的扫描读了它来自的配置（${sourceLabel(server.source)}），里面没有这个名字：这条记录已经没有任何配置文件定义它了。`,
							}, "来源已删除")
						: checkFailed
							? createElement("span", {
									key: "checkfail",
									style: styles.checkBadge,
									title: `最近一次「检查更新」没查到最新版本：${checkFailed}`,
								}, "检查失败")
							: didUpdate
							? createElement("span", { key: "newv", style: styles.jobOutcome }, `✓ 已更新到 ${didUpdate}`)
							: null,
                    failed ? createElement("div", { key: "error", role: "alert", style: { fontSize: 13, color: T.red, overflowWrap: "anywhere", width: "100%" } }, status) : null,
						server.health
							? createElement("div", {
								key: "health", className: "omkt-shealth",
								style: { ...styles.meta, color: server.health.ok ? "light-dark(#2f7d32, #85db96)" : "light-dark(#b3261e, #ffa19b)", whiteSpace: "normal" },
								title: (server.health.checks || []).map((c) => `${c.ok ? "✓" : "✗"} ${c.detail}`).join("\n") || undefined,
							}, healthLine(server.health))
							: null,
						// 旧装法的行（`@smithery/cli run …`）握手不会完成，原因不是慢：
						// CLI 把记录解析成远程端点，拉起 mcp-remote 等浏览器登录。0.11.1
						// 起按来源装成远程 http，但改不了已经装下的行——所以这里给出唯一
						// 有效的下一步，而不是让它一直红着。
						server.health && !server.health.ok && server.channel === "cli-json"
							? createElement("div", {
								key: "legacycli",
								style: { ...styles.meta, color: "light-dark(#8a5a00, #ffc36a)", whiteSpace: "normal" },
							}, "这是旧装法（Smithery CLI 解析成远程端点，要浏览器登录）。移除后重新安装，会按它自己托管的方式装成远程 http。")
							: null,
                ]),
            ]);
		}

		/**
		 * 「配置这台服务器」— the form a mounted-but-unusable server needs.
		 *
		 * The host declares the fields (`server.config.fields`): env or header,
		 * required or optional, secret or not, and — for the official registry —
		 * the sentence saying what the value is for (`help`). Two rules the form
		 * keeps, both about not lying to the reader:
		 *
		 *   - Only touched fields are sent. An untouched secret renders as
		 *     「已保存」 and the host never echoes it back, so a form that
		 *     submitted every input would send `••••` as the token itself.
		 *   - Cross-check with what the host owes us.
		 */
		/**
		 * Route the sheet's inputs into their three bags: `env`, `headers`, `config`.
		 *
		 * A field's `kind` is the channel the server itself declared, and it decides
		 * where the value goes — not one catch-all bag. Before this, a Smithery
		 * field (`kind: 'config'`) was written to `env`, a place `@smithery/cli run`
		 * never reads; the save looked successful and the row kept saying 还缺
		 * forever, because `composeMountArgs` reads `configValues` for the
		 * `--config` JSON.
		 *
		 * Pure and module-scope on purpose: `tools/render-config-dialog.mjs` asserts
		 * the routing without needing a live React state machine to type into.
		 */
		function splitValues(fields, values, custom) {
			const bags = { env: {}, headers: {}, config: {} };
			const target = (kind) => (kind === "header" ? bags.headers : kind === "config" ? bags.config : bags.env);
			for (const field of fields) {
				const id = `${field.kind}:${field.key}`;
				// Only touched fields: an untouched secret renders as 「已保存」 and the
				// host never echoes it back, so submitting every input would write
				// 「••••」 as the token itself.
				if (!Object.prototype.hasOwnProperty.call(values, id)) continue;
				target(field.kind)[field.key] = values[id];
			}
			for (const row of custom) {
				const key = String(row?.key ?? "").trim();
				if (key === "" || row?.value === "") continue;
				target(row.kind)[key] = row.value;
			}
			return bags;
		}

		/**
		 * Declared-required fields that would still be empty after this save.
		 *
		 * The declaration says 「缺了它就别想握手」; letting 保存 through anyway
		 * turned that into a failed mount the reader had to diagnose. Clearing a
		 * saved required value lands here too — which is the point: the form may
		 * not produce a state the row already knows is broken.
		 */
		function requiredStillMissing(fields, values) {
			return (fields || []).filter((field) => {
				if (field?.required !== true) return false;
				const id = `${field.kind}:${field.key}`;
				if (Object.prototype.hasOwnProperty.call(values ?? {}, id)) {
					return String(values[id] ?? "").trim() === "";
				}
				return field.hasValue !== true;
			}).map((field) => field.key);
		}

		/**
		 * The `--config` argument as it would be handed to the CLI, masked.
		 *
		 * A `--config` row's values are invisible until the process starts: the
		 * form's fields say what was typed, not what the command line will carry.
		 * Showing the composed JSON (secrets as ••••) is the one place the reader
		 * can see the whole payload, including keys added by hand.
		 */
		function previewCliConfig(server, fields, values, custom) {
			if (server?.channel !== "cli-json") return "";
			const picked = {};
			for (const field of fields || []) {
				const id = `${field.kind}:${field.key}`;
				if (field.kind !== "config") continue;
				const touched = Object.prototype.hasOwnProperty.call(values ?? {}, id);
				const next = touched ? String(values[id] ?? "").trim() : "";
				if (next !== "") picked[field.key] = field.secret ? "••••" : next;
				else if (!touched && field.hasValue === true) picked[field.key] = field.secret ? "••••" : (field.value ?? "");
			}
			for (const row of custom || []) {
				if (row?.kind !== "config") continue;
				const key = String(row.key ?? "").trim();
				if (key === "" || row.value === "") continue;
				picked[key] = String(row.value);
			}
			if (Object.keys(picked).length === 0) return "";
			const flag = server?.config?.flag ?? "--config";
			return `${flag} ${JSON.stringify(picked)}`;
		}

		function ConfigDialog({ server, onClose, onSaved }) {
			const fields = server.config?.fields ?? [];
			// A `--config` row stores its settings as JSON on the command line, so a
			// brand-new key row must default to 配置项 there. Seeding it as 环境变量
			// offered a channel that CLI never reads.
			const defaultKind = server.channel === "cli-json" ? "config" : "env";
			const [values, setValues] = useState({});
			// No row is pre-seeded. An empty input with an empty select reads as
			// 「请填写」, and this block is the opposite of that: it is the escape
			// hatch for keys nothing declared, and it may stay untouched forever.
			// 「+ 加一行」 is what makes one appear.
			const [custom, setCustom] = useState([]);
			const [busy, setBusy] = useState(false);
			const [error, setError] = useState("");
			const [result, setResult] = useState(null);
			const idOf = (field) => `${field.kind}:${field.key}`;
			const dirty = (field) => Object.prototype.hasOwnProperty.call(values, idOf(field));
			const setValue = (field, next) => setValues((prev) => ({ ...prev, [idOf(field)]: next }));
			const clearValue = (field) => setValues((prev) => ({ ...prev, [idOf(field)]: "" }));
			const ref = rowRef(server);
			const originNote = server.config?.origin === "official"
				? "这些字段来自官方注册表为这个包声明的环境变量（必填/密钥也是它说的）。"
				: server.config?.origin === "observed"
					// Nothing published it — the endpoint itself did. A hosted
					// MCP endpoint answers `401` and names the scheme it wants,
					// so this is the one requirement that is measured rather than
					// guessed, and the sheet can say where it came from.
					? "这些字段是这个端点自己要求的：不带凭据请求一次，它回了 401 并说明了要什么。"
				: server.config?.origin === "smithery"
					// A Smithery row does declare fields, and they are not
					// environment variables: the CLI takes one JSON argument.
					// Saying 「这个来源没有声明配置项」 over a filled-in form was
					// the sheet denying what it was showing.
					? "这些字段来自 Smithery 为这台服务器声明的配置；保存后以 --config 的 JSON 交给 CLI。"
					: server.config?.origin === "args"
						? "这个来源没有声明配置项；下面是从它的启动命令里认出来的变量名，所以一个都没有标「必填」——只有发布方声明过的才算必填。"
						// Nothing declared is a legitimate answer, and it means the
						// server works without configuration — not that this sheet
						// failed to find out. Say which of the two happened, because
						// 「留空即可」 read as a shrug over a server that does need a key.
						: server.channel === "cli-json"
							? "已向 Smithery 确认：这台服务器没有声明要填的配置项，不填也能启动；下面的空行留给你补额外变量。"
							: "官方注册表、启动命令、来源详情都查过了：这台服务器没有声明要填的配置项，不填也能启动；下面的空行留给你补额外变量。";
			const missing = result?.missing ?? server.config?.missing ?? [];
			const requiredMissing = requiredStillMissing(fields, values);
			const cliPreview = previewCliConfig(server, fields, values, custom);

			useEffect(() => {
				const handleKeyDown = (e) => {
					if (e.key === "Escape" || e.key === "Esc") {
						e.stopPropagation();
						onClose();
					}
				};
				window.addEventListener("keydown", handleKeyDown);
				return () => window.removeEventListener("keydown", handleKeyDown);
			}, [onClose]);

			const save = async () => {
				const missingNow = requiredStillMissing(fields, values);
				if (missingNow.length) {
					setError(`先填 ${missingNow.join("、")}：发布方声明它们是必填项。`);
					return;
				}
				// A key added by hand with nothing beside it is not a value: the host
				// would receive nothing for it and the row would still look saved.
				// Dropping the line silently was the worst of the three answers.
				const emptyCustom = (custom || []).filter((row) => String(row?.key ?? "").trim() !== "" && String(row?.value ?? "") === "");
				if (emptyCustom.length) {
					setError(`这些行还没有填值：${emptyCustom.map((row) => String(row.key).trim()).join("、")}。填上值，或删掉这一行。`);
					return;
				}
				setBusy(true); setError(""); setResult(null);
				try {
					const bags = splitValues(fields, values, custom);
					const payload = { ...ref };
					if (Object.keys(bags.env).length) payload.env = bags.env;
					if (Object.keys(bags.headers).length) payload.headers = bags.headers;
					if (Object.keys(bags.config).length) payload.config = bags.config;
					const reply = await api("/configure", { method: "POST", body: JSON.stringify(payload) });
					setResult(reply);
					// Only what the host actually took is cleared. Clearing the whole
					// form after a partial write threw away exactly the values that
					// were refused — the one thing a reader needs when fixing them.
					const rejected = Array.isArray(reply?.rejected) ? reply.rejected : [];
					if (rejected.length === 0) {
						setValues({});
					} else {
						const kept = {};
						for (const row of rejected) {
							const id = `${row?.kind ?? "env"}:${row?.key ?? ""}`;
							if (Object.prototype.hasOwnProperty.call(values, id)) kept[id] = values[id];
						}
						setValues(kept);
					}
					if (reply.saved) await onSaved(reply);
					// Close only when nothing is left to fill and nothing was refused:
					// both are answers this sheet exists to show.
					if (reply.needConfig !== true && rejected.length === 0) onClose();
				} catch (err) {
					setError(String(err.message || err));
				} finally {
					setBusy(false);
				}
			};

			return createElement("div", {
				style: styles.overlay,
				onClick: (e) => { if (e.target === e.currentTarget) onClose(); },
			}, [
				createElement("div", { key: "panel", className: "omkt-panel", style: styles.configPanel }, [
					createElement("div", { key: "head", style: styles.detailHead }, [
						createElement("div", { key: "row", style: styles.detailTitleRow }, [
							createElement("div", { key: "t", style: { minWidth: 0 } }, [
								createElement("div", { key: "n", style: styles.detailTitle }, `配置 ${server.name}`),
								createElement("div", { key: "s", style: styles.detailSub },
									[server.transport, server.serverName ? `mcp__${server.serverName}__` : null].filter(Boolean).join(" · ")),
							]),
							createElement("button", {
								key: "x", type: "button", className: "omkt-btn omkt-btn-outline",
								style: { ...styles.outlineBtn, marginLeft: "auto" },
								onClick: onClose, title: "关闭",
							}, "关闭"),
						]),
						server.providedExternally
							? createElement("div", { key: "extwarn", style: styles.warnLine },
								`${server.name} 的工具由另一个 mcp-client 挂载提供：配置写入本插件的注册表，但那一份挂载读的是它自己的配置，改动不会立即反映在当前运行的工具中。`)
							: null,
						createElement("div", { key: "why", style: styles.fieldHelp }, originNote),
						missing.length
							? createElement("div", { key: "miss", style: styles.warnLine },
								`还缺 ${missing.join("、")}：填好并保存后会自动重新挂载，工具才会通。`)
							: null,
						requiredMissing.length
							? createElement("div", { key: "reqmiss", style: styles.warnLine },
								`还有必填项没填：${requiredMissing.join("、")}。保存按钮在填好之前不会提交——现在提交也只会让这一行继续不可用。`)
							: null,
					]),

					createElement("div", { key: "body", style: { display: "grid", gap: 12 } }, [
						...fields.map((field) => {
							const inputId = `omkt-cfg-${server.name}-${field.kind}-${field.key}`;
							const isClearing = dirty(field) && values[idOf(field)] === "";
							return createElement("div", {
								key: `f:${idOf(field)}`, style: styles.fieldRow,
							}, [
								createElement("label", { key: "l", htmlFor: inputId, style: { ...styles.fieldLabel, display: "flex", gap: 6, alignItems: "center", cursor: "pointer" } }, [
									createElement("span", { key: "k" }, field.label ?? field.key),
									field.label && field.label !== field.key
										? createElement("span", { key: "raw", style: styles.fieldOpt }, field.key)
										: null,
									field.required
										? createElement("span", { key: "r", style: styles.fieldReq }, "必填")
										: field.declared === true
											? createElement("span", { key: "o", style: styles.fieldOpt }, "可选")
											// A field this plugin added on its own (the remote
											// Authorization affordance) is nobody's declaration.
											// 「来源未声明」 described that as a gap in the
											// sources; naming the author is the truth.
											: field.origin === "manual"
												? createElement("span", {
													key: "u", style: styles.fieldOpt,
													title: "远端服务器可能需要凭据；发布方没有声明字段，这一条是本插件留的位置",
												}, "本插件补充")
												// Nobody published whether this key is needed — its name
												// came out of the launch command. Saying 可选 here would
												// assert something no source said, and 必填 would make
												// the row look unfinished on a guess.
												: createElement("span", {
													key: "u", style: styles.fieldOpt,
													title: "这个键是从启动命令里认出来的；来源没有声明它是否必填",
												}, "来源未声明"),
									field.secret
										? createElement("span", { key: "sec", style: styles.fieldOpt }, "· 密钥")
										: null,
									field.kind === "header"
										? createElement("span", { key: "h", style: styles.fieldOpt }, "· 请求头")
										: null,
								]),
								field.help
									? createElement("div", { key: "h", style: styles.fieldHelp }, field.help)
									: null,
								// Where to actually go and get it. A form that asks for a token
								// without saying where tokens come from leaves the reader to
								// guess, and guessing is how people paste the wrong kind of key.
								(field.helpUrl || field.resourceUrl)
									? createElement("div", { key: "go", style: { display: "flex", gap: 12, flexWrap: "wrap" } }, [
										field.helpUrl
											? createElement("a", {
												key: "get",
												href: field.helpUrl,
												target: "_blank",
												rel: "noreferrer",
												style: styles.fieldLink,
												title: field.helpUrl,
												onClick: (e) => { e.stopPropagation(); openExternal(e, field.helpUrl); },
											}, field.oauth ? "服务器页面 →" : "去获取 →")
											: null,
										field.resourceUrl
											? createElement("a", {
												key: "how",
												href: field.resourceUrl,
												target: "_blank",
												rel: "noreferrer",
												style: styles.fieldLink,
												title: field.resourceUrl,
												onClick: (e) => { e.stopPropagation(); openExternal(e, field.resourceUrl); },
											}, "授权说明 →")
											: null,
									])
									: null,
								// What the declaration said beyond 「必填」: a default the user
								// can accept, and the closed set the publisher allows.
								(field.default || field.choices?.length > 0)
									? createElement("div", { key: "dflt", style: styles.fieldHelp },
										[
											field.default ? `默认：${field.default}` : "",
											field.choices?.length > 0 ? `可选值：${field.choices.join(" / ")}` : "",
										].filter(Boolean).join(" · "))
									: null,
								createElement("div", { key: "i", style: { display: "flex", gap: 6, alignItems: "center" } }, [
									createElement("input", {
										key: "in", id: inputId, className: "omkt-input",
										style: styles.fieldInput,
										type: field.secret ? "password" : "text",
										value: dirty(field) ? values[idOf(field)] : "",
										placeholder: isClearing
											? "保存时将清除此项"
											: (field.hasValue
												? (field.secret ? "已保存（不显示明文；留空＝不改）" : (field.value || "已保存"))
												: (field.required ? "必填" : "可选")),
										autoComplete: "off", spellCheck: false,
										onChange: (e) => setValue(field, e.target.value),
									}),
									field.hasValue
										? createElement("button", {
											key: "clr", type: "button", className: "omkt-btn omkt-btn-outline",
											style: styles.sourceMiniBtn, disabled: busy,
											title: "保存时清除这个值",
											onClick: () => clearValue(field),
										}, "清除")
										: null,
									isClearing
										? createElement("span", { key: "sv", style: { ...styles.fieldSaved, color: T.amber, background: T.soft2 } }, "待清除")
										: (field.hasValue
											? createElement("span", { key: "sv", style: styles.fieldSaved }, "已保存")
											: null),
								]),
							]);
						}),
						// A declaration can miss something (a provider that documents
						// its variable nowhere). The form accepts the user's own keys:
						// refusing them would mean this host knows better than the
						// person holding the token.
						createElement("div", { key: "kv", style: styles.kvHead }, [
							createElement("span", { key: "t", style: styles.fieldLabel }, "其他键值"),
							createElement("span", { key: "h", style: styles.fieldOpt },
								server.channel === "cli-json"
									? "没有被声明、但这台服务器要的键——写进那份 --config JSON"
									: "没有列出来的变量可以自己加"),
							createElement("span", { key: "sp", style: styles.spacer }),
							createElement("button", {
								key: "add", type: "button", className: "omkt-btn omkt-btn-outline",
								style: styles.sourceMiniBtn, disabled: busy,
								// A `--config` row's extra keys belong in the same JSON as its
								// declared ones; defaulting to 环境变量 there would offer a
								// channel that server never reads.
								onClick: () => setCustom((prev) => [...prev, { key: "", kind: defaultKind, value: "" }]),
							}, "+ 加一行"),
						]),
						...custom.map((row, index) => createElement("div", {
							key: `kv:${index}`, style: styles.kvRow,
						}, [
							createElement("select", {
								key: "k", className: "omkt-select", style: { ...styles.select, flexShrink: 0 },
								value: row.kind,
								onChange: (e) => setCustom((prev) => prev.map((r, i) => (i === index ? { ...r, kind: e.target.value } : r))),
							}, [
								createElement("option", { key: "e", value: "env" }, "环境变量"),
								createElement("option", { key: "h", value: "header" }, "请求头"),
								createElement("option", { key: "c", value: "config" }, "配置项"),
							]),
							createElement("input", {
								key: "key", className: "omkt-input", style: styles.kvKey,
								value: row.key, placeholder: row.kind === "header" ? "Authorization" : row.kind === "config" ? "apiKey" : "MY_VAR",
								onChange: (e) => setCustom((prev) => prev.map((r, i) => (i === index ? { ...r, key: e.target.value } : r))),
							}),
							createElement("input", {
								key: "v", className: "omkt-input", style: styles.kvKey, type: "password",
								value: row.value, placeholder: "值",
								onChange: (e) => setCustom((prev) => prev.map((r, i) => (i === index ? { ...r, value: e.target.value } : r))),
							}),
							createElement("button", {
								key: "rm", type: "button", className: "omkt-btn omkt-btn-outline",
								style: styles.sourceMiniBtn, disabled: busy,
								title: "移除这一行",
								onClick: () => setCustom((prev) => prev.filter((_, i) => i !== index)),
							}, "移除"),
						])),
						// The composed `--config`: what the CLI will actually receive,
						// with every secret already replaced by ••••.
						cliPreview
							? createElement("div", { key: "preview", style: styles.fieldHelp }, [
								createElement("div", { key: "t" }, "启动时实际传给 CLI 的参数（密钥以 •••• 显示）："),
								createElement("code", {
									key: "c",
									style: { display: "block", marginTop: 4, padding: "4px 6px", borderRadius: 4, background: T.soft2, fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 11.5, color: T.text2, wordBreak: "break-all" },
								}, cliPreview),
							])
							: null,
					]),

					result?.rejected?.length
						? createElement("div", { key: "rej", style: styles.warnLine }, [
							createElement("div", { key: "rh", style: { fontWeight: 600 } }, "以下配置项未被保存："),
							...result.rejected.map((r, i) => createElement("div", { key: `rej:${i}`, style: { fontSize: 12, marginTop: 2 } }, `• ${r.key}（${r.kind === "header" ? "请求头" : r.kind === "config" ? "配置项" : "环境变量"}）：${r.reason}`)),
						])
						: null,
					result?.note
						? createElement("div", { key: "note", style: styles.installFailure }, result.note)
						: null,
					error
						? createElement("div", { key: "err", style: styles.registryWarn }, error)
						: null,

					createElement("div", { key: "actions", style: styles.detailActions }, [
						createElement("button", {
							key: "save", type: "button", className: "omkt-btn omkt-btn-primary",
							style: { ...styles.button, ...styles.accent },
							disabled: busy || requiredMissing.length > 0,
							title: requiredMissing.length > 0
								? `先填 ${requiredMissing.join("、")}：发布方声明它是必填项`
								: undefined,
							onClick: save,
						}, busy ? "保存中…" : "保存并重新挂载"),
						createElement("button", {
							key: "cancel", type: "button", className: "omkt-btn omkt-btn-outline",
							style: styles.outlineBtn, disabled: busy, onClick: onClose,
						}, "关闭"),
						createElement("span", { key: "sp", style: styles.spacer }),
						createElement("span", { key: "hint", style: styles.hint },
							"值只写进本机注册表；密钥保存后不再回显。"),
					]),
				]),
			]);
		}

		function SourceGroup({ source, servers, allServers = servers, busy, checkingKeys, hintingKey, jobOf, collapsed, onToggleCollapsed, onToggleSource, onToggleServer, onRemove, onUpdate, onConfigure, onHealth }) {
			const enabledCount = allServers.filter((s) => s.enabled !== false).length;
			const allOn = enabledCount === allServers.length && allServers.length > 0;
			return createElement("div", { style: styles.group }, [
				createElement("div", {
					key: "head", style: { ...styles.groupHead, cursor: "pointer" },
					onClick: onToggleCollapsed,
				}, [
					createElement("span", { key: "chev", style: styles.meta }, collapsed ? "▸" : "▾"),
					createElement("span", { key: "title", style: styles.groupTitle }, sourceLabel(source)),
					createElement("span", { key: "count", style: styles.badge },
						`${servers.length < allServers.length ? `本页 ${servers.length} 个 · 共 ` : ""}${allServers.length} 个 · ${enabledCount} 已启用`),
					createElement("span", { key: "switch", style: { ...styles.spacer, display: "flex", alignItems: "center", gap: 8 } }, [
						createElement("span", { key: "label", style: styles.meta }, allOn ? "全部停用" : "全部启用"),
						createElement(Switch, {
							key: "sw", on: allOn, disabled: busy,
							title: allOn ? "停用该来源的全部服务器" : "启用该来源的全部服务器",
							onToggle: () => onToggleSource(source, !allOn),
						}),
					]),
				]),
				collapsed ? null : createElement("div", { key: "body", style: styles.groupBody },
					servers.map((server) => createElement(ServerRow, {
						key: rowKey(server), server, busy,
						checking: (checkingKeys ?? []).includes(rowKey(server)),
						hinting: hintingKey === rowKey(server),
						job: jobOf(server),
						onToggle: onToggleServer, onRemove, onUpdate, onConfigure, onHealth,
					}))),
			]);
		}

		/** One marketplace entry, rendered as a dsh-market-style card. */
		/**
		 * Injects hover/transition rules once. Inline styles cannot express
		 * :hover or keyframes, and a market with no hover feedback reads dead;
		 * these classes only decorate — every layout fact stays inline, so the
		 * component still renders correctly if the sheet never loads.
		 */
		function ensureStyles() {
			if (typeof document === "undefined" || document.getElementById("omkt-styles")) return;
			const el = document.createElement("style");
			el.id = "omkt-styles";
			el.textContent = [
                ".omkt-navigation{display:flex;align-items:center;gap:12px;overflow-x:auto;scrollbar-width:thin}",
                ".omkt-navigation>.omkt-tabbar{border-bottom:0!important;flex:1 0 auto;overflow:visible!important}",
                ".omkt-navigation .omkt-tab{font-size:14px!important;margin:0!important;padding:9px 4px 10px!important}",
                "@container(max-width:560px){.omkt-navigation{display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:4px 7px}.omkt-navigation .omkt-spaceswitch{gap:6px!important;padding-inline-end:5px!important}.omkt-navigation .omkt-tabbar{gap:4px!important}.omkt-navigation .omkt-tab{padding-inline:3px!important}.omkt-navigation .omkt-tab,.omkt-navigation .omkt-spacep{font-size:13px!important}.omkt-directory-label{display:none}.omkt-resource-update{grid-row:2;grid-column:1/-1;justify-self:end;min-height:28px!important}}",
                ".omkt-market-search{display:grid;gap:20px;align-items:center;margin:0;min-width:0}",
                ".omkt-market-search>button,.omkt-reg-filters>button{display:inline-flex;align-items:center;justify-content:center;gap:8px}",
                ".omkt-reg-filters>select{flex:0 1 218px;min-width:128px}",
                ".omkt-skill-alphabet{display:flex;flex-direction:column;align-items:center;gap:2px;flex:0 0 36px;overflow-x:hidden;min-height:0;overflow-y:auto;scrollbar-width:thin;padding:4px 0}",
                ".omkt-skill-alphabet>button.omkt-btn{flex:1 0 16px;max-height:20px;max-width:100%;transition:none}",
                ".omkt-skill-letter-select{display:none}.omkt-reg-filters>.omkt-skill-letter-select{flex:0 0 68px;min-width:60px}",
                ".omkt-skill-registered{container-type:size}.omkt-skill-restart{margin-left:auto;color:var(--ui-sub);font-size:13px}",
                "@container(max-height:480px){.omkt-skill-controls{gap:5px!important;padding-bottom:0!important}.omkt-skill-list>.omkt-skill-columns{padding-block:5px!important}.omkt-skill-controls>div{flex-shrink:0}}",
                "@container(max-height:480px) and (min-width:720px){.omkt-skill-controls{max-height:45%!important}}",
                ".omkt-call-ranges>button{white-space:nowrap}",
                ".omkt-call-detail{scroll-margin-block:8px}",
                ".omkt-call-kind{width:190px}",
                ".omkt-call-facts{grid-template-columns:repeat(2,minmax(0,1fr))}",
                "@container(max-width:950px){.omkt-reg-filters>select{flex-basis:140px}.omkt-call-kind{width:auto}.omkt-skill-alphabet{display:none}.omkt-skill-letter-select{display:block}}",
                "@container(max-width:540px){.omkt-reg-filters>select{flex:1 1 120px}.omkt-call-facts{grid-template-columns:minmax(0,1fr)}}",
                ".omkt-market-categories{display:flex;align-items:center;gap:12px;flex-wrap:wrap;min-height:36px;margin-bottom:8px}",
                ".omkt-featured{flex-shrink:0}",
                ".omkt-index-toggle{font-size:13px;color:"+T.brand+";cursor:pointer}",
                ".omkt-index-details:not([open]){display:none}",
                ".omkt-skill-browser{container-type:size}",
                ".omkt-skill-tools{display:flex;flex-direction:column;gap:10px;padding-bottom:10px;background:var(--dsw-alias-bg-base," + T.cardBg + ")}",
                "@container (min-height:500px) and (min-width:720px){.omkt-skill-tools:not(:has(details[open])){position:sticky;top:0;z-index:2}}",
                "@container (max-height:450px){.omkt-skill-tools{gap:5px}.omkt-skill-tools .omkt-market-categories{margin:0;min-height:30px}}",
                ".omkt-reg-mobile{display:none}.omkt-srow .omkt-reg-columns{border-bottom:0}",
                ".omkt-reg-table{border:1px solid "+T.line+";border-radius:12px;background:"+T.cardBg+"}",
                ".omkt-reg-columns{display:grid;grid-template-columns:minmax(0,1fr) 114px 76px 146px 106px 48px 116px;gap:12px;align-items:center;padding:8px 20px;border-bottom:1px solid "+T.line2+"}",
                ".omkt-reg-head{font-size:13px;color:"+T.text3+";background:"+T.soft+";border-radius:12px 12px 0 0}",
                ".omkt-skill-columns{display:grid;grid-template-columns:minmax(0,1fr) 124px 110px 74px 146px 100px;gap:12px;align-items:center;padding:8px 20px}",
                "@container(max-width:1000px){.omkt-category,.omkt-version,.omkt-reg-columns .omkt-recent{display:none}.omkt-market-search{grid-template-columns:minmax(0,1fr) 145px 145px 42px 42px!important;gap:10px}.omkt-market-search:has(>button:only-of-type){grid-template-columns:minmax(0,1fr) 145px 145px 42px!important}.omkt-reg-columns{grid-template-columns:minmax(0,1fr) 120px 120px 48px 96px;gap:10px;padding:12px}.omkt-skill-columns{grid-template-columns:minmax(0,1fr) 110px 146px 88px!important;gap:10px!important;padding:12px!important}}",
                "@container(max-width:719px){.omkt-navigation>button{font-size:12px!important;padding:4px!important}.omkt-market-search{grid-template-columns:minmax(0,1fr) 42px 42px!important;gap:8px}.omkt-market-search:has(>button:only-of-type){grid-template-columns:minmax(0,1fr) 42px!important}.omkt-market-search>.omkt-search{grid-column:1/-1}.omkt-market-search>select{grid-row:2;max-width:100%}.omkt-market-search>select:first-of-type{grid-column:1}.omkt-market-search>select:nth-of-type(2){grid-row:3;grid-column:1/-1}.omkt-reg-columns{grid-template-columns:minmax(0,1fr) 48px 90px}.omkt-status-column,.omkt-recent,.omkt-reg-source,.omkt-reg-status{display:none!important}.omkt-reg-mobile{display:block}.omkt-listmeta{display:none}.omkt-skill-columns{grid-template-columns:minmax(0,1fr) 80px!important}.omkt-market-categories{gap:4px}.omkt-skillhero{min-height:128px}}",

				".omkt-menu>summary{list-style:none;cursor:pointer;white-space:nowrap}.omkt-menu>summary::-webkit-details-marker{display:none}",
				".omkt-menu[open]>summary{color:#4566e9;background:rgba(69,102,233,.08)}",
				".omkt-menu button{text-align:left}.omkt-menu button:hover{background:rgba(69,102,233,.08)}",
				// Match DSH's explicit appearance setting for native controls, including open select menus.
				".omkt-page{color-scheme:light}.omkt-page :where(*, *::before, *::after){box-sizing:border-box}body[data-ds-dark-theme] .omkt-page{color-scheme:dark}",
				".omkt-page button:focus-visible,.omkt-page summary:focus-visible,.omkt-page [role=tab]:focus-visible{outline:2px solid #4566e9;outline-offset:3px}",
				".omkt-page button:disabled{cursor:not-allowed;opacity:.55}.omkt-page h2{overflow-wrap:anywhere}",
				".omkt-page .omkt-skill-list{display:flex;flex-direction:column;border:1px solid rgba(128,128,128,.18);border-radius:12px;overflow:hidden}",
				".omkt-listrow{transition:background .15s ease}.omkt-listrow:hover{background:rgba(69,102,233,.025)!important}",
				".omkt-listrow:last-child{border-bottom:0!important}",
				".omkt-callrow{display:grid;grid-template-columns:130px minmax(0,1fr) 155px 105px 32px;gap:12px;align-items:center}",
				".omkt-callfilter{max-width:min(220px,100%)}.omkt-callmeta{display:none}",
                "@container(max-width:760px){.omkt-callmeta{display:block}}",
                ".omkt-callrow-skill{grid-template-columns:26px 90px minmax(0,1fr) 130px 110px 94px}.omkt-callrow-skill>.omkt-calltoggle,.omkt-callrow-skill>.omkt-callspacer{order:-1}",
                "@container(max-width:1000px){.omkt-callrow{grid-template-columns:90px minmax(0,1fr) 100px 85px 26px;gap:8px}.omkt-callrow-skill{grid-template-columns:24px 76px minmax(0,1fr) 104px 78px 65px}}",
                "@container(max-width:760px){.omkt-callrow-skill .omkt-eventtype{display:none}}",
				"@container(max-width:760px){.omkt-callrow{grid-template-columns:68px minmax(0,1fr) 74px 60px 26px;gap:6px}.omkt-callrow-skill{grid-template-columns:24px 68px minmax(0,1fr) 76px 60px}.omkt-pagehead{flex-wrap:wrap!important}}",
				"@container(max-width:540px){.omkt-callrow{grid-template-columns:58px minmax(0,1fr) 62px 26px}.omkt-callrow-skill{grid-template-columns:24px 58px minmax(0,1fr) 72px}.omkt-callduration{display:none}.omkt-page .omkt-calllayout{display:block!important;overflow:auto}.omkt-page .omkt-callsummary{gap:0!important}.omkt-page .omkt-callstat{min-width:0!important;padding:12px!important}}",
				"@media(prefers-reduced-motion:reduce){.omkt-page *{animation:none!important;transition:none!important}}",
				// Cards lift on hover; the border takes the accent so the lift
				// reads as "this is the thing under your cursor" and not as a
				// shadow the layout did not ask for.
				".omkt-card{transition:border-color .15s ease,box-shadow .15s ease}",
				// v4's card hover: a hair darker border and a soft lift, not an
				// accent-coloured outline. One accent per screen is the rule.
				".omkt-card{transition:border-color .18s ease,box-shadow .18s ease,transform .18s ease}",
				".omkt-card:hover{border-color:var(--dsw-alias-border-l3,#d9dde6);box-shadow:0 2px 6px rgba(20,26,40,.04),"
					+ "0 10px 24px rgba(20,26,40,.06);transform:translateY(-2px)}",
				".omkt-card:focus-visible{outline:2px solid #4d6bfe;outline-offset:2px}",
				// A skill card is a card too, but it is not clickable as a whole
				// (the two buttons are), so it lifts without taking focus.
				// The two wide spotlight cards at the top of the skill market. The
				// class is also the probe's handle for "how many heroes rendered",
				// so it exists even though the paint lives in inline styles.
				".omkt-skillhero{display:flex;flex-direction:column;gap:8px;min-width:0}",
				".omkt-skillcard{transition:border-color .18s ease,box-shadow .18s ease,transform .18s ease}",
				".omkt-skillcard:hover{border-color:var(--dsw-alias-border-l3,#d9dde6);box-shadow:0 2px 6px rgba(20,26,40,.04),"
					+ "0 10px 24px rgba(20,26,40,.06);transform:translateY(-2px)}",
				// The install button on a market card is a bare .omkt-primary, not
				// the .omkt-btn family: it says one thing and never changes shape.
				".omkt-primary{appearance:none;border:1px solid #3d5fd9;background:#3d5fd9;color:#fff;"
					+ "border-radius:8px;padding:5px 12px;font:inherit;font-size:12px;cursor:pointer;"
					+ "box-shadow:0 4px 12px rgba(91,124,250,.18);"
					+ "transition:filter .15s ease,background .15s ease,border-color .15s ease}"
				+ ".omkt-primary:hover{filter:brightness(1.05);background:#3d5fd9;border-color:#3d5fd9}"
				+ ".omkt-primary:disabled{opacity:.45;cursor:not-allowed;box-shadow:none}",
				// A skill page is a column of groups; the market is one panel of
				// cards. Both are panels, so only the stacking is set here.
				".omkt-skillpanel{display:flex;flex-direction:column;gap:10px;min-width:0}",
				".omkt-toolbar{display:flex;gap:8px;align-items:center;flex-wrap:wrap}",
				// The one control on a call row: ▸ 展开请求 / 响应. It sits at the right
				// edge and must not stretch, or the row looks like a second card.
				// The one control on a call row: ▸ 展开请求 / 响应. It sits at the right
				// edge and never stretches, or the row looks like a second card.
				`.omkt-calltoggle{appearance:none;border:1px solid transparent;background:transparent;color:${T.text2};`
					+ "border-radius:6px;padding:3px 0;font:inherit;font-size:16px;cursor:pointer;white-space:nowrap}"
					+ `.omkt-calltoggle:hover{border-color:${T.line};background:${T.soft}}`
					+ ".omkt-calltoggle:focus-visible{outline:2px solid #5b7cfa;outline-offset:1px}",
				".omkt-spaceswitch:focus{outline:none!important}"
				+ ".omkt-spaceswitch:focus-visible{outline:2px solid rgba(69,102,233,0.62)!important;outline-offset:2px}"
				+ ".omkt-spacep:focus-visible{outline:2px solid rgba(69,102,233,0.62)!important;outline-offset:2px}",
				".omkt-title{color:inherit;text-decoration:none}",
				".omkt-title:hover{color:#4d6bfe}",
				".omkt-skill-source:hover,.omkt-skill-source:focus-visible{text-decoration:underline}",
				".omkt-btn,.omkt-link{transition:border-color .12s ease,background .12s ease,color .12s ease}",
				// The tab underline, drawn here instead of as an inline border on
				// each tab: `border-bottom: 2px solid transparent` on the
				// *inactive* tab rendered black in the app (the UA button border
				// colour), so both tabs looked selected. A transparent pseudo
				// element is inert until the tab is selected, and `aria-selected`
				// is the state a screen reader announces too.
				".omkt-tab{position:relative;text-decoration:none;border:0}",
				".omkt-tab::after{content:\"\";position:absolute;left:0;right:0;bottom:0;height:2px;"
					+ "background:transparent;border-radius:2px}",
				`.omkt-tab[aria-selected="true"]::after{background:${T.text}}`,
				// Two tabs never overflow, so the bar's scroll container is only
				// there for a future third one: keep its scrollbar out of the
				// layout either way.
				".omkt-tabbar{scrollbar-width:none}",

                ".omkt-pagehead{padding:0 0 8px;min-height:40px}",
                ".omkt-pagehead-skill{color:inherit}",
                ".omkt-spacep{background:transparent;transition:background .12s ease,color .12s ease}",
                ".omkt-spacep[aria-selected=\"false\"]:hover{background:rgba(69,102,233,.05)}",
                ".omkt-tabbar .omkt-tab[aria-selected=\"true\"]{color:#4566e9!important}",
                ".omkt-tabbar .omkt-tab[aria-selected=\"true\"]::after{background:#4566e9}",
				".omkt-select{cursor:pointer;transition:border-color .12s ease}",
				// These need `!important`: every one of these controls carries its
				// border inline (so it can flip with the theme), and an inline
				// declaration beats a class rule — without it the hover/focus
				// feedback below silently never painted.
				".omkt-select:hover{border-color:rgba(128,128,128,.55) !important}",
				`.omkt-select-on,.omkt-select-on:hover{border-color:${T.text} !important;color:${T.text} !important}`,
				// Focus has to be visible: the resting border is 1px of hairline
				// grey, and a keyboard user tabbing through the filter row had no
				// way to see which control was live. The market search box has no
				// border of its own (the pill draws it), so the *pill* takes the
				// ink when the input inside it is focused.
				`.omkt-select:focus-visible,.omkt-input:focus-visible{outline:2px solid ${T.text};outline-offset:1px}`,
				`.omkt-search:has(.omkt-input:focus-visible){border-color:${T.text} !important}`,
				".omkt-search .omkt-input{flex:1;min-width:0;border:0;outline:0;background:transparent;padding:0}",
				".omkt-input:focus{border-color:rgba(128,128,128,.55) !important}",
				".omkt-btn:hover{border-color:rgba(128,128,128,.75)}",
				// The primary button's *colours* live inline (ink background,
				// surface foreground — they flip with the theme). Nothing here
				// may set background or color or it would either lose to the
				// inline style or, worse, win in one theme only.
				".omkt-btn-primary:hover{opacity:.85}",
				".omkt-btn-text{transition:opacity .12s ease}",
				".omkt-btn-text:hover{opacity:.7}",
				".omkt-btn-outline:hover{background:rgba(128,128,128,.10)}",
				".omkt-btn:disabled{opacity:.55;cursor:default}",
				// A settled queue states its outcome in the slot the button was
				// in. It stays a <button> — the layout, focus order and hit area
				// are unchanged — but it reports a fact, so it drops the fill and
				// keeps its colour instead of dimming like a disabled control.
				".omkt-btn-done,.omkt-btn-done:disabled{background:transparent;border-color:transparent;color:" + T.green + ";opacity:1;cursor:default}",
				".omkt-progress{overflow:hidden}",
				".omkt-jobs{scrollbar-width:thin}",
				// A running update queue is the only live thing on this page, so
				// it is the only place that gets motion. The sheen rides *over*
				// the track, above the real (i/N) fill: it says "one of them is
				// still going" without pretending to be a second measure of
				// progress the host never gave us. Grey, not white — a white
				// gradient is invisible in light mode and a glare in dark.
				".omkt-progress-live::after{content:\"\";position:absolute;inset:0;"
					+ "background:linear-gradient(90deg,transparent,rgba(128,128,128,.45),transparent);"
					+ "animation:omkt-sheen 1.1s linear infinite}",
				"@keyframes omkt-sheen{0%{transform:translateX(-100%)}100%{transform:translateX(100%)}}",
				// A flex item inside a *scroll container* (or any non-visible
				// `overflow`) loses its content-based automatic minimum size, so
				// its default `flex-shrink: 1` can squash it to nothing. The page
				// learned that the hard way: with the tall market body the tab bar
				// was the cheapest item to shrink, collapsed to its own 1px border
				// and made「MCP 市场」a one-way door. Every chrome row is therefore
				// pinned at its own height; the two boxes that are *meant* to give
				// height back (the tab body and the card scroller) say so inline
				// with `flex: 1 1 auto`, which outranks this rule.
				".omkt-page > *,.omkt-tabbody > *{flex-shrink:0;min-width:0}",
				// v4's breakpoints for the card wall. Inline `repeat(2, …)` is
				// the fallback; these rules only ever *raise* or *lower* the
				// count, hence !important — nothing else can beat an inline
				// style, and without this the wall would stay two columns on a
				// wide pane.
				//
				// Container queries only, deliberately: this page is a slice of
				// the window, so the question is how much room the grid got,
				// never how wide the window is. A `@media (min-width:1100px)`
				// fallback used to sit here over the container pair, and it was
				// the wrong answer as soon as the page left the settings dialog
				// for a sidebar panel: it read the *window*, so a 1600px window
				// laid three columns into a pane with room for two and pushed
				// the wall into a horizontal scrollbar. A renderer without
				// container support now keeps the inline two columns, which is
				// the answer that cannot overflow.
				//
				// `minmax(0, 1fr)` and not `1fr`: a bare `1fr` floors each track
				// at its item's min-content, which is how a single long URL used
				// to widen the whole wall.
				".omkt-grid{grid-template-columns:repeat(2,minmax(0,1fr))}",
				"@container (width < 620px){.omkt-grid{grid-template-columns:minmax(0,1fr)!important}}",
				"@container (width >= 920px){.omkt-grid{grid-template-columns:repeat(3,minmax(0,1fr))!important}}",
				".omkt-icon:hover{background:rgba(128,128,128,.14)}",
				// The GitHub mark beside a card title: inked on hover only, so a
				// list of cards stays quiet but the repo is always one click away.
				".omkt-gh{transition:color .12s ease}",
				".omkt-gh:hover{color:#4d6bfe}",
				".omkt-icon-on{color:#f53f3f}",
				".omkt-icon-on:hover{background:rgba(245,63,63,.12);color:#f53f3f}",
				".omkt-link:hover{border-color:#4d6bfe;color:#4d6bfe}",
				".omkt-panel{animation:omkt-in .16s ease}",
				// The preview strip hides its scrollbar (the nav buttons do the
				// scrolling) and fades each image in as it decodes, so a strip of
				// README screenshots never pops in as a wall of pixels.
				".omkt-media::-webkit-scrollbar{display:none}",
				".omkt-media-slide img{animation:omkt-fade .2s ease}",
				".omkt-media-nav:hover{background:rgba(128,128,128,.16)}",
				"@keyframes omkt-in{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}",
				"@keyframes omkt-fade{from{opacity:0}to{opacity:1}}",
				// 「点个 star」: quiet at rest, alive under the cursor. The star
				// pops and tips, a warm ring lifts the capsule off the header
				// line, and one sheen crosses it — three cues for one small
				// control, none of them running while nothing points at it.
				".omkt-star:hover{transform:translateY(-1px);border-color:rgba(255,125,0,.55);"
					+ "background:rgba(255,125,0,.12);box-shadow:0 2px 10px rgba(255,125,0,.18);color:" + T.text + "}",
				".omkt-star:hover svg{transform:scale(1.18) rotate(-12deg)}",
				".omkt-star:active{transform:translateY(0) scale(.97)}",
				`.omkt-star:focus-visible{outline:2px solid ${T.amber};outline-offset:2px}`,
				// The sheen is a pseudo element so it cannot push the label
				// around; the label and the star paint above it (z-index 1,
				// inline) and it is inert to the pointer.
				".omkt-star::after{content:\"\";position:absolute;inset:0;transform:translateX(-120%);"
					+ "background:linear-gradient(105deg,transparent 25%,rgba(255,255,255,.45) 50%,transparent 75%);"
					+ "pointer-events:none}",
				".omkt-star:hover::after{animation:omkt-star-sheen .6s ease}",
				"@keyframes omkt-star-sheen{to{transform:translateX(120%)}}",
				// Motion is decoration: a reader who asked for less still gets
				// the warm ring, and nothing moves.
                "@font-face{font-family:OverallInter;src:url("+interFont+") format('woff2');font-weight:100 900;font-display:swap}",
				"@media (prefers-reduced-motion:reduce){"
					+ ".omkt-star,.omkt-star svg,.omkt-star::after{transition:none;animation:none}}",
				".omkt-page{--ui-paper:light-dark(#fff,#1b2331);--ui-soft:light-dark(#eff2f7,#263044);--ui-accent:light-dark(#405ff0,#9ab1ff);--ui-tint:light-dark(#eaf0ff,#2b3d63);--ui-line:light-dark(#dee4ed,#38445a);--ui-ink:light-dark(#172137,#edf1fb);--ui-sub:light-dark(#58667c,#bfcbde);--ui-gap:clamp(14px,1.6vw,24px);font-variant-numeric:tabular-nums}",
				".omkt-page button,.omkt-page select{font-family:inherit}",
				".omkt-header,.omkt-navigation{margin-inline:calc(-1 * var(--ui-gap));padding-inline:var(--ui-gap)}",
				".omkt-header{margin-top:-12px;margin-bottom:-8px!important;padding-top:12px;position:relative}",
				".omkt-pagehead{flex-wrap:wrap!important;padding-bottom:5px}",
				".omkt-pagehead>div:last-child{margin-left:auto;gap:10px!important}",
				".omkt-pagehead button.omkt-btn{border:0!important;font-size:13px!important}",
				".omkt-navigation{padding-block:6px;gap:18px;min-height:50px}",
				".omkt-navigation .omkt-spaceswitch,.omkt-layout{display:flex;align-items:center;flex-shrink:0;gap:3px!important;padding:4px!important;border-radius:10px;background:var(--ui-soft)}",
				".omkt-spaceswitch>span{display:none}",
				".omkt-navigation .omkt-spacep,.omkt-layout button{display:inline-flex;align-items:center;justify-content:center;gap:6px;background:transparent!important;border:0;border-radius:7px!important;padding:0 12px!important;height:32px;font-size:14px!important;font-weight:600!important;color:var(--ui-sub)!important;cursor:pointer}",
				".omkt-navigation .omkt-spacep[aria-selected=true],.omkt-layout button[aria-pressed=true]{background:var(--ui-paper)!important;color:var(--ui-accent)!important;box-shadow:0 1px 4px #15214218}",
				".omkt-navigation>.omkt-tabbar{gap:20px!important}",
				".omkt-navigation .omkt-tab{font-size:15px!important;font-weight:550!important;margin-bottom:0!important;padding:8px 4px 13px!important}",
				".omkt-navigation .omkt-resource-update{order:4;border:1px solid var(--ui-line)!important;background:var(--ui-paper)!important;border-radius:9px!important;padding:0 12px!important;font-size:13px!important}",
				".omkt-navigation>button{font-size:13px!important}",
				".omkt-market-search{display:flex;gap:10px;min-width:0}",
				".omkt-market-search>.omkt-search{flex:1 1 200px;min-width:0!important;background:var(--ui-paper)!important}",
				".omkt-market-search .omkt-select{width:132px!important;height:42px!important;min-width:0!important;max-width:30%;font-size:13px!important;background:var(--ui-paper)!important}",
				".omkt-market-search>button{background:var(--ui-paper)!important;font-size:13px!important;flex-shrink:0}",
				".omkt-market-search kbd{font-size:13px;color:var(--ui-sub);border:1px solid var(--ui-line);padding:0 6px;border-radius:4px;background:var(--ui-soft)}",
				".omkt-layout button{padding:0 9px!important}",
				".omkt-market-categories{gap:5px;flex-wrap:nowrap;overflow:auto;scrollbar-width:thin;margin:0}",
				".omkt-market-categories button{display:inline-flex;align-items:center;font-size:14px!important;white-space:nowrap;gap:5px;min-height:32px}",
				".omkt-market-categories small{font-size:12px;opacity:.85}",
				".omkt-market-categories button[aria-pressed=true]{background:var(--ui-tint)!important;color:var(--ui-accent)!important}",
				".omkt-market-categories select{flex-shrink:0;font-size:13px!important}",
				".omkt-page mark{color:var(--ui-accent);background:var(--ui-tint)}",
				".omkt-grid .omkt-card,.omkt-grid .omkt-skillcard{padding:17px 18px!important;gap:11px!important;min-height:174px!important;box-sizing:border-box;cursor:pointer;border-radius:15px!important;background:var(--ui-paper)!important;transition:border-color .15s,box-shadow .15s;min-width:0}",
				".omkt-grid .omkt-card:hover,.omkt-grid .omkt-skillcard:hover{border-color:#95adfa!important;box-shadow:0 4px 14px #172d6010!important}",
				".omkt-grid .omkt-icon-on svg{fill:currentColor}",
				".omkt-grid .omkt-skillcard>div:first-child{align-items:center!important}",
				".omkt-grid .omkt-foot-source{max-width:25%;text-overflow:ellipsis;overflow:hidden;white-space:nowrap}",
				".omkt-grid .omkt-primary,.omkt-pick-actions .omkt-primary,.omkt-manage{color:var(--ui-accent)!important;background:var(--ui-tint)!important;border:0!important;min-height:31px!important;line-height:1.25!important;padding:5px 11px!important;font-size:13px!important;border-radius:8px!important;cursor:pointer;font-weight:550;white-space:nowrap}",
				".omkt-grid .omkt-primary:not(:disabled):hover,.omkt-pick-actions .omkt-primary:not(:disabled):hover,.omkt-manage{background:#4363ef!important;color:white!important}",
				".omkt-manage[data-warning=true]{color:light-dark(#a14813,#ffc79c)!important;background:light-dark(#fff1e4,#4b3329)!important}",
				".omkt-grid .omkt-card>div:last-child,.omkt-grid .omkt-skillcard>div:last-child{flex-wrap:wrap}",
				".omkt-recommendations{position:relative;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;margin:0 0 16px}",
				".omkt-recommendations>:only-child{grid-column:1/-1}",
				".omkt-recommendations :is(.omkt-featured,.omkt-skillhero){--pick:light-dark(#375bdb,#abc1ff);background:linear-gradient(105deg,light-dark(#edf3ff,#1e2d4f),light-dark(#dce7ff,#2a4071))!important;border:1px solid light-dark(#cddafa,#344771)!important;border-radius:16px!important;position:relative;overflow:hidden;cursor:pointer;min-width:0;padding:16px 22px!important;min-height:156px;gap:6px!important;isolation:isolate}",
				".omkt-recommendations [data-warm=true]{--pick:light-dark(#bc4f1e,#ffb184);background:linear-gradient(105deg,light-dark(#fff3e9,#3e2b29),light-dark(#ffe4d2,#663e30))!important;border-color:light-dark(#ffd7bd,#744939)!important}",
				".omkt-art{position:absolute;right:0;top:0;height:100%;width:48%;pointer-events:none;z-index:-1;display:grid;place-items:center}",
				".omkt-art img{position:absolute;width:100%;height:100%;object-fit:contain;mask-image:linear-gradient(90deg,transparent,#000 20%)}",
				".omkt-art>div{position:absolute;top:40%;left:52%;transform:translate(-50%,-50%) matrix(.95,.42,-.83,.56,0,0)}",
				"[data-warm=true] .omkt-art>div{top:48%;left:53%;transform:translate(-50%,-50%) rotate(11deg)}",
				".omkt-kicker,.omkt-pick-actions{display:flex;align-items:center;gap:6px;font-size:13px;font-weight:600;color:var(--pick)}",
				".omkt-pick{width:57%;display:flex;flex-direction:column;gap:5px;min-width:0;flex:1;align-items:stretch}",
				".omkt-pick [data-omkt=card-title],.omkt-pick>a{font-size:22px!important;color:var(--ui-ink)!important;font-weight:700!important;letter-spacing:-.5px}",
				".omkt-pick-actions{margin-top:auto;gap:14px}",
				".omkt-pick-actions>button:first-child{color:var(--pick);font:inherit;cursor:pointer;border:0;background:transparent;padding:5px 0;white-space:nowrap}",
				".omkt-pick-actions>button:first-child:hover{text-decoration:underline}",
				".omkt-pick-actions .omkt-primary{background:var(--ui-paper)!important;color:var(--pick)!important}",
				".omkt-pick>span{font-size:12px!important;min-width:0}",
				".omkt-cycle{position:absolute;top:50%;left:3px;transform:translateY(-50%);background:var(--ui-paper);color:var(--ui-sub);border:1px solid var(--ui-line);width:22px;height:26px;display:grid;place-content:center;cursor:pointer;border-radius:8px;box-shadow:0 2px 5px #24314d10}",
				".omkt-cycle:last-child{left:auto;right:3px}.omkt-cycle:hover{color:var(--ui-accent)}",
				".omkt-recommendations:has(.omkt-cycle) :is(.omkt-featured,.omkt-skillhero):first-child{padding-left:32px!important}",
				".omkt-facets{display:flex;align-items:center;gap:7px;flex-wrap:wrap;margin:3px 0}",
				".omkt-facets button{font-size:13px;border:1px solid var(--ui-line);border-radius:8px;color:var(--ui-sub);background:var(--ui-paper);padding:6px 11px;cursor:pointer;white-space:nowrap}",
				".omkt-facets button[aria-pressed=true],.omkt-facets button:hover{background:var(--ui-tint);color:var(--ui-accent);border-color:var(--ui-accent)}",
				".omkt-reg-status{width:fit-content;max-width:100%;padding:3px 7px;border-radius:12px;font-size:12px!important;background:var(--ui-soft);white-space:nowrap}",
				".omkt-reg-status[data-state=on]{background:light-dark(#e6f8f0,#143932);color:light-dark(#087450,#76dfb4)!important}",
				".omkt-reg-status:is([data-state=error],[data-state=unhealthy]){background:light-dark(#fff1df,#532d23);color:light-dark(#ac4f16,#ffb483)!important}",
				".omkt-reg-table .omkt-sabout,.omkt-reg-table .omkt-reg-source{font-size:13px!important}",
				".omkt-market-search{flex-wrap:wrap}.omkt-market-search .omkt-market-categories{flex:1 0 100%;max-width:100%;box-sizing:border-box}.omkt-market-search .omkt-market-categories .omkt-select{height:32px!important;max-width:145px;width:auto!important}",
				".omkt-scrim{place-items:stretch end!important;padding:0!important;background:rgba(16,24,40,.37)!important;z-index:100!important}",
				".omkt-scrim [data-sheet]{box-sizing:border-box;width:min(600px,100%)!important;max-width:100%;min-width:0;display:flex!important;flex-direction:column;border-radius:0!important;gap:15px!important;overflow:auto!important;overflow-wrap:anywhere}",
				".omkt-scrim [data-sheet]>*{min-width:0;flex-shrink:0}",
				".omkt-detail-tabs{display:flex;gap:22px;overflow-x:auto;border-bottom:1px solid var(--ui-line)}",
				".omkt-detail-tabs button{white-space:nowrap;background:none;color:var(--ui-sub);border:0;border-bottom:2px solid transparent;padding:10px 0;cursor:pointer;font-size:14px;font-weight:550}",
				".omkt-detail-tabs button[aria-pressed=true]{color:var(--ui-accent);border-color:currentColor}",
				".omkt-sheet-body{display:block!important;flex:1 1 auto!important;min-height:135px;overflow:auto;padding-inline:2px}",
				".omkt-sheet-section:not([hidden]){display:grid;gap:15px;line-height:1.65;font-size:14px;grid-template-columns:minmax(0,1fr)}",
				".omkt-sheet-section p,.omkt-sheet-section h3{margin:0}.omkt-sheet-section a{justify-self:start}",
				".omkt-sheet-section>div>div{min-width:0}.omkt-sheet-actions{justify-content:flex-end;position:sticky;bottom:0;background:var(--ui-paper)}",
				".omkt-detail-tabs button:focus-visible,.omkt-market-categories button:focus-visible{outline-offset:-2px!important}",
				"@container(min-width:720px){.omkt-page .omkt-grid[data-layout=list]{grid-template-columns:1fr!important;gap:8px!important}.omkt-grid[data-layout=list] :is(.omkt-card,.omkt-skillcard){display:grid!important;grid-template-columns:minmax(0,1fr) minmax(0,1.4fr) minmax(218px,1.1fr);align-items:center;min-height:84px!important;padding:12px 16px!important}.omkt-grid[data-layout=list] :is(.omkt-card,.omkt-skillcard)>:last-child{margin-top:0!important}.omkt-grid[data-layout=list] .omkt-foot-source{display:none}}",
				"@container(max-width:940px){.omkt-navigation{gap:8px}.omkt-navigation>.omkt-tabbar{gap:9px!important}.omkt-navigation .omkt-spacep{padding-inline:7px!important}.omkt-market-search>.omkt-select{width:116px!important}.omkt-market-search>.omkt-search{flex-basis:155px}.omkt-market-categories button{font-size:13px!important;padding-inline:7px!important}.omkt-market-categories{gap:2px}.omkt-art>div{scale:.75;transform-origin:0 0}.omkt-pick{width:62%}.omkt-pick-actions{gap:8px}.omkt-pick [data-omkt=card-title],.omkt-pick>a{font-size:18px!important}}",
				"@container(max-width:800px){.omkt-navigation{display:flex;flex-wrap:wrap;gap:4px 10px}.omkt-navigation>.omkt-tabbar{order:5;width:100%;flex-basis:100%;gap:20px!important}.omkt-navigation>.omkt-spaceswitch{margin-right:auto}.omkt-navigation .omkt-tab{padding:5px 4px 10px!important}.omkt-pagehead{flex-wrap:wrap!important}.omkt-market-search>.omkt-search{flex:1 0 100%;box-sizing:border-box}.omkt-market-search{gap:7px}.omkt-market-search>.omkt-select{flex:1}.omkt-navigation>button{font-size:12px!important}.omkt-recommendations{gap:10px}}",
				"@container(max-width:719px){.omkt-grid[data-layout=list] :is(.omkt-card,.omkt-skillcard){min-height:0!important;padding:10px!important;gap:6px!important}.omkt-grid[data-layout=list] :is(.omkt-card,.omkt-skillcard)>:nth-child(2){display:none}.omkt-skill-tools{position:static!important}.omkt-skill-tools,.omkt-market-search{max-width:100%}.omkt-tabbody[data-omkt=market]>[data-omkt=scroller]{flex:none!important;overflow:visible!important}.omkt-market-search .omkt-market-categories .omkt-select{max-width:138px}.omkt-facets{flex-wrap:nowrap;overflow:auto}.omkt-grid .omkt-foot-source{max-width:22%}}",
				"@container(max-width:520px){.omkt-navigation .omkt-spacep svg,.omkt-navigation>button svg{display:none}.omkt-navigation .omkt-spacep{font-size:12px!important;padding:0 5px!important}.omkt-market-search>.omkt-select{max-width:100%;flex:1 0 43%;height:35px!important}.omkt-layout{margin-left:auto}.omkt-pagehead>div:first-child strong{font-size:17px!important}.omkt-pagehead>div:last-child{gap:4px!important}.omkt-pick-actions{flex-wrap:wrap}.omkt-detail-tabs{gap:15px}.omkt-grid .omkt-foot-source{display:none}.omkt-pagehead{gap:4px!important}.omkt-tabbody:has(.omkt-skill-browser)>.omkt-skill-browser{min-height:360px!important}}",
				"",
				".omkt-page .omkt-collection{display:flex;align-items:center;gap:4px;white-space:nowrap;font-size:12px;min-width:0}",
				".omkt-collection a{overflow:hidden;text-overflow:ellipsis;color:var(--ui-accent)}",
				".omkt-sheet-section .omkt-facts{grid-template-columns:repeat(auto-fit,minmax(min(220px,100%),1fr));gap:0 22px!important;font-size:14px!important}",
				".omkt-facts>div,.omkt-sheet-section>div:has(>span:first-child+span:last-child){padding:13px 0;justify-content:space-between;border-bottom:1px solid var(--ui-line)}",
				".omkt-facts>div>span:last-child,.omkt-sheet-section>div>span:last-child{text-align:right;overflow-wrap:anywhere}",
				".omkt-sheet-section [style*=\"display: grid\"]{min-width:0}",
				".omkt-sheet-section code{white-space:pre-wrap;overflow-wrap:anywhere}",
				"",
				".omkt-summary{min-height:22px!important;margin:0!important;gap:4px 10px!important}",
				".omkt-summary h2{position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden}",
				".omkt-summary p,.omkt-summary button{font-size:13px!important}",
				".omkt-summary button{padding-block:2px!important}",
				".omkt-summary>div:last-child{margin-left:auto}",
				".omkt-page .omkt-tabbody{overflow-y:auto!important}",
				".omkt-tabbody>[data-omkt=scroller]{min-height:min(210px,40vh)!important}",
				".omkt-callsummary button{background:transparent;cursor:pointer;color:inherit;border:none;font:inherit;text-align:left}",
				".omkt-callsummary button:hover,.omkt-callsummary button[aria-pressed=true]{background:var(--ui-tint);color:var(--ui-accent)}",
				".omkt-callsummary button:focus-visible{outline-offset:-3px}",
				"@container(max-width:820px){.omkt-page .omkt-callstat{flex:1 1 50%!important;box-sizing:border-box;min-width:0!important;padding:9px 14px!important}.omkt-callstat strong{font-size:22px!important}.omkt-page .omkt-callsummary{flex-shrink:0}.omkt-recommendations :is(.omkt-featured,.omkt-skillhero){padding:12px 14px!important;min-height:136px}.omkt-pick-actions{flex-wrap:wrap;gap:5px}.omkt-art{width:42%}.omkt-art>div{scale:.6}.omkt-grid .omkt-card,.omkt-grid .omkt-skillcard{padding:14px!important;gap:9px!important;min-height:156px!important}}",
				"@container(max-width:619px){.omkt-recommendations{grid-template-columns:1fr;gap:8px;margin-bottom:10px}.omkt-cycle{top:25%}.omkt-recommendations :is(.omkt-featured,.omkt-skillhero){min-height:116px;padding-block:8px!important}.omkt-pick{gap:2px}.omkt-pick-actions>button:first-child{font-size:12px}.omkt-market-search>button{height:35px!important}.omkt-layout button{height:27px}.omkt-tabbody[data-omkt=market]{gap:8px!important}.omkt-summary>div:last-child{gap:5px!important}}",
				"",
				".omkt-page{--ui-soft:light-dark(#f3f5f9,#243043);--ui-ink:light-dark(#161f32,#f1f4fb);--ui-sub:light-dark(#697487,#9aa8bb);--ui-text:light-dark(#49556a,#c2ccdd);--ui-accent:light-dark(#3f61f4,#8ba5ff);--ui-line:light-dark(#e1e6ef,#313e52);color:var(--ui-ink)!important;-webkit-font-smoothing:antialiased}",
				".omkt-page :is(select,button,input){font-family:inherit}",
				".omkt-pagehead{min-height:50px;align-items:center!important}",
				".omkt-pagehead>div:first-child strong{letter-spacing:-.55px;color:var(--ui-ink)}",
				".omkt-pagehead>div:first-child>span[title],.omkt-tab small{font-size:12px!important;font-weight:500;color:var(--ui-sub)!important;background:var(--ui-soft);padding:2px 7px;border-radius:6px}",
				".omkt-pagehead>div:last-child>span:first-child{font-size:13px!important;color:var(--ui-text)!important;border-right:1px solid var(--ui-line);padding-right:17px}",
				".omkt-pagehead>div:last-child>span:first-child span{box-shadow:0 0 0 4px #20ba7d13}",
				".omkt-pagehead .omkt-btn{background:transparent!important;color:var(--ui-text)!important}",
				".omkt-navigation>.omkt-tabbar{gap:24px!important}",
				".omkt-navigation .omkt-tab{display:inline-flex;align-items:center;gap:7px;border-bottom:0!important;position:relative;font-weight:500!important;padding:8px 0!important}",
				".omkt-tab[aria-selected=true]:after{content:\"\";position:absolute;inset:auto 0 -6px;height:3px;border-radius:3px;background:var(--ui-accent)}",
				".omkt-navigation .omkt-tab[aria-selected=true]{font-weight:650!important;color:var(--ui-accent)!important}",
				".omkt-navigation .omkt-spaceswitch{margin-right:20px;position:relative}",
				".omkt-navigation .omkt-spaceswitch:after{content:\"\";height:18px;width:1px;background:var(--ui-line);position:absolute;right:-20px}",
				".omkt-issues{color:light-dark(#af5109,#ffb076);background:light-dark(#fff1e4,#5e3424);font-size:12px;padding:2px 6px;border-radius:6px}",
				".omkt-tabbody[data-omkt=market]{padding-top:12px}",
				".omkt-page .omkt-market-search{gap:12px}",
				".omkt-market-search .omkt-search{box-shadow:none!important;padding-inline:14px 8px!important;border:1px solid var(--ui-line)!important;border-radius:9px!important}",
				".omkt-market-search .omkt-search input{font-size:14px;color:var(--ui-ink)}",
				".omkt-market-search .omkt-refresh{display:grid;place-items:center;width:25px;padding:3px!important;color:var(--ui-sub)!important}",
				".omkt-market-search .omkt-refresh svg{width:15px}",
				".omkt-page .omkt-market-search>.omkt-select,.omkt-page .omkt-market-search>button{border:1px solid var(--ui-line)!important;border-radius:9px!important;box-shadow:none!important;font-size:14px!important}",
				".omkt-page .omkt-market-search>.omkt-select:first-of-type{width:150px!important}",
				".omkt-market-search>.omkt-select{padding-inline:11px!important}",
				".omkt-page .omkt-market-categories{margin:1px 0 3px;gap:7px;scrollbar-width:thin}",
				".omkt-market-categories button{padding:0 12px!important;font-weight:500;line-height:1.5}",
				".omkt-market-categories button[aria-pressed=true]{font-weight:650}",
				".omkt-market-categories .omkt-sort-icon{margin-left:auto;color:var(--ui-text)}",
				".omkt-page .omkt-market-categories .omkt-select{border:none!important;background:transparent!important;color:var(--ui-text);box-shadow:none!important;padding:0 4px!important;font-size:13px!important}",
				".omkt-mark{display:inline-grid;place-items:center;flex-shrink:0;border-radius:25%;box-shadow:inset 0 0 0 1px #142b5c0d}",
				".omkt-cover{position:absolute;right:0;top:0;height:100%;max-width:54%;object-fit:cover;z-index:-1;mask-image:linear-gradient(to right,transparent,black 23%);transition:transform .35s ease}",
				".omkt-featured:hover .omkt-cover{transform:scale(1.05)}",
				".omkt-recommendations .omkt-featured{padding:19px 23px 18px!important;min-height:157px;gap:8px!important}",
				".omkt-featured .omkt-pick{gap:6px;width:58%}",
				".omkt-featured .omkt-pick [data-omkt=card-title]{font-size:24px!important;line-height:1.2!important;letter-spacing:-.75px}",
				".omkt-featured .omkt-pick>p{font-size:13px!important;opacity:.8;margin:0;font-weight:400;text-overflow:ellipsis}",
				".omkt-featured .omkt-pick-actions button{display:inline-flex;align-items:center;gap:6px;padding:0}",
				".omkt-cycle{border-radius:50%;height:26px;width:26px}",
				".omkt-recommendations:has(.omkt-cycle) .omkt-featured:first-child{padding-left:23px!important}",
				".omkt-grid .omkt-card{position:relative;padding:19px 20px 17px!important;gap:12px!important;border-color:var(--ui-line)!important;box-shadow:0 2px 4px #18285a04,0 1px 2px #14245203!important}",
				".omkt-grid .omkt-card:hover{border-color:#aabefb!important;box-shadow:0 6px 20px #132b6d0b!important}",
				".omkt-open-card{position:absolute;inset:0;cursor:pointer;border:0;background:none;border-radius:inherit;width:100%;padding:0}",
				".omkt-card .omkt-open-card:focus-visible{outline:3px solid var(--ui-accent);outline-offset:-3px}",
				".omkt-grid .omkt-card :is(a,button:not(.omkt-open-card),[data-omkt=card-cta],.omkt-rating){position:relative;z-index:1}",
				".omkt-grid .omkt-card [data-omkt=card-title]{font-size:16px!important;font-weight:660!important;color:var(--ui-ink)!important;letter-spacing:-.32px}",
				".omkt-grid .omkt-card [data-omkt=desc]{font-size:14px!important;line-height:1.65!important;color:var(--ui-text)!important}",
				".omkt-grid .omkt-card .omkt-icon{color:var(--ui-sub)}",
				".omkt-grid .omkt-card .omkt-primary,.omkt-grid .omkt-manage{display:inline-flex!important;align-items:center;gap:4px;box-shadow:none!important}",
				".omkt-grid .omkt-card>div:last-child{gap:12px!important}",
				".omkt-grid .omkt-card>div:last-child>span:first-child{background:var(--ui-soft)!important;color:var(--ui-sub)!important;border-radius:6px!important;padding:3px 8px!important}",
				".omkt-rating{display:inline-flex;align-items:center;gap:5px;font-size:12.5px;color:var(--ui-sub);font-weight:500}",
				".omkt-rating svg{color:#f6b844}",
				".omkt-visually-hidden{position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden}",
				".omkt-page .omkt-pager{display:grid!important;grid-template-columns:1fr auto 1fr;align-items:center}",
				".omkt-pager>select{order:3;justify-self:end;font-size:13px;height:32px!important}",
				".omkt-pager>span{margin:0!important}",
				".omkt-pager>span+span{display:none}",
				".omkt-page-buttons{display:flex;align-items:center;gap:7px}",
				".omkt-page-buttons button{width:auto;min-width:32px;height:32px;display:grid;place-items:center;background:none;border:0;color:var(--ui-ink);border-radius:8px;cursor:pointer}",
				".omkt-page-buttons button[aria-current=page]{background:var(--ui-accent);color:var(--ui-paper)}",
				".omkt-page-buttons button:disabled{opacity:.35;cursor:default}",
				".omkt-page-buttons button:enabled:hover:not([aria-current=page]){background:var(--ui-tint)}",
				"@container(max-width:940px){.omkt-page .omkt-market-categories button{padding-inline:6px!important}.omkt-navigation .omkt-spaceswitch{margin-right:0}.omkt-navigation .omkt-spaceswitch:after{display:none}.omkt-page .omkt-market-search{gap:7px}.omkt-navigation>.omkt-tabbar{gap:10px!important}.omkt-featured .omkt-pick [data-omkt=card-title]{font-size:20px!important}.omkt-issues{font-size:11px}.omkt-grid .omkt-card{padding:15px 16px!important}}",
				"@container(max-width:800px){.omkt-tab[aria-selected=true]:after{bottom:-6px}.omkt-page .omkt-pager{display:flex!important;justify-content:space-between;flex-wrap:wrap!important}.omkt-page-buttons{gap:1px}.omkt-page-buttons button{min-width:28px}.omkt-navigation>.omkt-tabbar{gap:22px!important}.omkt-recommendations .omkt-featured{padding:14px 18px!important;min-height:133px}.omkt-tabbody[data-omkt=market]{padding-top:4px}}",
				"@container(max-width:520px){.omkt-issues{font-size:0;display:block;width:7px;height:7px;padding:0;border-radius:50%;background:#dd7100}.omkt-pagehead>div:last-child>span:first-child{padding-right:8px}.omkt-pagehead>div:first-child>span[title]{display:none}.omkt-pager>span:first-of-type{font-size:12px!important}.omkt-pagehead{min-height:0}}",
				"",
				".omkt-navigation .omkt-tab[aria-selected=true]::after{bottom:-7px!important}",
				".omkt-page .omkt-navigation{overflow-y:hidden}",
				".omkt-grid .omkt-card [data-omkt=desc]{height:3.3em!important}",
				".omkt-grid .omkt-card [data-omkt=card-verified]{width:18px;height:18px}",
				".omkt-recommendations .omkt-cycle{left:1px;width:22px;height:22px}",
				".omkt-recommendations .omkt-cycle:last-child{right:1px;left:auto}",
				".omkt-page .omkt-grid .omkt-card>div:last-child>span[hidden]{display:none!important}",
				".omkt-page .omkt-pager .omkt-select{width:auto!important}",
				".omkt-page .omkt-market-search .omkt-market-categories{min-width:0}",
				"@container(max-width:800px){.omkt-navigation .omkt-spaceswitch{margin-right:auto}.omkt-navigation .omkt-tab[aria-selected=true]::after{bottom:-4px!important}.omkt-featured .omkt-pick>p{font-size:12px!important}.omkt-recommendations .omkt-cycle{width:18px;height:18px}}",
				".omkt-recent,.omkt-category,.omkt-version,.omkt-reg-source{min-width:0;white-space:nowrap;text-overflow:ellipsis;overflow:hidden;color:var(--ui-text);font-size:13px!important;font-variant-numeric:tabular-nums}",
                ".omkt-reg-head span{color:inherit}.omkt-skill-controls .omkt-root-options{display:none!important}.omkt-callsummary{flex-shrink:0}.omkt-callstat{box-sizing:border-box;min-width:0;text-align:left}.omkt-callstat:last-child{border-right:none!important}",
                "@container(max-width:950px){.omkt-skill-controls .omkt-root-options{display:block!important}.omkt-skill-controls .omkt-root-buttons{display:none!important}}",
                "@container omkt-panel (max-height:900px){.omkt-header{padding-top:12px}.omkt-pagehead{min-height:48px}.omkt-navigation{padding-block:5px;min-height:54px}.omkt-tabbody[data-omkt=market],.omkt-skill-browser{padding-top:12px}.omkt-skill-tools{padding-bottom:12px}.omkt-page .omkt-market-search{row-gap:12px}.omkt-page .omkt-market-categories{margin:0}.omkt-recommendations{margin-bottom:14px}.omkt-grid[data-layout=grid]{gap:14px!important}}",
                "@container omkt-panel (max-height:900px) and (min-width:620px){.omkt-recommendations :is(.omkt-featured,.omkt-skillhero){min-height:138px;padding-block:11px!important;gap:4px!important;box-sizing:border-box}.omkt-recommendations .omkt-pick{gap:3px}.omkt-grid[data-layout=grid] :is(.omkt-card,.omkt-skillcard){padding:13px 16px!important;gap:8px!important;min-height:164px!important}.omkt-grid[data-layout=grid] .omkt-card [data-omkt=desc]{line-height:1.5!important;height:3em!important}}",
			].join("\n");
			document.head.appendChild(el);
		}

		/**
		 * One big number + small label, for the GitHub stat row.
		 *
		 * `raw` renders the value verbatim — the licence is a word, and
		 * "MIT → 1" out of `compact()` would be a lie about a legal term.
		 * `title` carries the caveat a two-word label cannot: GitHub's own
		 * field names are not what the words "Issue" and "Watch" suggest.
		 */
		function ghStat(label, value, raw, title) {
			return createElement("span", { style: styles.ghStat, title }, [
				createElement("b", { key: "n", style: styles.ghStatNum }, raw ? String(value) : compact(value)),
				createElement("span", { key: "l", style: styles.ghStatLab }, label),
			]);
		}

		/**
		 * Catalogue text as prose. The registries publish markdown, and these
		 * two views are not markdown renderers: `[Brave Search API
		 * dashboard](https://…)` used to reach a card verbatim, where the URL
		 * says nothing a reader needs and the link syntax reads as noise. The
		 * label is what the sentence was about, so the label is what stays.
		 *
		 * Line breaks are preserved — the detail panel shows the upstream's own
		 * paragraphing (`whiteSpace: pre-wrap`), and the card flattens what it
		 * clamps. A bare URL is left in place; it is the sentence's citation,
		 * and both views break it (see `overflowWrap` below).
		 */
		function plainText(text) {
			return String(text ?? "")
				// [label](url) -> label, tolerating a URL that contains spaces.
				.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
				// <https://…> autolinks -> the URL itself.
				.replace(/<((?:https?|mailto):[^>]*)>/g, "$1")
				// Bold and inline-code markers. Single `*`/`_` are left alone:
				// they are emphasis in markdown but a literal in identifiers
				// like `snake_case`, and guessing wrong mangles the name.
				.replace(/\*\*|__|`/g, "");
		}

			/**
			 * The card's preview strip: the repository's own pictures.
			 *
			 * v4 puts a carousel under the description, and the plugin market
			 * fills that slot with screenshots. No MCP catalogue publishes one,
			 * so the strip shows what the repo itself offers — README
			 * screenshots first, GitHub's generated social card when the README
			 * has none. Horizontal scroll at each image's own aspect ratio,
			 * never auto-advancing: a screenshot is something you choose to
			 * look at, not something that changes while you read.
			 *
			 * A repo with neither renders nothing at all. No placeholder, no
			 * invented graphic — an empty slot is honest and a fake one is not.
			 */
			function MediaStrip({ media, height = 166 }) {
				const strip = useRef(null);
				const [progress, setProgress] = useState(0);
				const slides = media?.images?.length
					? media.images
					: media?.og
						? [{ url: media.og, alt: "GitHub 仓库预览图" }]
						: [];
				if (!slides.length) return null;
				const scrollBy = (dir) => {
					const node = strip.current;
					if (node) node.scrollBy({ left: dir * node.clientWidth * 0.8, behavior: "smooth" });
				};
				// v4 draws a 3px progress bar under every carousel. It is the only
				// thing that tells you the strip scrolls at all once the
				// scrollbar is hidden, so it tracks the real scroll offset.
				const onScroll = (event) => {
					const node = event.currentTarget;
					const max = node.scrollWidth - node.clientWidth;
					setProgress(max > 0 ? Math.min(1, Math.max(0, node.scrollLeft / max)) : 0);
				};
				const thumb = Math.max(Math.round(100 / slides.length), 18);
				return createElement("div", { key: "media", style: styles.mediaBlock }, [
					createElement("div", { key: "row", style: styles.mediaRow }, [
						slides.length > 1
							? createElement("button", {
								key: "prev", type: "button", className: "omkt-media-nav", style: { ...styles.mediaNav, left: 4 },
								title: "上一张", "aria-label": "上一张",
								onClick: (e) => { e.stopPropagation(); scrollBy(-1); },
							}, "‹")
							: null,
						createElement("div", {
							key: "strip", ref: strip, className: "omkt-media", style: { ...styles.mediaStrip, height },
							onClick: (e) => e.stopPropagation(),
							onScroll,
						}, slides.map((slide, i) => createElement(MediaSlide, {
							key: slide.url, slide, height, index: i,
						}))),
						slides.length > 1
							? createElement("button", {
								key: "next", type: "button", className: "omkt-media-nav", style: { ...styles.mediaNav, right: 4 },
								title: "下一张", "aria-label": "下一张",
								onClick: (e) => { e.stopPropagation(); scrollBy(1); },
							}, "›")
							: null,
					].filter(Boolean)),
					slides.length > 1
						? createElement("div", { key: "bar", style: styles.mediaBar },
							createElement("i", {
								style: {
									...styles.mediaBarThumb,
									width: `${thumb}%`,
									transform: `translateX(${Math.round(progress * (100 - thumb) / thumb * 100)}%)`,
								},
							}))
						: null,
				].filter(Boolean));
			}

			/**
			 * One picture in the strip.
			 *
			 * The image is fetched through a resize proxy first (the same one
			 * the plugin market uses) because README images are routinely
			 * several megabytes, and falls back to the original URL when the
			 * proxy is unreachable. A slide that fails on both is removed from
			 * the strip rather than left as a broken frame.
			 */
			function MediaSlide({ slide, height, index }) {
				const [src, setSrc] = useState(() => thumbUrl(slide.url, Math.round(height * 2)));
				const [failed, setFailed] = useState(false);
				const [box, setBox] = useState(null);
				if (failed) return null;
				return createElement("span", {
					className: "omkt-media-slide", title: slide.alt || undefined,
					style: {
						...styles.mediaSlide,
						height,
						width: box ? Math.round(height * box) : Math.round(height * 1.6),
					},
				}, createElement("img", {
					src, alt: slide.alt || "仓库预览图", loading: index < 3 ? "eager" : "lazy", decoding: "async",
					style: styles.mediaImg,
					onLoad: (e) => {
						const img = e.currentTarget;
						if (img.naturalWidth && img.naturalHeight) setBox(img.naturalWidth / img.naturalHeight);
					},
					onError: () => {
						// The proxy failed once; the original URL may still answer.
						if (src !== slide.url) setSrc(slide.url);
						else setFailed(true);
					},
				}));
			}

			/** The plugin market's resize proxy: same host, same parameters. */
			function thumbUrl(url, h = 260) {
				return `https://images.weserv.nl/?url=${encodeURIComponent(String(url).replace(/^https?:\/\//, ''))}&h=${h}&fit=inside&we=1`;
			}

		/**
		 * One marketplace entry, rendered as a dsh-market-style card (v4).
		 *
		 * The whole card is the detail entry point, and the NAME is the front
		 * door: a real anchor that navigates to the repository / upstream site /
		 * registry listing, in that order. The body is a `div role=button`
		 * rather than a `<button>` because HTML forbids interactive content
		 * inside a button — that nesting is what once made the card's links
		 * race its click handler and "not go anywhere".
		 */
		// The identity an install runs under: the same key the market card is keyed by.
// Two sources can list the same title, so the key carries both.
function itemKeyOf(item) {
	return `${item?.source ?? ""}:${item?.id ?? item?.title ?? ""}`;
}

        const recommendationArt = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 280 176"><defs>
<filter id="shadow" x="-80%" y="-80%" width="280%" height="280%"><feDropShadow dx="0" dy="8" stdDeviation="8" flood-color="#243074" flood-opacity=".2"/></filter>
<linearGradient id="w" x2="50%" y2="100%"><stop stop-color="#fff"/><stop offset="1" stop-color="#f1f5ff"/></linearGradient>
<linearGradient id="u" x2="80%" y2="100%"><stop stop-color="white" stop-opacity=".95"/><stop offset="1" stop-color="white" stop-opacity=".38"/></linearGradient>
<linearGradient id="b" x2="100%" y2="80%"><stop stop-color="#87afff"/><stop offset="1" stop-color="#385bfe"/></linearGradient>
<linearGradient id="v" x2="80%" y2="100%"><stop stop-color="#9aa6ff"/><stop offset="1" stop-color="#7278f8"/></linearGradient>
<pattern id="grid" width="52" height="28" patternUnits="userSpaceOnUse"><path d="M0 0 52 28M0 28 52 0" fill="none" stroke="#6689ea" stroke-width=".65" opacity=".34"/></pattern>
<pattern id="dots" width="13" height="13" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r=".95" fill="#c38266" opacity=".38"/></pattern></defs><rect width="280" height="176" fill="url(#grid)"/>
<path d="M-10 116 148 30 250 85 107 163M27 45 206 143 290 98" fill="none" stroke="white" stroke-width="1.4"/>
<g fill="#7694ff" stroke="white" stroke-width="2"><circle cx="44" cy="87" r="4"/><circle cx="86" cy="53" r="4"/><circle cx="251" cy="85" r="4"/><circle cx="207" cy="143" r="4"/><circle cx="90" cy="143" r="4"/></g>
<g filter="url(#shadow)"><g transform="translate(145 116) matrix(.83 .43 -.83 .43 0 0)"><rect x="-55" y="-55" width="110" height="110" rx="23" fill="#8aaaf6" transform="translate(4 4)"/><rect x="-55" y="-55" width="110" height="110" rx="23" fill="#a8c2ff" stroke="white" stroke-opacity=".9" stroke-width="1.5"/></g><g transform="translate(145 98) matrix(.83 .43 -.83 .43 0 0)"><rect x="-55" y="-55" width="110" height="110" rx="23" fill="#3d59ec" transform="translate(8 8)"/><rect x="-55" y="-55" width="110" height="110" rx="23" fill="url(#b)" stroke="white" stroke-opacity=".9" stroke-width="1.5"/></g><g transform="translate(145 72) matrix(.83 .43 -.83 .43 0 0)"><rect x="-55" y="-55" width="110" height="110" rx="23" fill="#c7d7fd" transform="translate(8 8)"/><rect x="-55" y="-55" width="110" height="110" rx="23" fill="url(#w)" stroke="white" stroke-opacity=".9" stroke-width="1.5"/></g>
</g>
<g transform="translate(57 63) rotate(-12)" filter="url(#shadow)"><rect x="-18" y="-18" width="36" height="36" rx="10" fill="url(#w)" stroke="#fff"/><path d="M-5 -7V5M-5 0Q6 0 6-6" fill="none" stroke="#4868ec" stroke-width="2"/><g fill="white" stroke="#4868ec" stroke-width="2"><circle cx="-5" cy="7" r="2.6"/><circle cx="-5" cy="-8" r="2.6"/><circle cx="6" cy="-7" r="2.6"/></g></g>
<g transform="translate(219 43) rotate(14)" filter="url(#shadow)"><rect x="-16" y="-16" width="32" height="32" rx="9" fill="url(#b)" stroke="#fff"/><path d="M-5 -5 -10 0 -5 5 M5 -5 10 0 5 5 M2 -8 -2 8" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></g></svg>`,
`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 280 176"><defs>
<filter id="shadow" x="-80%" y="-80%" width="280%" height="280%"><feDropShadow dx="0" dy="8" stdDeviation="8" flood-color="#243074" flood-opacity=".2"/></filter>
<linearGradient id="w" x2="50%" y2="100%"><stop stop-color="#fff"/><stop offset="1" stop-color="#f1f5ff"/></linearGradient>
<linearGradient id="u" x2="80%" y2="100%"><stop stop-color="white" stop-opacity=".95"/><stop offset="1" stop-color="white" stop-opacity=".38"/></linearGradient>
<linearGradient id="b" x2="100%" y2="80%"><stop stop-color="#87afff"/><stop offset="1" stop-color="#385bfe"/></linearGradient>
<linearGradient id="v" x2="80%" y2="100%"><stop stop-color="#9aa6ff"/><stop offset="1" stop-color="#7278f8"/></linearGradient>
<pattern id="grid" width="52" height="28" patternUnits="userSpaceOnUse"><path d="M0 0 52 28M0 28 52 0" fill="none" stroke="#6689ea" stroke-width=".65" opacity=".34"/></pattern>
<pattern id="dots" width="13" height="13" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r=".95" fill="#c38266" opacity=".38"/></pattern></defs><rect width="280" height="176" fill="url(#dots)"/>
<path d="M-4 116C90 160 58 7 138 50S238 174 293 43" stroke="#fb8761" stroke-width="1.7" fill="none"/>
<path d="m8 37 68 34-17 34-68-34z" fill="#ffd88e" opacity=".5"/><circle cx="236" cy="36" r="17" fill="#ff9f78" opacity=".43"/>
<g transform="translate(148 85) rotate(11)" filter="url(#shadow)">
<rect x="-52" y="-52" width="108" height="108" rx="24" fill="#ecb8a4"/>
<rect x="-54" y="-56" width="108" height="108" rx="24" fill="url(#w)" stroke="#fff" stroke-width="2"/>
</g>
<g transform="translate(148 85) rotate(11)" fill="white" stroke="#fe7b52" stroke-width="1.6"><rect x="-62" y="-64" width="124" height="124" fill="none"/><rect x="-65.5" y="-67.5" width="7" height="7"/><rect x="58.5" y="-67.5" width="7" height="7"/><rect x="-65.5" y="56.5" width="7" height="7"/><rect x="58.5" y="56.5" width="7" height="7"/></g>
<path d="M198 103 238 119 219 124 212 144Z" fill="#fa7444" stroke="white" stroke-width="3.5" stroke-linejoin="round" filter="url(#shadow)"/>
<path d="m52 41 22 8-9 4-4 10Z" fill="#9c73fa" stroke="white" stroke-width="2" stroke-linejoin="round"/></svg>`].map(svg => "data:image/svg+xml," + encodeURIComponent(svg));
        function RecommendationArt({ warm, children }) {
            return createElement("div", {className:"omkt-art", "aria-hidden":true}, [
                createElement("img",{ key:"back", src:recommendationArt[Number(warm)], alt:"" }),
                createElement("div",{ key:"logo" },children)
            ]);
        }
        function cardClick(event, open) {
            if (!event.target.closest("button,a,[role=button],summary")) open();
        }
function MarketCard({ item, stats, busy, installing, rank, usageSort, onInstall, onOpen, onToggleFavorite, featured, reason, warm, query, management, entry }) {
            const repo = repoKeyOf(item);
            const enriched = repo ? stats?.[repo] : null;
            const titleText = entry?.[1] || item.title;
            const author = entry && item.source!=="docker-catalog" ? entry[2] : enriched?.author || item.author;
            const summary = entry?.[3] || plainText(item.description || enriched?.description || "来源未提供描述");
            const stars = starCountOf(item, stats);
            const group = item.group && item.group !== "__none__" ? item.group : item.category || "未分类";
            const href = [item.repository, enriched?.homepage, item.homepage].find(publicPageUrl) || (item.source === "smithery" && item.qualifiedName ? `https://smithery.ai/servers/${item.qualifiedName}` : null);
            const command = String(item.install?.command ?? "");
            const runner = /npx/i.test(command) ? "npx" : /uvx/i.test(command) ? "uvx" : /docker/i.test(command) ? "docker" : "本地命令";
            const method = !item.install ? item.installable ? "可一键安装" : "需手动配置" : item.install.transport === "stdio" ? `stdio · ${runner}` : item.install.deferred ? "远程 · 装时取端点" : "远程 · 免安装";
            const source = SOURCE_LABELS[`catalog:${item.source}`] ?? item.source;
            const metric = typeof item.installs === "number" ? `${compact(item.installs)} ${item.installsLabel || "次使用"}` : typeof stars === "number" ? `★ ${compact(stars)}` : item.localInstalls > 0 ? `${item.localInstalls} 次本机安装` : "";
            const info = [source, method, item.statsAt ? `来源统计时间 ${new Date(item.statsAt).toLocaleString()}` : "", enriched?.fetchedAt ? `仓库统计时间 ${new Date(enriched.fetchedAt).toLocaleString()}` : "", enriched?.stale ? "仓库统计更新失败，保留旧值" : "", item.statsStale ? "来源读取失败，保留旧统计" : "", typeof stars === "number" ? `GitHub Star ${stars}` : "", item.localInstalls > 0 ? `从本市场安装过 ${item.localInstalls} 次` : ""].filter(Boolean).join(" · ");
            const open = () => onOpen(item);
            const action = management ? createElement("button", {key:"manage", type:"button", className:"omkt-manage", disabled:busy || management.busy, onClick:management.run, "data-warning":management.warning},createElement(UiIcon,{name:management.warning?"warning":"update",size:14}),management.label) : item.installed ? createElement("span", { key: "installed", style: { ...styles.sourceMiniBtn, display: "inline-flex", gap: 4, alignItems: "center", color: T.text, background: T.cardBg, cursor: "default" } }, createElement(UiIcon,{name:"check",size:14}),"已安装")
                : item.installable ? createElement("button", { key: "install", type: "button", className: "omkt-primary", style: styles.smallPrimary, disabled: busy || installing, onClick: () => onInstall(item) }, createElement(UiIcon,{name:"add",size:14}), installing ? "安装中…" : item.deprecated ? "仍要安装" : "安装")
                    : createElement("button", { key: "manual", type: "button", style: { ...styles.textBtn, fontSize: 13, padding: 0 }, onClick: open }, "需手动配置");
            const title = createElement("div", { key: "title", style: styles.cardHead }, [
                href ? createElement("a", { key: "name", href, target: "_blank", rel: "noreferrer", className: "omkt-title", "data-omkt": "card-title", style: featured ? { ...styles.cardName, fontSize: 20 } : styles.cardName, title: item.title, onClick: event => { event.stopPropagation(); openExternal(event, href); } }, highlighted(titleText, query))
                    : createElement("span", { key: "name", "data-omkt": "card-title", style: featured ? { ...styles.cardName, fontSize: 20 } : styles.cardName, title: item.title }, highlighted(titleText, query)),
                item.verified && !featured ? createElement("span", { key: "verified", "data-omkt": "card-verified", title:"已认证", "aria-label":"已认证", style:{display:"inline-flex",flexShrink:0} }, createElement(UiIcon,{name:"verified",size:18})) : null,
                item.deprecated ? createElement("span", { key: "deprecated", style: styles.deprecated, title: item.statusMessage }, "已废弃") : null,
            ]);
            return createElement("article", { onClick:event=>cardClick(event,open), "data-warm": Boolean(warm), className: featured ? "omkt-card omkt-featured" : "omkt-card", style: featured ? { ...styles.smHero, boxSizing: "border-box" } : styles.card, title: `${item.title}${author ? ` · ${author}` : ""}` }, featured ? [
                entry && ((entry[0]==="Github" && !warm) || (entry[0]==="Figma" && warm))
                    ? createElement("img",{key:"cover",className:"omkt-cover",alt:"",src:coverArt[Number(warm)]})
                    : createElement(RecommendationArt, {key:"art", warm:!!warm},createElement(ProductIcon, {item, size:56, repositoryAvatar:enriched?.avatar})),
                createElement("div", {key:"featured",className:"omkt-kicker",title:reason}, createElement(UiIcon,{name:warm?"hot":"sparkle",size:15}), reason ? "为你推荐" : entry ? "编辑精选" : "热门推荐"),
                createElement("div", {key:"body",className:"omkt-pick"}, [
                    title,
                    createElement("p",{key:"summary","data-omkt":"desc",style:styles.smHDesc,title:summary},summary),
                    createElement("div",{key:"cta",className:"omkt-pick-actions"},
                        createElement("button",{type:"button",onClick:open,"aria-label":"查看 "+titleText+" 详情"},"查看详情",createElement(UiIcon,{name:"arrow",size:15})))
                ]),
            ] : [
                createElement("div", { key: "head", style: styles.cardHd }, [
                    createElement(ProductIcon, { key: "icon", item, size: 44, repositoryAvatar: enriched?.avatar }),
                    createElement("div", { key: "identity", style: styles.cardLeft }, [title, createElement("div", { key: "author", style: styles.cardAuthor }, author || "作者未标注")]),
                    createElement("div", { key: "secondary", style: { display: "flex", gap: 4, alignSelf: "flex-start", flexShrink: 0 } }, [
                        createElement("button", { key: "fav", type: "button", className: item.favorite ? "omkt-icon omkt-icon-on" : "omkt-icon", style: { ...styles.iconBtn, width: 24, height: 26, padding: 3, color: item.favorite ? "#e85570" : T.text3 }, "aria-label": item.favorite ? "取消收藏" : "收藏", "aria-pressed": Boolean(item.favorite), onClick: () => onToggleFavorite(item) }, createElement(UiIcon, { name: "heart", size: 17 })),
                        createElement("button", {key:"detail",type:"button",className:"omkt-open-card","aria-label":"查看 "+titleText+" 详情",title:"查看详情",onClick:open}),

                    ]),
                ]),
                createElement("div", { key: "body", style: { ...styles.cardBody, gap: 0 }, onClick:event=>{ event.stopPropagation(); open(); } },
                    createElement("div", { "data-omkt": "desc", style: styles.desc, title: item.statusMessage || undefined }, highlighted(summary, query))),
                createElement("div", { key: "ft", style: { display: "flex", alignItems: "center", gap: 8, marginTop: "auto", minWidth: 0 } }, [
                    rank ? createElement("span", { key: "rank", style: { fontSize: 12, color: T.text3 } }, `#${rank}`) : null,
                    createElement("span", { key: "category", style: styles.tag, title: "分类：" + group }, group),
                    createElement("span", { key: "source", className:"omkt-foot-source",hidden:Boolean(metric || entry && item.source!=="docker-catalog"), style: { fontSize: 12, color: T.text3, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }, title: info }, source),
                    metric ? createElement("span", { key: "metric", style: { fontSize: 12, color: T.text2, whiteSpace: "nowrap" }, title: info }, metric.startsWith("★ ") ? createElement("span",{className:"omkt-rating"},createElement(UiIcon,{name:"star",size:14}),createElement("span",null,createElement("span",{className:"omkt-visually-hidden"},"★ "),metric.slice(2))) : metric) : usageSort ? createElement("span", { key: "nouse", style: { fontSize: 12, color: T.text3 }, title: "按使用量排序时它排在后面：来源未公布使用量" }, "无使用量数据") : null,
                    createElement("div", { key: "cta", "data-omkt": "card-cta", style: { marginLeft: "auto", flexShrink: 0 } }, action),
                ]),
            ]);
        }

		/** GitHub enrichment key; non-GitHub directory links have no repo key. */
		function repoKeyOf(item) {
			const match = String(item?.repository ?? "").match(/^https?:\/\/(?:www\.)?github\.com\/([^/\s]+)\/([^/\s#?]+)/i);
			return match ? `${match[1]}/${match[2].replace(/\.git$/i, "")}` : null;
		}

		/**
		 * Quality score for one entry, shown as the "默认（综合推荐）" order.
		 *
		 * Provenance first (官方认证 > 已认证 > 官方实现 > 其余), then popularity.
		 * Popularity is deliberately last and log-scaled: the numbers come from
		 * three different sources with three different units, so they can break a
		 * tie but must never outrank a verified entry.
		 *
		 * @param stats the GitHub enrichment map — most catalogs publish no star
		 *   count, so a row's own `item.stars` (which only the GitHub source
		 *   carries) would otherwise almost never be seen.
		 */
		function qualityOf(item, stats) {
			let score = 0;
			if (item.verified) score += 400;
			if (item.official) score += 300;
			if (item.install) score += 120;
			if (typeof item.installs === "number") score += Math.min(200, Math.log10(item.installs + 1) * 40);
			const stars = starCountOf(item, stats);
			if (typeof stars === "number") score += Math.min(200, Math.log10(stars + 1) * 40);
			if (item.deprecated) score -= 500;
			return score;
		}

		/** Star count from the GitHub enrichment, falling back to the catalog's own. */
		function starCountOf(item, stats) {
			const repo = repoKeyOf(item);
			const enriched = repo ? stats?.[repo] : null;
            // A catalog/index read time is not an individual Star measurement.
            // Keep a directly measured value until its next measurement succeeds.
            return enriched?.stars ?? item.stars;
		}

		/**
		 * The figure 「使用量最多」 orders by: the source's own count **plus** this
		 * machine's installs from the panel.
		 *
		 * The card shows the two series separately (they mean different things),
		 * but ordering has to answer one question — "how used is this" — and for
		 * the 233 entries whose source publishes no figure at all, our own
		 * installs are the only evidence there is. `hasData` keeps the old rule
		 * intact: an entry with neither figure still has no number, and numbers
		 * sort ahead of non-numbers.
		 */
		function usageOf(item) {
			const upstream = typeof item?.installs === "number" ? item.installs : null;
			const local = typeof item?.localInstalls === "number" && item.localInstalls > 0
				? item.localInstalls : 0;
			if (upstream === null && local === 0) return { value: undefined, hasData: false };
			return { value: (upstream ?? 0) + local, hasData: true };
		}

		/**
		 * Compare two market entries under a user-chosen sort.
		 *
         * Explicit sorts use current statistics. Missing values sort last,
         * and ties fall back to quality — an entry the
		 * source published no number for is not thereby the least popular one.
		 *
		 * For a descending sort an entry that HAS the number still outranks one
		 * that does not, so a missing value sorts last rather than tying with
		 * every real value and being resolved by quality alone.
		 */
		function compareMarket(a, b, sort, stats) {
			const qa = qualityOf(a, stats);
			const qb = qualityOf(b, stats);
			const desc = (x, y) => {
				const hasX = typeof x === "number";
				const hasY = typeof y === "number";
				if (hasX && hasY) return x !== y ? y - x : 0;
				if (hasX) return -1;   // a real number beats a missing one
				if (hasY) return 1;
				return 0;
			};			switch (sort) {
				case "installs":
					return desc(usageOf(a).value, usageOf(b).value) || qb - qa;
				case "stars":
					return desc(starCountOf(a, stats), starCountOf(b, stats)) || qb - qa;
				case "updated": {
					const ta = Date.parse(a.updatedAt ?? "") || 0;
					const tb = Date.parse(b.updatedAt ?? "") || 0;
					return (tb - ta) || qb - qa;
				}
				case "name":
					return a.title.localeCompare(b.title) || qb - qa;
				case "quality":
					return qb - qa;
				default:
					return 0;
			}
		}

        function rankWithinSources(rows) {
            const sources = new Map();
            for (const item of rows) {
                if (!sources.has(item.source)) sources.set(item.source, { ranked: [], cursor: 0 });
                const score = qualityOf(item, null);
                sources.get(item.source).ranked.push({item, score});
            }
            for (const {ranked} of sources.values()) ranked.sort((a,b) => b.score - a.score);
            return rows.map(row => {
                const group = sources.get(row.source);
                return group.ranked[group.cursor++].item;
            });
        }
		/**
		 * 5364 -> 5.3k, for the headline market total.
		 *
		 * Truncated rather than rounded: a rounded total can display a number
		 * larger than the real count (5364 -> "5.4k"), which reads as an
		 * overstatement when the user then pages through and finds 5.3k.
		 */
		function compactCount(n) {
			const v = Number(n);
			if (!Number.isFinite(v) || v < 1000) return String(v ?? 0);
			if (v >= 1e6) return `${Math.floor(v / 1e5) / 10}M`;
			return `${Math.floor(v / 100) / 10}k`;
		}

		/** An uptime a person reads, not 187 minutes. */
		function uptimeText(ms) {
			const total = Math.max(0, Math.floor(Number(ms) / 1000));
			const days = Math.floor(total / 86400);
			const hours = Math.floor((total % 86400) / 3600);
			const minutes = Math.floor((total % 3600) / 60);
			if (days > 0) return `${days} 天 ${hours} 小时`;
			if (hours > 0) return `${hours} 小时 ${minutes} 分`;
			if (minutes > 0) return `${minutes} 分`;
			return `${total} 秒`;
		}

		/**
		 * The one line under the title: which build this process is actually
		 * running, which process, how long it has been up, and how many data
		 * files it found.
		 *
		 * A version string alone cannot tell a user whether the fix they just
		 * made is loaded — a panel served by a process started before it is the
		 * difference between "still broken" and "not loaded yet". A host with no
		 * `/status` route (or a half answer) keeps the tagline, so the page
		 * degrades instead of emptying itself.
		 */
		function subLineText(status) {
			if (!status?.plugin || !status?.host) return "宿主机扫描 · 市场发现 · 一键接入";
			return [
				`插件 v${status.plugin.version ?? "?"}`,
				`pid ${status.host.pid}`,
				`已运行 ${uptimeText(status.host.uptimeMs)}`,
				`${(status.data?.files ?? []).filter((f) => f.bytes !== null).length} 个数据文件`,
				status.events?.lines ? `日志 ${compactCount(status.events.lines)} 条` : null,
			].filter(Boolean).join(" · ");
		}

		/**
		 * When one source's listing was read, as HH:MM — or "" when the host did
		 * not say. Sources age independently (each has its own TTL and validator),
		 * so this is printed per source rather than once for the whole listing.
		 */
		/**
		 * A failure's own words, short enough to sit inside the source line.
		 *
		 * The host reports one entry per failed source, and its `message` already
		 * carries what the reader needs — "HTTP 403" is useless, "搜索配额已用完
		 * （约 42 秒后恢复）" is actionable. Listing only the source *names* was the
		 * old behaviour, which left a rate limit indistinguishable from a typo'd
		 * custom URL. The untruncated text stays available as the line's title.
		 */
		function clipReason(message, max = 48) {
			const text = String(message ?? "").replace(/\s+/g, " ").trim();
			return text.length > max ? `${text.slice(0, max - 1)}…` : text;
		}

		function sourceClock(at) {
			if (typeof at !== "string" || !at) return "";
			const t = new Date(at);
			if (Number.isNaN(t.getTime())) return "";
			return t.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
		}

		/** 12345 -> 12.3k, for the compact star/usage counters (truncated). */
		function compact(n) {
			const v = Number(n) || 0;
			if (v >= 1e6) return `${Math.floor(v / 1e5) / 10}M`;
			if (v >= 1e3) return `${Math.floor(v / 100) / 10}k`;
			return String(v);
		}

		/**
		 * What to show after an install whose mount failed.
		 *
		 * The host's own error comes first: it is the only text here that is
		 * certainly true, and it is what the user can search for. Everything below
		 * it is additive and labelled as such — an explanation from the user's own
		 * model when the host could ask one, the reason no explanation was
		 * attempted when it could not, or the failure of that attempt. None of
		 * those three may be silently skipped: a blank space reads as "there is no
		 * explanation", which is exactly the state this exists to end.
		 */
		function installFailureText(result, item) {
			const name = result?.server || item?.title || "这个条目";
			const lines = [`${name} 已写入注册表，但挂载没有成功：${result?.connect?.error || "宿主没有给出原因"}`];
			if (result?.diagnosis?.text) {
				lines.push("", result.diagnosis.text);
				const route = result.diagnosis.route ? `由 ${result.diagnosis.route}` : "";
				const cached = result.diagnosis.cached ? "，缓存结果" : "";
				if (route) lines.push(`（${route} 诊断${cached}）`);
			} else if (result?.diagnosisError) {
				lines.push("", `自动诊断没有完成：${result.diagnosisError}`);
			} else if (result?.diagnosisSkipped === "no-llm") {
				lines.push("", "这次没有自动诊断（本机没有可用的模型服务）。");
			} else if (result?.diagnosisSkipped === "no-route") {
				lines.push("", "这次没有自动诊断（默认模型的 provider/model 没有配全）。");
			}
			if (result?.note) lines.push("", result.note);
			return lines.join("\n");
		}

		/**
		 * Icon with a coloured initial fallback when there is no avatar URL.
		 *
		 * The fallback hue is derived from the title, so the same entry keeps
		 * the same colour across renders and across page opens — a random hue
		 * per render would make the mosaic shimmer for no reason.
		 */
		const failedRemoteIcons = new Map();
		function avatarSource(value) {
			if (typeof value !== "string") return null;
			if (value.length < 88000 && /^data:image\/(?:png|webp|jpeg|gif);base64,[A-Za-z0-9+/]+={0,2}$/.test(value)) return value;
			if (value.length > 2048 || !/^https:\/\//i.test(value)) return null;
			try {
				const url = new URL(value);
				if (url.username || url.password || url.port || url.hash) return null;
				// Only dedicated GitHub avatar routes. Catalog metadata cannot make
				// the desktop contact an arbitrary publisher domain or path.
				if (url.hostname === "github.com" && /^\/[a-z0-9][a-z0-9-]{0,38}\.png$/i.test(url.pathname) && /^\?size=\d{1,3}$/.test(url.search)) return url.href;
				if (url.hostname === "avatars.githubusercontent.com" && /^\/(?:u|in)\/\d+$/.test(url.pathname) && /^(?:\?(?:(?:v|s|size)=\d{1,4})(?:&(?:v|s|size)=\d{1,4})*)?$/.test(url.search)) return url.href;
				return null;
			} catch {
				return null;
			}
		}

		function Avatar({ item, author, src, size = 36, fallback = null, artwork, repositoryAvatar, symbolTitle, ownerAvatar }) {
			const [failed, setFailed] = useState(() => new Set());
			const name = item.title || item.name || author || "?";
			const label = (Array.from(String(name).match(/[\p{L}\p{N}]/u)?.[0] ?? "")[0] || "·").toUpperCase();
			const box = {
				width: size, height: size, borderRadius: Math.max(6, Math.round(size / 4)),
				flexShrink: 0, objectFit: "contain", background: "rgba(128,128,128,0.08)",
			};
			const secondary = !symbolTitle && Array.isArray(item.iconCandidates) ? item.iconCandidates.slice(0, 3) : [];
			if (!symbolTitle && ownerAvatar) secondary.unshift(ownerAvatar);
			const candidates = [...new Set([artwork, src, repositoryAvatar, ...secondary].map(avatarSource).filter(Boolean))];
			const imageSrc = candidates.find(value => !failed.has(value) && (failedRemoteIcons.get(value) ?? 0) <= Date.now());
			if (imageSrc) {
                const rejectIcon = () => {
						if (imageSrc.startsWith("https:")) {
							if (failedRemoteIcons.size >= 512) failedRemoteIcons.delete(failedRemoteIcons.keys().next().value);
							failedRemoteIcons.set(imageSrc, Date.now() + 15 * 60_000);
						}
						console.warn("[overall-mcp] 图标来源加载失败", name, imageSrc.startsWith("https:") ? new URL(imageSrc).hostname : "local");
						setFailed(previous => new Set([...previous, imageSrc]));
                };
				return createElement("img", {
					key: imageSrc, src: imageSrc, title: item.iconIssue || (imageSrc === ownerAvatar ? "发布者头像" : undefined), alt: "", width: size, height: size, loading: "lazy", decoding: "async",
					referrerPolicy: "no-referrer", crossOrigin: imageSrc.startsWith("https:") ? "anonymous" : undefined,
                    onError: rejectIcon, style: box,
                    onLoad: event => {
                        const { naturalWidth, naturalHeight } = event.currentTarget;
                        if (naturalWidth <= 1 || naturalHeight <= 1) rejectIcon();
                    },
				});
			}
			const note = item.iconIssue || (candidates.length ? "来源图标加载失败" : symbolTitle || (src || secondary.length ? "来源图标不在自动加载的信任范围内" : "发布方未提供可用图标"));
			if (fallback) return createElement("span", { title: note, style: { display: "inline-flex", flexShrink: 0 } }, fallback);
			let hash = 0;
			for (const ch of String(name)) hash = (hash * 31 + ch.codePointAt(0)) % 360;
			return createElement("div", {
				"aria-hidden": true,
				title: note,
				style: {
					...box, display: "grid", placeItems: "center",
					fontWeight: 700, fontSize: Math.round(size * 0.42), color: "#fff",
					background: `hsl(${hash} 52% 46%)`,
				},
			}, item.emoji || label);
		}

		// One row of the registry, addressed by position. Two rows can carry the
		// same server name (the same config file can define it twice), and an
		// answer about one of them is not an answer about the other. Falls back
		// to the name so a host that does not report slots still works.
		function rowKey(row) {
			return row?.slot ?? row?.name;
		}

		/**
		 * The address every row action sends: the row's `slot` (its position in
		 * the list the host just rendered) alongside the name. Names repeat in
		 * this registry — four rows named `rea-cursor` at one point — and a
		 * name-keyed action then hit the first match: 移除 on the last row
		 * removed the first one.
		 *
		 * Module scope on purpose. This used to live inside `Section`, which put
		 * it out of reach of `ConfigDialog` — a sibling at this level — so every
		 * 配置 click threw `ReferenceError: rowRef is not defined` before the
		 * sheet could paint. The page had no boundary then, so the whole panel
		 * went blank; the button looked like it did nothing at all.
		 */
		const rowRef = (server) => ({
			name: server.name,
			slot: Number.isInteger(server.slot) ? server.slot : null,
			from: server.update?.current ?? null,
		});

		/**
		 * The one control on this page that asks for nothing and gives nothing
		 * back: a star. It sits in the identity row because it is about the
		 * plugin itself, not about the roster — and because a star bar at the
		 * bottom of a scroll container is a control nobody reaches.
		 *
		 * A real `<a>` with `rel="noreferrer"`, not a click handler: the
		 * renderer's own navigation rules apply, and the label says where it
		 * goes.
		 */
		function starPill() {
			return createElement("a", {
				key: "hd-star", className: "omkt-star", style: styles.star,
				href: REPO_URL, target: "_blank", rel: "noreferrer",
				title: "在 GitHub 上给 dsh-overall-mcp 点个 star",
				"aria-label": "在 GitHub 上给 dsh-overall-mcp 点个 star",
			}, [
				createElement("svg", {
					key: "s", width: 14, height: 14, viewBox: "0 0 24 24",
					"aria-hidden": "true", focusable: "false", style: styles.starIcon,
				}, createElement("path", {
					d: "M12 2.7l2.86 5.8 6.4.93-4.63 4.51 1.1 6.37L12 17.3l-5.73 3.01 1.1-6.37L2.74 9.43l6.4-.93z",
					fill: "currentColor",
				})),
				createElement("span", { key: "t", style: styles.starLabel }, "点个 star"),
			]);
		}

		/**
		 * The page's brand mark: a constellation hub — one accent centre with
		 * five satellites, i.e. "many servers, one registry".
		 *
		 * The satellites and spokes are `currentColor` (the prototype hard-codes
		 * near-black, which vanishes in the dark theme); only the hub keeps the
		 * brand blue, so the accent stays a single point.
		 */
		function brandMark(size = 22, decorative = false) {
			const dot = (cx, cy, r) => createElement("circle", { key: `c${cx}-${cy}`, cx, cy, r, fill: "currentColor" });
			return createElement("svg", {
				width: size, height: size, viewBox: "0 0 32 32",
				// The rail wraps its glyph in an `aria-hidden` span and labels
				// the button itself, so a second accessible name there is an
				// announcement rather than a detail.
				role: decorative ? "presentation" : "img",
				"aria-label": decorative ? null : "Overall MCP",
				"aria-hidden": decorative ? "true" : null,
				focusable: "false",
				style: { flexShrink: 0 },
			}, [
				createElement("g", {
					key: "spokes", fill: "none", stroke: "currentColor",
					strokeWidth: 1.6, strokeLinecap: "round",
				}, createElement("path", {
					d: "M16 16 L8 8 M16 16 L24 8 M16 16 L7 20 M16 16 L25 20 M16 16 L16 26",
				})),
				createElement("circle", { key: "hub", cx: 16, cy: 16, r: 3.2, fill: T.brand }),
				dot(8, 8, 2.2),
				dot(24, 8, 2.2),
				dot(7, 20, 2),
				dot(25, 20, 2),
				dot(16, 26, 2),
			]);
		}

		/**
		 * The left rail's glyph for this plugin.
		 *
		 * The sidebar renders each `sidebar.panellist` entry as a button and
		 * calls that entry's component with `{ size, active }`, using 16px when
		 * the rail is wide and 18px when it is collapsed; both are smaller than
		 * the page's own mark, so the constellation is reused at the size the
		 * rail asks for rather than at one we pick.
		 */
		function PanelGlyph({ size }) {
			return brandMark(typeof size === "number" ? size : 18, true);
		}

		/**
		 * The GitHub mark, inline.
		 *
		 * Drawn rather than linked as an icon font or an <img> so it inherits
		 * `currentColor` and therefore the surrounding text colour — one glyph
		 * that works in both the light and the dark theme without a second asset.
		 * The path is GitHub's own octocat mark (the same one the plugin market
		 * uses for its repository badge).
		 */
		function githubMark(size = 14) {
			return createElement("svg", {
				width: size, height: size, viewBox: "0 0 16 16",
				fill: "currentColor", "aria-hidden": "true", focusable: "false",
			}, createElement("path", {
				d: "M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8z",
			}));
		}

		/**
		 * A labelled row in the detail panel.
		 *
		 * Positional arguments, deliberately: this is called as a plain function
		 * (`DetailRow("来源", value)`), so a `{ children }` destructure would read
		 * the second argument as undefined and render the label with no value —
		 * the exact bug this panel shipped with once.
		 */
		function DetailRow(label, value) {
			return createElement("div", { style: styles.detailRow }, [
				createElement("span", { key: "k", style: styles.detailKey }, label),
				createElement("span", { key: "v", style: styles.detailVal }, value ?? "—"),
			]);
		}

		/** A clickable external link chip. */
		function LinkChip({ href, label, title }) {
			if (!href) return null;
			return createElement("a", {
				href, target: "_blank", rel: "noreferrer", title: title || href,
				className: "omkt-link", style: styles.linkChip,
				onClick: (e) => openExternal(e, href),
			}, label);
		}

		/**
		 * Full detail panel for one market entry, modelled on dshmarket's install
		 * dialog (which is the detail surface its cards open).
		 *
		 * Every link the catalog knows about is offered — the upstream's own site,
		 * the repository, and the install command — because a market entry is only
		 * half the story: the user needs the source of truth before deciding.
		 */
        function useSheet(onClose) {
            const sheet = useRef(null);
            const [active,select] = useState("概览");
            const close = useRef(onClose);
            close.current = onClose;
            useEffect(()=>{
                const panel = sheet.current;
                if (!panel) return;
                const previous = document.activeElement;
                const focusable = () => Array.from(panel.querySelectorAll('button:not(:disabled),a[href],input,select,[tabindex="0"]')).filter(el=>el.getClientRects().length);
                focusable()[0]?.focus();
                const keydown = event => {
                    if (event.key === "Escape") { event.stopPropagation(); close.current(); }
                    if (event.key !== "Tab") return;
                    const targets = focusable();
                    const last = targets[targets.length - 1];
                    if (event.shiftKey && document.activeElement === targets[0]) {event.preventDefault();last?.focus();}
                    else if (!event.shiftKey && document.activeElement === last) {event.preventDefault();targets[0]?.focus();}
                };
                panel.addEventListener("keydown",keydown);
                return ()=>{ panel.removeEventListener("keydown",keydown); previous?.focus({preventScroll:true}); };
            },[]);
            const tabs = labels => createElement("div",{key:"tabs", className:"omkt-detail-tabs",role:"group","aria-label":"详情栏目"},labels.map(label=>
                createElement("button",{key:label,type:"button","aria-pressed":label===active,onClick:()=>{
                    select(label);
                    const body=sheet.current?.querySelector(".omkt-sheet-body");
                    if(body) body.scrollTop=0;
                }},label)));
            const section = (label, ...children) => createElement("div",{key:label,hidden:active!==label,className:"omkt-sheet-section"},...children);
            return {sheet,tabs,section};
        }

		function MarketDetail({ item, stats, media, busy, installing, mediaFailed, onRetryMedia, onClose, onInstall, onToggleFavorite, server, management, configure }) {
			// "" | "ok" | "fail" — the copy button states its own result rather
			// than flashing a message somewhere else; see `copyText`.
			const [copyState, setCopyState] = useState("");
            const { sheet, tabs, section } = useSheet(onClose);
			const repo = repoKeyOf(item);
			const enriched = repo ? (stats ?? {})[repo] : null;
			const repoMedia = repo ? (media ?? {})[repo] : null;
			const stars = starCountOf(item, stats);
			const author = enriched?.author ?? item.author;
			const description = item.description || enriched?.description || "（无描述）";
			const tags = [...(item.tags ?? []), ...((enriched?.topics ?? []).slice(0, 3))]
				.filter((t, i, arr) => t && arr.indexOf(t) === i);
			// Prefer the upstream's own site over the repository for "官网"; a
			// GitHub repository is the source of truth for the local-server lists,
			// and the two Awesome lists only ever have that.
			const repositoryPage = publicPageUrl(item.repository);
			const homepage = [item.homepage, enriched?.homepage].map(publicPageUrl)
				.find(url => url && url.replace(/\/$/, "") !== repositoryPage?.replace(/\/$/, ""));
			const installCmd = item.install
				? item.install.transport === "stdio"
					? [item.install.command, ...(item.install.args ?? [])].join(" ")
					: item.install.url
				: null;
			// Smithery's `repository`/`homepage` point at its own listing rather
			// than the upstream project, so neither is a useful "官网" — but its
			// listing IS the only upstream page there is, and a card that reaches
			// nothing is worse than one that reaches the registry that hosts it.
			// Verified: smithery.ai/server/<name> 308-redirects to /servers/<name>.
			const registryPage = item.source === "smithery" && item.qualifiedName
				? `https://smithery.ai/servers/${item.qualifiedName}`
				: null;
			// GitHub access on this network class is intermittent (measured: TCP
			// connect timeout for hours, then 200 again). gh-proxy.com serves
			// repo pages today — dshmarket measured it as 403 in 2026-09 and its
			// own note says re-measure rather than infer, which is why both the
			// direct link and this mirror are offered side by side.
			const ghMirror = repo && repositoryPage
				? `https://gh-proxy.com/${repositoryPage}`
				: null;
			const titleHref = repositoryPage || homepage || registryPage || null;

			return createElement("div", {
				className:"omkt-scrim", style: styles.overlay,
				onClick: (e) => { if (e.target === e.currentTarget) onClose(); },
			}, [
				createElement("div", { key: "panel", ref:sheet, "data-sheet":true, className: "omkt-panel", style: styles.detailPanel, role: "dialog", "aria-modal": true, "aria-label": `${item.title} 详情` }, [
					// ---- header: identity + provenance, and the way out ----
					createElement("div", { key: "head", style: styles.detailHead }, [
						createElement("div", { key: "id", style: styles.detailIdentity }, [
							createElement(ProductIcon, { key: "av", item, size: 44, repositoryAvatar: enriched?.avatar }),
							createElement("div", { key: "t", style: { minWidth: 0, flex: 1 } }, [
								// v4 puts the badges beside the name, not pushed to
								// the far edge: they qualify the title, and the
								// corner belongs to the close button.
								createElement("div", { key: "row", style: styles.detailTitleRow }, [
									titleHref
										? createElement("a", {
											key: "n", className: "omkt-title", href: titleHref,
											target: "_blank", rel: "noreferrer", title: titleHref,
											style: styles.detailTitle,
											onClick: (e) => openExternal(e, titleHref),
										}, item.title)
										: createElement("div", { key: "n", style: styles.detailTitle }, item.title),
									item.verified ? createElement("span", { key: "v", style: styles.verified }, "✓ 认证") : null,
									item.official ? createElement("span", { key: "o", style: styles.badge }, "官方") : null,
									item.installed ? createElement("span", { key: "i", style: styles.installed }, "已安装") : null,
									item.deprecated ? createElement("span", { key: "d", style: styles.deprecated }, "已废弃") : null,
								].filter(Boolean)),
								createElement("div", { key: "m", style: styles.detailSub }, [
									SOURCE_LABELS[`catalog:${item.source}`] ?? item.source,
									author ? `@${author}` : null,
									item.version ? `v${item.version}` : null,
									item.transport && item.transport !== "unknown" ? item.transport : null,
									typeof stars === "number" ? `★ ${compact(stars)}` : null,
								].filter(Boolean).join(" · ")),
							]),
							createElement("button", {
								key: "x", type: "button", className: "omkt-btn omkt-btn-outline",
								style: { ...styles.outlineBtn, marginLeft: "auto" },
								onClick: onClose, title: "关闭",
							}, "关闭"),
						]),
						createElement("p", { key: "desc", style: styles.detailDesc }, plainText(description)),
						tags.length
							? createElement("div", { key: "tags", style: styles.tags },
								tags.map((t) => createElement("span", { key: t, style: styles.tag }, t)))
							: null,
						item.deprecated && item.statusMessage
							? createElement("div", { key: "why", style: styles.warnLine }, `上游说明：${item.statusMessage}`)
							: null,
					// links — the point of this panel. Built from data, not from
					// rendered elements, so the dedupe is on the URL itself: an
					// entry whose website IS its endpoint shows one chip, not two.
					(() => {
						const candidates = [
							[homepage, "官网"],
							[repositoryPage, repo ? "GitHub 仓库" : "主页"],
							// GitHub access on this network class is intermittent; the
							// mirror chip is the fallback that works while it is down.
							[ghMirror, "GitHub 镜像"],
							// A hosted endpoint IS its address: showing it lets the
							// user point any other MCP client at the same server.
							[item.install?.transport === "streamable-http" ? publicPageUrl(item.install.url) : null, "MCP 端点"],
							[registryPage, "Smithery 页面"],
						].filter(([href]) => typeof href === "string" && href.length > 0);
						const seen = new Set();
						const unique = candidates.filter(([href]) => {
							if (seen.has(href)) return false;
							seen.add(href);
							return true;
						});
						return createElement("div", { key: "links", style: styles.detailLinks },
							unique.map(([href, label]) => LinkChip({ href, label, title: href })));
					})(),
					]),

					// ---- body: facts ----
            tabs(["概览","使用说明","工具与权限","版本记录","配置"]),
					createElement("div", { key: "body", className:"omkt-sheet-body", style: styles.detailBody }, [
                section("概览", [
					// The repository's own pictures, bigger than on the card.
					// Shown first because it is the only part of this panel a
					// screenshot can answer, and absent when the repo has none.
					createElement(MediaStrip, { key: "media", media: repoMedia, height: 200 }),
					// The strip is absent for a repo with no pictures, and also for one
					// whose lookup failed — the two must not look the same here either.
					mediaFailed
						? createElement("div", { key: "mediafail", style: styles.hint }, [
							"配图加载失败（可能被 GitHub 限流），稍后可重试。",
							createElement("button", {
								key: "retry", type: "button", className: "omkt-btn omkt-btn-outline",
								style: { ...styles.outlineBtn, marginLeft: 8, padding: "2px 8px", fontSize: 12 },
								disabled: busy,
								onClick: () => onRetryMedia?.(),
							}, "重试"),
						])
						: null,
					// The GitHub block: what the API enrichment knows about the
					// repository, as plain labelled facts. Absent numbers stay absent —
					// no catalog publishes GitHub data, and a missing number must not
					// read as zero any more than it may sort as one. v4 puts this
					// block above the catalogue facts, because the repository is the
					// thing the reader came for.
					repo && repositoryPage ? createElement("div", { key: "gh", style: styles.ghBox }, [
						createElement("div", { key: "h", style: styles.ghHead }, "GITHUB 仓库"),
						createElement("a", {
							key: "r", className: "omkt-title", href: repositoryPage,
							target: "_blank", rel: "noreferrer", style: styles.ghRepo,
							onClick: (e) => openExternal(e, repositoryPage),
						}, repo),
						// A row that already carries GitHub facts (the search source does)
						// must render them even when the enrichment pass never ran — the
						// fallback is the row's own numbers, and only a row with nothing
						// at all gets the "unavailable" line.
						enriched || typeof (item.stars ?? item.forks) === "number"
							? [
								createElement("div", { key: "s", style: styles.ghStats }, [
									typeof (enriched?.stars ?? item.stars) === "number" ? ghStat("Star", enriched?.stars ?? item.stars) : null,
									typeof (enriched?.forks ?? item.forks) === "number" ? ghStat("Fork", enriched?.forks ?? item.forks) : null,
									// GitHub's `open_issues_count` counts pull requests
									// too, and `subscribers_count` is the watch count —
									// neither is the number the bare words promise, so
									// each label carries its field name.
									typeof (enriched?.openIssues ?? item.openIssues) === "number"
										? ghStat("Issue（含 PR）", enriched?.openIssues ?? item.openIssues, false,
											"GitHub 的 open_issues_count：Pull Request 也算在内")
										: null,
									typeof enriched?.watchers === "number"
										? ghStat("Watch（订阅）", enriched.watchers, false,
											"GitHub 的 subscribers_count：订阅（watch）该仓库的人数，不是 Star 数")
										: null,
									enriched?.license ? ghStat("许可证", enriched.license, true) : null,
								].filter(Boolean)),
								...(enriched?.archived
									? [createElement("div", { key: "arc", style: styles.warnLine }, "该仓库已被作者归档（Archived）")]
									: []),
								...((enriched?.language ?? item.language) || enriched?.pushedAt || enriched?.createdAt
									? [
										(enriched?.language ?? item.language) ? DetailRow("语言", enriched?.language ?? item.language) : null,
										enriched?.pushedAt ? DetailRow("最近推送", enriched.pushedAt.slice(0, 10)) : null,
										enriched?.createdAt ? DetailRow("创建于", enriched.createdAt.slice(0, 10)) : null,
									].filter(Boolean)
									: []),
							]
							: createElement("div", { key: "n", style: styles.hint },
								"GitHub 信息暂不可用（可能受限流或网络影响；其余信息不受影响）"),
						]) : null,

					// facts, each labelled so nothing is ambiguous. Anything the
					// GitHub block above already states (stars, last push) is not
					// repeated: v4's rule is that a panel states each fact once.
					createElement("div", { key: "facts", className:"omkt-facts", style: styles.detailFacts }, [
						DetailRow("来源", SOURCE_LABELS[`catalog:${item.source}`] ?? item.source),
						DetailRow("作者", author ? `@${author}` : "—"),
						DetailRow("版本", item.version ?? "—"),
						DetailRow("传输", item.transport && item.transport !== "unknown" ? item.transport : "—"),
						// The GitHub block above already states the star count when
						// enrichment ran OR the row shipped its own numbers (the search
						// source does); only a row with neither falls through to here.
						repo && (enriched || typeof item.stars === "number") ? null
							: DetailRow("Star", typeof enriched?.stars === "number" ? String(enriched.stars)
								: typeof item.stars === "number" ? String(item.stars) : "目录未提供"),
						enriched?.pushedAt ? null
							: DetailRow("上游更新时间", (enriched?.pushedAt ?? item.updatedAt)?.slice(0, 10) || "该来源不提供"),
						DetailRow("使用量",
							typeof item.installs === "number"
								? `${item.installs} ${item.installsLabel ?? "次使用"}${item.installsWindow ? `（${item.installsWindow}）` : ""}`
								: "该来源不发布"),
						// Our own counter, stated next to the source's figure rather
						// than folded into it: they are different measurements.
						DetailRow("本市场安装",
							item.localInstalls > 0
								? `${item.localInstalls} 次${item.localInstallLastAt ? `（最近 ${item.localInstallLastAt.slice(0, 10)}）` : ""}`
								: "尚未从本市场安装"),
						DetailRow("安装方式",
							item.installable
								? item.install?.transport === "stdio" ? "本地进程（stdio）" : item.install?.transport === "streamable-http" ? "远程端点（streamable-http）" : "安装时获取"
								: "需手动配置"),
						item.install?.transport === "streamable-http"
							? DetailRow("端点", item.install.url)
							: null,
					].filter(Boolean)),

                ]),
                section("使用说明",
                    createElement("h3",null,"接入方式"),
                    createElement("p",null, !item.installable ? "请按项目文档手动配置此连接器。" :
                        item.install?.transport==="stdio" ? "安装后，DSH 将通过本地进程调用工具。请先核对启动命令、参数与软件包来源。" :
                        "安装后在已注册页面检查远程连接，按服务要求完成身份验证。"),
                    createElement("p",null,plainText(description)),
                    LinkChip({href:homepage || repositoryPage || registryPage,label:"打开项目文档 ↗"})),
                section("工具与权限",
                    DetailRow("传输方式",item.transport || item.install?.transport || "未提供"),
                    DetailRow("工具数量",Number.isInteger(server?.health?.toolCount) ? `${server.health.toolCount} 个` : item.installed ? "请在已注册页面执行检查" : "安装并检查后可查看"),
                    DetailRow("待补配置",server?.config?.missing ? server.config.missing.join("、") || "无缺失项" : "请按项目文档核对配置和授权范围"),
                    server?.health && createElement("p",null,healthLine(server.health))),
                section("版本记录",
                    DetailRow("目录版本",item.version || "未提供"),
                    DetailRow("当前版本",server?.update?.current || server?.package?.version || "未获取"),
                    DetailRow("上游版本",server?.update?.latest || server?.update?.error || "未获取"),
                    DetailRow("更新时间",(enriched?.pushedAt || item.updatedAt)?.slice(0,10)||"未提供"),
                    repo && repositoryPage && LinkChip({href:"https://github.com/"+repo+"/releases",label:"查看 GitHub 发布记录 ↗"})),
                section("配置", [
                    !installCmd && createElement("p",{key:"hint"},item.install?.deferred?"安装时获取服务端点。":"目录未提供启动命令或端点。"),
                    configure && createElement("button",{key:"configure",type:"button",style:styles.button,disabled:busy,onClick:()=>{onClose();configure();}},"配置连接"),
					// the exact command the plugin would run, so nothing is hidden
					installCmd
						? createElement("div", { key: "cmd", style: styles.cmdBox }, [
							createElement("div", { key: "l", style: styles.cmdHead }, [
								createElement("span", { key: "k", style: styles.detailKey }, "将执行的命令"),
								// The command is meant to be taken elsewhere — into a
								// terminal, into another client's config — and selecting
								// it by hand across a wrapped line is exactly the chore
								// this removes. The label reports what actually happened,
								// because a 已复制 that copied nothing is worse than none.
								createElement("button", {
									key: "cp", type: "button", className: "omkt-btn omkt-btn-outline",
									style: { ...styles.outlineBtn, marginLeft: "auto", padding: "2px 8px", fontSize: 12 },
									title: "复制这条命令",
									onClick: async () => {
										const ok = await copyText(installCmd);
										setCopyState(ok ? "ok" : "fail");
									},
								}, copyState === "ok" ? "已复制" : copyState === "fail" ? "复制失败，请手动选中" : "复制"),
							]),
							createElement("code", { key: "c", style: styles.cmd }, installCmd),
							// Where the command came from. A command recovered from a
							// repository is not a registry-published install, and the
							// difference has to travel with the command itself.
							item.installSource?.text
								? createElement("div", { key: "p", style: styles.hint }, item.installSource.text)
								: null,
						])
						: null,


                ]),
					]),
					// actions
					createElement("div", { key: "act", className:"omkt-sheet-actions", style: styles.detailActions }, [
                management ? createElement("button",{key:"manage",type:"button",style:styles.smallPrimary,disabled:busy||management.busy,onClick:()=>{onClose();management.run();}},management.label) :
						item.installed
							? createElement("span", { key: "i", style: styles.installed }, "已安装")
							: item.installable
								? createElement("button", {
									key: "install", type: "button", className: "omkt-btn omkt-btn-primary",
									style: { ...styles.button, ...styles.accent }, disabled: busy || installing,
									onClick: () => { onInstall(item); onClose(); },
								}, installing ? "处理中…" : item.deprecated ? "仍要安装" : "安装")
								: createElement("span", { key: "m", style: styles.hint },
									repositoryPage ? "该来源未提供安装命令，请按仓库说明手动配置" : "无可安装信息"),
						onToggleFavorite
							? createElement("button", {
								key: "fav", type: "button",
								className: `omkt-btn omkt-btn-outline${item.favorite ? " omkt-icon-on" : ""}`,
								style: { ...styles.outlineBtn, fontSize: 13 },
								onClick: () => onToggleFavorite(item),
							}, item.favorite ? "♥ 已收藏" : "♡ 收藏")
							: null,
						// No "关闭" here: v4 keeps the way out in the panel's
						// top-right corner, where a modal's close button is
						// looked for, and the footer holds only the actions.
					]),
				]),
			]);
		}

		/**
		 * The page behind the rail's entry.
		 *
		 * This is the whole centre column, so it draws its own identity row and
		 * version chip — the frame draws no page title of its own, and a page
		 * that leaned on one would have no heading at all. `close` is only
		 * passed by a host surface that owns its own dismissal; a panel reached
		 * through the rail has nothing to dismiss, so it is normally absent.
		 */
		// ---- skill space ------------------------------------------------------
		// A skill is a folder with a SKILL.md, not a connection: no handshake,
		// no tools, no health. Everything here is therefore read-only display
		// plus one action a person can check by eye — open the folder — so the
		// page never claims a state it cannot prove.

		/** 612 → "612 B", 6144 → "6.0 KB", 17825792 → "17.0 MB". */
		function byteText(n) {
			const value = Number(n);
			if (!Number.isFinite(value) || value < 0) return "";
			if (value < 1024) return `${Math.round(value)} B`;
			const units = ["KB", "MB", "GB"];
			let size = value / 1024;
			let unit = 0;
			while (size >= 1024 && unit < units.length - 1) {
				size /= 1024;
				unit += 1;
			}
			return `${size.toFixed(size >= 10 ? 0 : 1)} ${units[unit]}`;
		}

		/** ISO timestamp → "10-21" (the year is noise in this list). */
		function shortDay(iso) {
			const text = String(iso ?? "");
			const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
			return match ? `${match[2]}-${match[3]}` : "";
		}

		/** The Skill space's mark: a page with two lines, next to the star mark. */
		function skillGlyph(size = 18) {
			return createElement("svg", {
				width: size, height: size, viewBox: "0 0 24 24", "aria-hidden": "true", focusable: "false",
			}, [
				createElement("path", {
					key: "p", d: "M7.5 3.5h6l4 4v13h-10z", fill: "none",
					stroke: "currentColor", "stroke-width": "1.7", "stroke-linejoin": "round",
				}),
				createElement("path", {
					key: "l", d: "M9.8 12.2h4.4M9.8 15.6h3.2", fill: "none",
					stroke: "currentColor", "stroke-width": "1.7", "stroke-linecap": "round",
				}),
			]);
		}

		/** `version:` is written both ways in the wild; never print `vv1.2.3`. */
		function versionText(version) {
			const text = String(version ?? "").trim();
			if (!text) return "";
			return /^v/i.test(text) ? text : `v${text}`;
		}

        function useRegistryUsage(resource, active) {
            const [usage, setUsage] = useState(null);
            const [error, setError] = useState("");
            const [revision, reload] = useState(0);
            useEffect(() => {
                if (!active) return;
                let current = true;
                setError("");
                setUsage(null);
                api("/" + resource + "/usage", { method: "GET" }).then(body => {
                    if (!Array.isArray(body?.usage) || body.usage.some(row => typeof row?.name !== "string"
                        || !Number.isSafeInteger(row.count) || row.count <= 0 || !Number.isFinite(row.lastUsedAt))) {
                        throw new Error("使用统计响应无效");
                    }
                    if (current) setUsage(new Map(body.usage.map(row => [row.name, row])));
                }).catch(err => {
                    if (current) setError(String(err.message || err));
                });
                return () => { current = false; };
            }, [resource, active, revision]);
            return { usage, error, refresh: () => reload(value => value + 1) };
        }

        function recentUsage(row, available, skill) {
            const scope = skill ? "近 7 天成功加载和命令引用，同名 Skill 共用统计" : "近 7 天成功调用";
            if (!row) return createElement("span", {key:"usage",className:"omkt-recent",title:scope}, available ? "暂无记录" : "—");
            const date = new Date(row.lastUsedAt);
            const time = date.toLocaleString("zh-CN",{month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hour12:false});
            return createElement("span",{key:"usage",className:"omkt-recent",title:scope+" · "+date.toLocaleString("zh-CN")},time+" · "+row.count+" 次");
        }

        function RegistryColumns({ skill = false, skillMetric = "最近使用" }) {
            const columns = skill
                ? [["名称与用途"],["来源","omkt-listmeta"],["分类","omkt-category"],["版本","omkt-version"],[skillMetric,"omkt-recent"],["操作"]]
                : [["连接器"],["来源","omkt-reg-source"],["版本","omkt-version"],["最近调用","omkt-recent"],["状态","omkt-status-column"],["启用"],["操作"]];
            return createElement("div", { className: (skill ? "omkt-skill-columns" : "omkt-reg-columns") + " omkt-reg-head" },
                columns.map(([label,className])=>createElement("span",{key:label,className},label)));
        }

        function skillSourceLink({ item, name, style, key = "name" }) {
            const href = publicPageUrl(item.pageUrl);
            if (!href) return null;
            return createElement("a", { key, href, target: "_blank", rel: "noopener noreferrer", className: "omkt-title omkt-skill-source", style: { ...style, display: "block", width: "fit-content", maxWidth: "100%", color: undefined }, title: `打开来源网页：${name}`, onClick: event => openExternal(event, href) }, name);
        }

        function UpdateCheckStatus({ scope, state, onChange, onRetry, onCancel, onLater }) {
            const [category,setCategory] = useState("全部");
            if (!state) return null;
            if (state.restartRequired) return createElement("div",{key:"message",role:"status",style:styles.message},state.result?.hint || "插件已安装，重启 DSH 后生效");
            if (state.installing) {
                const p = state.progress;
                const phase = !p ? "准备更新…" : p.stage === "install" ? "正在安装插件更新…" : p.stage === "verify" ? "正在校验安装包…" : "正在下载更新";
                return createElement("div",{role:"status",style:{...styles.message,display:"flex",alignItems:"center",gap:8,flexWrap:"wrap"}},
                    phase+(p?.source ? " · "+p.source : ""), p?.stage === "download" && createElement("progress",{max:p.size,value:p.received,"aria-label":"插件下载进度",style:{maxWidth:"38%"}}),
                    p?.stage === "download" && Math.floor(p.received*100/p.size)+"% · "+(p.received/1048576).toFixed(2)+" / "+(p.size/1048576).toFixed(2)+" MB · "+(p.speed/1048576).toFixed(2)+" MB/s",
                    p && p.stage !== "install" && createElement("button",{type:"button",style:styles.textBtn,onClick:onCancel},"取消下载"));
            }
            const label = scope === "plugin" ? "插件" : scope === "mcp" ? "MCP" : "Skill";
            const subject = scope === "plugin" ? label : ` ${label} `;
            if (state.pending) return createElement("div", { role: "status", style: styles.message }, `正在检查${subject}更新…`);
            if (state.error) return createElement("div", { role: "alert", style: styles.error }, `${label}${scope === "plugin" ? "" : " "}更新检查失败：${state.error}`);
            const report = state.result;
            if (scope === "plugin") {
                const message = report.updateAvailable ? `插件有新版 v${report.latest}`
                    : report.reason === "up-to-date" ? `插件 v${report.version} 已是最新`
                        : report.hint || "当前安装方式没有可核对的发布版本";
                return createElement("div", { role: report.reason === "lookup-failed" ? "alert" : "status",
                    style:{...styles.message,display:"flex",alignItems:"center",flexWrap:"wrap",gap:12,overflowWrap:"anywhere"} }, [
                    createElement("span",{key:"version"},message+(report.updateAvailable && report.size ? " · "+(report.size/1048576).toFixed(2)+" MB · "+report.source : "")),
                    state.installError && createElement("div",{key:"install-error",role:"alert",style:styles.error},state.installError),
                    report.blocked && createElement("button",{key:"retry",type:"button",style:styles.textBtn,onClick:onRetry},"重新检查"),
                    report.updateAvailable && (report.manual || report.stale) && report.hint
                        ? createElement("div", { key: "manual-reason" }, report.hint) : null,
                    report.updateAvailable && report.notes?.length ? createElement("details",{key:"notes",style:{maxHeight:155,overflow:"auto",overflowWrap:"anywhere"}},
                        createElement("summary",{style:{cursor:"pointer"}},"本次更新内容"),
                        createElement("ul",null,report.notes.map((note,i)=>createElement("li",{key:i},note)))) : null,
                    report.updateAvailable && onLater ? createElement("button",{key:"later",type:"button",style:styles.textBtn,onClick:onLater,title:"一小时后再次提醒"},"稍后提醒") : null,
                    report.updateAvailable
                        ? skillSourceLink({ item: { pageUrl: report.releaseUrl }, name: `查看 v${report.latest} 的更新说明`, key: "release" }) : null,
                ]);
            }
            const skipped = scope === "skill" ? Object.values(report.skipped).reduce((sum, count) => sum + count, 0)
                : report.entries.filter(row => !row.detectable).length;
            const changed = scope === "skill" ? report.entries.filter(row => row.status === "changed").length : 0;
            const unpinned = scope === "mcp" ? report.entries.filter(row => row.unpinned && !row.error).length : 0;
            const failed = report.failed;
            const current = report.checked - failed - report.updatable - unpinned;
            const summary = `${label} 更新检查完成 · ${report.checked} 项可检查 · ${current} 项已是最新 · ${report.updatable - changed} 项有新版`
                + (changed ? ` · ${changed} 项上游目录有变更` : "")
                + (unpinned ? ` · ${unpinned} 项未固定版本` : "")
                + (failed ? ` · ${failed} 项失败` : "")
                + (skipped ? ` · ${skipped} 项跳过` : "")
                + (report.rootErrors?.length ? ` · ${report.rootErrors.length} 个目录读取失败` : "");
            const actions = scope === "skill" ? report.actions || [] : [];
            const available = actions.filter(row => row.canUpdate).length;
            const rollback = actions.filter(row => row.canRollback).length;
            const details = [
                ...report.entries.map(row => {
                    let outcome = row.error;
                    if (!outcome) {
                        if (scope === "mcp" && !row.detectable) {
                            const reason = row.reason === "not launched through a package runner"
                                ? "启动配置未使用可比较版本的软件包运行器"
                                : row.reason || "缺少可比较的版本信息";
                            outcome = "已跳过 · " + reason;
                        } else if (row.status === "changed") outcome = "上游目录有变更";
                        else if (row.updateAvailable || row.status === "newer") outcome = `${row.current ?? "未固定版本"} → ${row.latest}`;
                        else if (row.unpinned) outcome = `启动配置未固定版本（上游 v${row.latest}）`;
                        else if (row.status === "current" && row.source === "github") outcome = `与上游目录一致（安装提交 ${row.current}）`;
                        else outcome = `已是最新（${row.current ?? row.latest}）`;
                    }
                    return `${row.name}${row.rootLabel ? `（${row.rootLabel}）` : ""}：${outcome}`;
                }),
                ...Object.entries(report.skipped ?? {}).map(([reason, count]) => `${reason} · ${count} 项`),
                ...(report.skippedEntries ?? []).map(row => row.name + "（" + row.rootLabel + "） · " + row.reason),
                ...(report.rootErrors ?? []).map(root => `${root.label}：${root.error}`),
            ];
            const classify = row => {
                if (row.error) return "失败";
                if (scope==="mcp" && !row.detectable) return "跳过";
                if (row.status==="changed" || row.status==="newer" || row.updateAvailable) return "可更新";
                return row.unpinned ? "未固定版本" : "已是最新";
            };
            const groups = details.map((_,i)=>i<report.entries.length ? classify(report.entries[i]) : i>=details.length-(report.rootErrors?.length||0) ? "目录异常" : "跳过");
            const filters = [["全部",report.checked+skipped],["可更新",report.updatable],["已是最新",current],["失败",failed],["跳过",skipped],["未固定版本",unpinned],["目录异常",report.rootErrors?.length]];
            const selected = filters.some(([key,count])=>key===category && count) ? category : "全部";
            return createElement("div", { style: styles.message }, [
                createElement("div", { key: "summary", role: "status", style: { display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" } }, [
                    report.changed ? "技能目录已变化，请重新检查更新。" : summary,
                    available || actions.some(row => row.reason) ? createElement("button", { key: "apply", type: "button", className: "omkt-primary",
                        style: styles.smallPrimary, onClick: () => onChange("update") }, available ? "更新 Skill（" + available + "）" : "查看处理建议") : null,
                    rollback ? createElement("button", { key: "rollback", type: "button", className: "omkt-btn omkt-btn-outline",
                        style: styles.outlineBtn, onClick: () => onChange("rollback") }, "回滚 Skill（" + rollback + "）") : null,
                ]),
                !report.changed && details.length ? createElement("details", { key: "details" }, [
                    createElement("summary", { key: "label" }, "查看检查详情"),
                    createElement("div",{key:"filters",className:"omkt-facets"},filters.filter(([k,count])=>!!count||k==="全部").map(([k,count])=>
                        createElement("button",{key:k,type:"button","aria-pressed":selected===k,onClick:()=>setCategory(k)},k+" "+count))),
                    failed>0 && onRetry && createElement("button",{key:"retry",type:"button",style:styles.textBtn,onClick:onRetry},"重新检查 "+label+" 更新"),
                    createElement("ul", { key: "rows", style: { maxHeight: "min(32vh, 240px)", overflowY: "auto", overflowWrap: "anywhere" } },
                        details.filter((_,i)=>selected==="全部"||selected===groups[i]).map((line, i) => createElement("li", { key: i }, line))),
                ]) : null,
            ]);
        }

        function SkillCard({ skill, busy, onOpen, onReveal, onRemove, rootLabel, usageLabel, usage, available, initial }) {
            const meta = [Number.isFinite(skill.files) ? `${skill.files} 个文件` : "", byteText(skill.bytes)].filter(Boolean).join(" · ");
            const category = SKILL_CATEGORY_LABELS[skill.marketCategory] ?? "—";
            return createElement("div", { className: "omkt-skillcard omkt-listrow omkt-skill-columns", style: styles.skillCard, "data-skill-initial": initial }, [
                createElement("div", { key: "identity", style: { display: "flex", gap: 12, alignItems: "center", minWidth: 0 } }, [
                createElement(SkillIcon, { key: "icon", item: skill, size: 36 }),
                createElement("div", { key: "main", style: styles.skillMain }, [
                    skillSourceLink({ item: skill, name: skill.name, style: styles.skillName })
                        ?? createElement("button", { key: "name", type: "button", style: { ...styles.textBtn, ...styles.skillName, padding: 0, textAlign: "left" }, onClick: () => onOpen(skill) }, skill.name),
                    createElement("span", { key: "mobile-source", className: "omkt-reg-mobile", style: styles.hint }, rootLabel || skill.root),
                    skill.description ? createElement("div", { key: "desc", style: styles.skillDesc, title: skill.description+" · "+meta }, skill.description) : null,
                    createElement("span",{key:"files",className:"omkt-visually-hidden"},meta),
                ]),
                ]),
                createElement("span", { key: "source", className: "omkt-listmeta", style: { ...styles.listMeta, fontSize: 14 } }, createElement("span", { style: { padding: "3px 9px", borderRadius: 6, background: MCP_SOFT, display: "inline-block" } }, rootLabel || skill.origin || skill.root)),
                createElement("span", {key:"category",className:"omkt-category",title:"按名称和描述自动分类"},category),
                createElement("span", {key:"version",className:"omkt-version",title:skill.version},skill.version || "—"),
                usageLabel ? createElement("span", {key:"count",className:"omkt-recent"}, usageLabel) : recentUsage(usage,available,true),
                createElement("div", { key: "actions", style: styles.skillActs }, [
                    createElement("button", { key: "open", type: "button", className: "omkt-btn omkt-btn-text", style: { ...styles.textBtn, color: T.brand }, onClick: () => onOpen(skill) }, "查看"),
                    createElement(ActionMenu, { key: "more", label: `${skill.name} 更多操作` }, [
                        createElement("button", { key: "reveal", type: "button", style: styles.textBtn, disabled: busy, onClick: () => onReveal(skill) }, "打开目录"),
                        onRemove ? createElement("button", { key: "remove", type: "button", style: { ...styles.textBtn, color: T.red }, disabled: busy, onClick: () => onRemove(skill) }, "移除") : null,
                    ]),
                ]),
            ]);
        }

		function SkillDrawer({ skill, rootLabel, onClose, onReveal, onRemove }) {
			const [closing, setClosing] = useState(false);
			const close = () => {
				if (closing) return;
				setClosing(true);
				onClose();
			};
			const row = (label, value) => (value
				? createElement("div", { key: `kv-${label}`, style: styles.detailRow }, [
					createElement("span", { key: "k", style: styles.detailKey }, label),
					createElement("span", { key: "v", style: styles.detailValue }, value),
				])
				: null);
			const size = Number.isFinite(skill.files) ? `${skill.files} 个 · ${byteText(skill.bytes)}` : "";
			const sub = [rootLabel, skill.origin, size].filter(Boolean).join(" · ");
			const dirName = typeof skill.dir === "string"
				? skill.dir.split(/[\\/]/).filter(Boolean).pop() || ""
				: "";
			return createElement("div", {
				className:"omkt-scrim", style: styles.overlay,
				onClick: (event) => { if (event.target === event.currentTarget) close(); },
			}, [
				createElement("div", {
					key: "c", className: "omkt-panel", "data-sheet":true, style: styles.detailPanel,
					role: "dialog", "aria-label": `skill ${skill.name}`,
				}, [
					// The head is the MCP detail head: portrait tile, name, badges,
					// then the one line that says where the folder lives. Both cards
					// open from the same kind of tile and must read as one product.
					createElement("div", { key: "h", style: styles.skillCardHead }, [
						createElement("div", { key: "id", style: styles.skillCardId }, [
							createElement(SkillIcon, { key: "a", item: skill, size: 40 }),
							createElement("div", { key: "t", style: styles.skillCardNames }, [
								createElement("div", { key: "n", style: styles.skillCardName }, skill.name),
								createElement("div", { key: "s", style: styles.skillCardSub, title: skill.dir }, sub),
							]),
						]),
						createElement("button", {
							key: "c", type: "button", className: "omkt-btn omkt-btn-outline",
							style: styles.textBtn, onClick: close,
						}, "关闭"),
					]),
					skill.description
						? createElement("p", { key: "d", style: styles.detailDesc }, skill.description)
						: null,
					// Same labels the prototype card uses, in its order; 主页 only
					// when the frontmatter actually carries one.
					createElement("div", { key: "f", style: styles.detailFacts }, [
						row("名称", skill.name),
						row("版本", versionText(skill.version)),
						row("作者", skill.author),
						row("许可", skill.license),
						row("来源", skill.origin),
						row("目录", skill.dir),
						row("安装来源", skill.marketId),
						row("合并显示于", skill.copyOf),
						row("图标读取问题", skill.iconIssue),
						row("来源网页", skillSourceLink({ item: skill, name: "打开网页" })),
						row("更新", skill.modifiedAt ? String(skill.modifiedAt).slice(0, 10) : ""),
					]),
					// We know how many files and how big, not their names — so the
					// block shows exactly that instead of inventing a listing.
					createElement("div", { key: "tree", style: styles.skillBlock }, [
						createElement("div", { key: "l", style: styles.skillBlockLab }, "目录结构"),
						createElement("div", { key: "t", style: styles.skillTree },
							`${dirName || "skill"}/\n  ${Number.isFinite(skill.files) ? skill.files : 0} 个文件 · ${byteText(skill.bytes)}`),
					]),
					createElement("div", { key: "hint", style: styles.skillHint }, [
						createElement("span", { key: "c", style: styles.skillHintChip }, "需重启 DSH"),
						createElement("span", { key: "t" },
							"这里展示的是磁盘上的事实：frontmatter、文件数、修改时间。宿主在会话启动时才读这些目录，新增或改完需要重启 DSH 才会被新会话看到。"),
					]),
					createElement("div", { key: "foot", style: styles.skillFoot }, [
						onRemove
							? createElement("button", {
								key: "x", type: "button", className: "omkt-btn omkt-btn-outline",
								style: { ...styles.textBtn, ...styles.dangerBtn, marginRight: "auto" },
								onClick: () => onRemove(skill),
							}, "移除")
							: null,
						createElement("button", {
							key: "r", type: "button", className: "omkt-btn omkt-btn-primary",
							style: styles.accent, onClick: () => onReveal(skill),
						}, "打开目录"),
					]),
				]),
			]);
		}
		/**
		 * Confirm moving one skill into the plugin's own trash directory.
		 *
		 * One confirmation, not two: the move *is* the undo — nothing is deleted,
		 * and `skills-trash/<stamp>/` is an ordinary folder. What the sheet must
		 * not do is read like a delete, so it names the exact directory that moves
		 * and says where it goes. Two of the four roots belong to other tools; the
		 * sheet says so, because "this folder is not ours" is the fact that decides
		 * whether the click is reasonable.
		 */
		/**
		 * One market row.
		 *
		 * The same card shape as the installed list on purpose: the two pages are
		 * the same list of things, and the reader already learned to read it.
		 */
		function repositoryButton(item, onInstall, busy) {
			return createElement("button", { key: "repository", type: "button", className: "omkt-btn omkt-btn-outline",
				style: styles.outlineBtn, disabled: busy, onClick: () => onInstall(item) }, busy ? "读取中…" : "查看技能");
		}

        function StorageDialog({ onClose, onClearMarkets }) {
            const modal = useRef(null);
            const pending = useRef(false);
            const [report, setReport] = useState(null);
            const [ids, setIds] = useState([]);
            const [confirming, setConfirming] = useState(false);
            const [busy, setBusy] = useState("");
            const [notice, setNotice] = useState("");
            const [error, setError] = useState("");
            const sum = rows => byteText(rows.reduce((n, row) => n + row.bytes, 0));
            async function run(action) {
                if (pending.current) return;
                pending.current = true;
                setBusy({ scan: "正在扫描…", clean: "正在清理…", cache: "正在释放…", markets: "正在清除市场缓存…" }[action]);
                setNotice("");
                setError("");
                try {
                    if (action === "markets") {
                        const result = await api("/storage/market-cache", { method: "POST", body: JSON.stringify({ confirm: true }) });
                        if (!result.markets || !result.cache) throw new Error("宿主未返回市场缓存状态");
                        onClearMarkets();
                        setReport({ ...report, markets: result.markets, cache: result.cache });
                        setNotice("市场缓存已清除，索引和备份已保留。下次进入市场时重新加载。");
                        return;
                    }
                    if (action === "cache") {
                        const result = await api("/storage/cache", { method: "POST", body: JSON.stringify({ confirm: true }) });
                        if (!result.cache || !result.before) throw new Error("宿主未返回缓存状态");
                        onClearMarkets();
                        setReport({ ...report, cache: result.cache });
                        setNotice("已释放 " + result.before.entries + " 项缓存及 " + result.before.indexRows + " 行内存索引");
                        return;
                    }
                    setConfirming(false);
                    setIds([]);
                    setReport(null);
                    if (action === "clean") {
                        const result = await api("/storage/clean", { method: "POST", body: JSON.stringify({ confirm: true, plan: report.plan, ids }), timeoutMs: 90000 });
                        const failed = result.items.filter(row => row.error);
                        const done = result.items.filter(row => !row.error);
                        setNotice("已清理 " + done.length + " 份历史备份，共 " + sum(done));
                        if (failed.length) setError(failed.map(row => row.name + "：" + row.error).join("；"));
                    }
                    const next = await api("/storage", { timeoutMs: 90000 });
                    if (!Array.isArray(next.protectedRows) || !next.cache || !next.plan) throw new Error("存储扫描结果不完整，请重新扫描");
                    setReport(next);
                } catch (err) {
                    setError(previous => [previous, err.message].filter(Boolean).join("；"));
                } finally {
                    pending.current = false;
                    setBusy("");
                }
            }
            useEffect(() => {
                const node = modal.current;
                node.showModal();
                run("scan");
                return () => node.close();
            }, []);
            const rows = report?.items ?? [];
            const chosen = rows.filter(row => ids.includes(row.id));
            const locked = report?.walking || report?.damaged;
            const line = { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" };
            const button = (key, title, onClick, disabled, danger) => createElement("button", {
                key, type: "button", style: { ...styles.outlineBtn, ...(danger ? styles.dangerBtn : {}) },
                onClick, disabled: Boolean(busy || disabled),
            }, title);
            const detail = (key, text) => createElement("div", { key, style: styles.dialogLine }, text);
            const renderRow = row => createElement("label", { key: row.name, style: { display: "flex", alignItems: "center", gap: 10, padding: "9px 0", borderBottom: "1px solid " + T.line } }, [
                row.id && !confirming ? createElement("input", { key: "select", type: "checkbox", "aria-label": "选择 " + row.name,
                    disabled: Boolean(locked || busy), checked: ids.includes(row.id), onChange: e => setIds(e.target.checked ? [...ids, row.id] : ids.filter(id => id !== row.id)) }) : null,
                createElement("div", { key: "label", style: { flex: 1, minWidth: 0 } }, [
                    row.label + (row.issue ? " · " + row.issue : row.reason ? " · " + row.reason : row.id ? "" : " · 保留"),
                    detail("name", row.name),
                ]),
                createElement("span", { key: "size" }, byteText(row.bytes)),
            ]);
            return createElement("dialog", { ref: modal, "aria-label": "存储与缓存", onCancel: e => {
                e.preventDefault();
                if (!pending.current) onClose();
            }, style: { ...styles.dialogBox, padding: 20, color: T.text, width: "min(620px, 92vw)", maxHeight: "85vh", boxSizing: "border-box", gap: 14, fontSize: 14, overflowWrap: "anywhere" } }, [
                createElement("div", { key: "head", style: line }, [
                    createElement("strong", { key: "title", style: { fontSize: 17 } }, confirming ? "确认清理历史备份" : "存储与缓存"),
                    button("close", "关闭", onClose),
                ]),
                busy || notice ? createElement("div", { key: "notice", role: "status" }, busy || notice) : null,
                error ? createElement("div", { key: "error", role: "alert", style: styles.error }, error) : null,
                report ? createElement("div", { key: "body", style: { overflowY: "auto", minHeight: 0, paddingRight: 4 } }, confirming ? [
                    detail("warning", "将永久删除以下文件，无法通过回收站恢复。"),
                    ...chosen.map(renderRow),
                ] : [
                    createElement("div", { key: "memory", style: line }, [
                        createElement("strong", { key: "count" }, "内存缓存 · " + report.cache.entries + " 项"),
                        button("cache", "释放内存缓存", () => run("cache"), report.walking || !(report.cache.entries || report.cache.indexRows)),
                    ]),
                    detail("memory-detail", "Skill 索引已加载 " + report.cache.indexRows + " 行。释放后按需重新加载，磁盘文件保留。"),
                    report.markets && createElement("div", { key: "markets", style: line }, [
                        createElement("strong", { key: "count" }, "市场缓存 · " + sum(Object.values(report.markets))),
                        button("markets", "清除市场缓存", () => run("markets"), !report.cache.marketItems && !Object.values(report.markets).some(row => row.bytes || row.error)),
                    ]),
                    ...Object.entries(report.markets ?? {}).map(([key,row]) => detail("market-" + key,
                        (key === "mcp" ? "MCP" : "Skill") + " · " + (row.updatedAt ? byteText(row.bytes) + " · 更新于 " + new Date(row.updatedAt).toLocaleString() : "暂无缓存") + (row.error ? " · " + row.error : ""))),
                    createElement("h3", { key: "disk", style: { fontSize: 15, margin: "18px 0 4px" } }, "索引与备份"),
                    detail("policy", "只可清理超过 " + report.retentionDays + " 天的历史备份，始终保留最新一份。"),
                    locked ? detail("locked", report.walking ? "正在收录，结束后请重新扫描。" : "索引异常，请先修复。") : null,
                    ...rows.map(renderRow),
                    !rows.some(row => row.id) ? detail("empty", "暂无可清理的历史备份") : null,
                    createElement("h3", { key: "protected", style: { fontSize: 15, margin: "16px 0 5px" } }, "Skill 恢复数据 · 保留"),
                    ...report.protectedRows.map(row => detail(row.label, row.label + "　" + (row.issue || byteText(row.bytes)))),
                ]) : null,
                createElement("div", { key: "actions", style: line }, [
                    button("scan", confirming ? "返回" : "重新扫描", () => confirming ? setConfirming(false) : run("scan")),
                    report ? createElement("span", { key: "size" }, "已选 " + chosen.length + " 份 · " + sum(chosen)) : null,
                    report ? button("clean", confirming ? "确认永久删除" : "清理所选", () => confirming ? run("clean") : setConfirming(true), locked || !chosen.length, confirming) : null,
                ]),
            ]);
        }

        function SkillBatchDialog({ batch, onClose, onApply, onFinish }) {
            const modal = useRef(null);
            const running = useRef(false);
            const stop = useRef(false);
            const [query, setQuery] = useState("");
            const [selected, setSelected] = useState([]);
            const [results, setResults] = useState({});
            const [progress, setProgress] = useState("");
            const [notice, setNotice] = useState("");
            const [confirming, setConfirming] = useState(false);
            const installing = batch.action === "install";
            const rollback = batch.action === "rollback";
            const restoring = batch.action === "restore";
            const removing = batch.action === "remove";
            const managing = restoring || removing;
            const verb = { install: "安装", update: "更新", rollback: "回滚", restore: "恢复", remove: "移除" }[batch.action];
            const title = installing ? (batch.repo ? "选择仓库技能" : "批量安装本页技能") : restoring ? "Skill 回收站" : removing ? "批量移除本页技能" : verb + " Skill";
            const busy = Boolean(progress);
            useEffect(() => {
                const node = modal.current;
                node.showModal();
                return () => node.close();
            }, []);
            const rows = batch.items.filter(item => [item.id, item.name, item.dir, item.rootLabel, item.marketId, item.source].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
            const available = item => !item.installed && !results[item.id]?.ok && !item.reason;
            const visible = rows.filter(available);
            const chosen = batch.items.filter(item => selected.includes(item.id) && available(item));
            const all = visible.length > 0 && visible.every(item => selected.includes(item.id));
            const toggle = (items, value) => setSelected(before => {
                const ids = new Set(before);
                for (const item of items) {
                    if (value) ids.add(item.id);
                    else ids.delete(item.id);
                }
                return [...ids];
            });
            async function run(items) {
                if (running.current || !items.length) return;
                running.current = true;
                stop.current = false;
                setConfirming(false);
                setNotice("");
                const completed = [];
                try {
                    for (const item of items) {
                        if (stop.current) break;
                        setProgress("正在" + verb + " " + (completed.length + 1) + "/" + items.length + " · " + item.name);
                        let result;
                        try {
                            result = await onApply(item, batch);
                        } catch (error) {
                            result = { ok: false, message: String(error.message || error) };
                        }
                        completed.push({ item, result });
                        setResults(before => ({ ...before, [item.id]: result }));
                        if (result.ok) toggle([item], false);
                    }
                    setProgress("正在刷新技能列表…");
                    const done = completed.filter(entry => entry.result.ok);
                    const summary = verb + "成功 " + done.length + " 项，失败 " + (completed.length - done.length)
                        + " 项，未执行 " + (items.length - completed.length) + " 项" + (done.length ? "。重启 DSH 后生效。" : "");
                    setQuery("");
                    setNotice(summary);
                    if (done.length) await onFinish(done, batch, summary);
                } catch (error) {
                    setNotice("操作结果见下方。刷新技能列表失败：" + error.message);
                } finally {
                    running.current = false;
                    setProgress("");
                }
            }
            const button = (key, text, onClick, disabled, primary) => createElement("button", {
                key, type: "button", className: primary ? "omkt-primary" : "omkt-btn omkt-btn-outline",
                style: primary ? styles.smallPrimary : styles.outlineBtn, disabled, onClick,
            }, text);
            const displayRows = confirming ? chosen : rows;
            return createElement("dialog", { ref: modal, "aria-label": title, onCancel: e => {
                e.preventDefault();
                if (!running.current) onClose();
            }, style: { ...styles.dialogBox, color: T.text, padding: 18, width: "min(680px, 90vw)", maxHeight: "80vh", gap: 12, boxSizing: "border-box" } }, [
                createElement("div", { key: "header", style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 } }, [
                    createElement("strong", { key: "title", style: { overflowWrap: "anywhere" } }, (batch.repo || title) + " · " + batch.items.length + " 项"),
                    button("close", "关闭", onClose, busy),
                ]),
                createElement("div", { key: "hint", style: { ...styles.hint, overflowWrap: "anywhere" } }, installing
                    ? (batch.commit ? "提交 " + batch.commit.slice(0, 8) + " · " : "") + "安装到 " + batch.destination
                    : restoring ? "恢复到下方显示的原目录。目标已存在或内容发生变化时停止该项。"
                    : removing ? "仅移动勾选的安装目录。移除会影响使用该目录的工具，可在回收站恢复。副本的文件内容可能不同，请核对路径。"
                    : "将替换选中技能的整个目录，包括本地修改。原目录会保留为备份。请核对来源和路径，重启 DSH 后生效。"),
                confirming || busy ? null : createElement(SearchField, { key: "query", style: { flexShrink: 0, height: 36 },
                    label: batch.repo ? "筛选技能目录" : "筛选技能", placeholder: "按名称、来源或目录筛选", value: query, onChange: setQuery }),
                createElement("div", { key: "list", style: { overflowY: "auto", minHeight: 60, maxHeight: "46vh" } }, [
                    !displayRows.length ? createElement("p", { key: "empty" }, batch.items.length ? "没有匹配的技能" : restoring ? "回收站为空" : "此仓库中未找到 SKILL.md") : null,
                    ...displayRows.map(item => {
                        const result = results[item.id];
                        const label = batch.repo ? item.install.dir || "根目录（安装整个仓库）"
                            : managing && item.rootLabel ? item.name + " · " + item.rootLabel : item.name;
                        const target = item.latest || (item.revision ? "目录版本 " + item.revision.slice(0, 8) : "");
                        return createElement("div", { key: item.id, style: { display: "flex", alignItems: "center", gap: 12, borderBottom: "1px solid " + T.line, padding: "12px 0" } }, [
                            !confirming && available(item) ? createElement("input", { key: "check", type: "checkbox", "aria-label": "选择 " + label, disabled: busy,
                                checked: selected.includes(item.id), onChange: e => toggle([item], e.target.checked) }) : null,
                            createElement("div", { key: "info", style: { flex: 1, minWidth: 0, overflowWrap: "anywhere" } }, [
                                skillSourceLink({ item, name: label }) || createElement("strong", { key: "name" }, label),
                                installing && !batch.repo ? createElement("div", { key: "source", style: styles.hint }, item.id + (item.version ? " · " + item.version : "")) : null,
                                restoring ? createElement("details", { key: "location", style: styles.hint }, [
                                    createElement("summary", { key: "summary", style: { cursor: "pointer" } },
                                        (item.removedAt ? new Date(item.removedAt).toLocaleString("zh-CN", { hour12: false }) + " 移除 · " : "") + "回收路径"),
                                    item.source,
                                ]) : null,
                                managing ? item.marketId ? createElement("div", { key: "origin", style: styles.hint }, item.marketId) : null
                                : installing ? null : createElement("div", { key: "version", style: styles.hint }, item.marketId + " · " + (item.current || "本地版本")
                                    + (rollback ? " → 上次备份" : target ? " → " + target : "")),
                                item.dir ? createElement("div", { key: "dir", style: styles.hint }, (restoring ? "恢复到 " : "") + item.dir + (item.files ? " · " + item.files + " 个文件" : "")) : null,
                                item.reason ? createElement("div", { key: "reason", style: styles.hint }, item.reason) : null,
                                result ? createElement("div", { key: "result", role: result.ok ? "status" : "alert", style: { color: result.ok ? T.text2 : T.red, fontSize: 13 } }, result.message) : null,
                            ]),
                            item.installed || result?.ok ? createElement("span", { key: "done", style: styles.smBadge }, item.installed ? "已安装" : "已" + verb)
                                : confirming || item.reason ? null : button("one", verb, () => {
                                    if (installing) return run([item]);
                                    setSelected([item.id]);
                                    setConfirming(true);
                                }, busy, false),
                        ]);
                    }),
                ]),
                progress || notice ? createElement("div", { key: "status", role: "status", style: { ...styles.message, overflowWrap: "anywhere" } }, progress || notice) : null,
                createElement("div", { key: "footer", style: { display: "flex", gap: 10, justifyContent: "flex-end", flexWrap: "wrap" } }, busy ? [
                    button("stop", "完成当前项后停止", () => { stop.current = true; }, false),
                ] : [
                    confirming ? button("back", "返回选择", () => setConfirming(false), false)
                        : button("select", all ? "取消全选" : "全选筛选结果", () => toggle(visible, !all), !visible.length),
                    button("apply", (confirming ? "确认" : "") + verb + "所选（" + chosen.length + "）",
                        () => confirming ? run(chosen) : setConfirming(true), !chosen.length, true),
                ]),
            ]);
        }

		function SkillMarketCard({ item, installed, installing, onInstall, onOpen, onUpdate, favorite, onFavorite, query }) {
			const name = item.title ?? item.name ?? "未命名";
			const downloads = typeof item.downloads === "number" ? item.downloads : NaN;
			const stars = typeof item.stars === "number" ? item.stars : NaN;
			const installable = item.installable !== false;
			const action = item.metrics?.blocked && !installed
                ? createElement("span", { className:"omkt-issues", title:item.metrics.error }, "暂停安装")
                : onUpdate ? createElement("button",{key:"update",type:"button",className:"omkt-manage",onClick:onUpdate},"更新") : item.browseRepository
				? repositoryButton(item, onInstall, installing)
				: installed
				? createElement("span", { key: "i", style: styles.smBadge }, "已安装")
				: !installable
					? createElement("button", {
						key: "i", type: "button", disabled: true,
						style: { ...styles.smallBtn, opacity: 0.6, cursor: "default" },
						title: item.installNote ?? "这个来源只提供索引，没有可直接下载的包",
					}, "只提供索引")
					: createElement("button", {
						key: "i", type: "button", className: "omkt-primary", style: styles.smallPrimary,
						disabled: installing, onClick: () => onInstall(item),
					}, installing ? "安装中…" : "安装");
			return createElement("div", { className: "omkt-skillcard", onClick:event=>cardClick(event,onOpen), style: styles.smCard }, [
				createElement("div", { key: "t", style: styles.smTop }, [
					createElement(SkillIcon, { key: "a", item, size: 44 }),
					createElement("div", { key: "m", style: styles.smBox }, [
						skillSourceLink({ item, name, style: styles.smNm, key: "n" })
							?? createElement("div", { key: "n", style: styles.smNm, title: name }, name),
						createElement("div", { key: "s", style: styles.smSrc }, [
                    item.collection ? createElement("span",{key:"collection",className:"omkt-collection"}, "安装当前技能 · ",
                        skillSourceLink({item:{pageUrl:item.repository},name:item.collection,key:"repo"}) || item.collection)
                        : createElement("span", { key: "p", title: [skillSourceOrigin(item.source), versionText(item.version), item.category].filter(Boolean).join(" · ") }, item.author || skillSourceOrigin(item.source)),
						]),
					]),
                onFavorite && createElement("button", { key: "fav", type: "button", className: favorite ? "omkt-icon omkt-icon-on" : "omkt-icon", style: { ...styles.iconBtn, width: 24, height: 26, padding: 3, color: favorite ? "#e85570" : T.text3 }, "aria-label": favorite ? "取消收藏" : "收藏", "aria-pressed": Boolean(favorite), onClick: () => onFavorite() }, createElement(UiIcon, { name: "heart", size: 17 })),
                createElement("button",{key:"detail",type:"button",style:styles.textBtn,"aria-label":"查看 "+name+" 详情",onClick:onOpen},createElement(UiIcon,{name:"more"})),
				]),
				createElement("p", { key: "d", style: styles.smDesc }, highlighted(item.summary || item.descriptionError || "来源未提供描述",query)),
				createElement("div", { key: "f", style: styles.smFoot }, [
                    createElement("span", { key: "category", style: styles.tag }, SKILL_CATEGORY_LABELS[skillCategoryOf(item)]),
                    createElement("span", { key: "source",className:"omkt-foot-source", style: styles.smN, title: skillSourceOrigin(item.source) }, skillSourceLabel(item.source)),
                    Number.isFinite(downloads) && downloads >= 0 ? createElement("span", { key: "downloads", style: styles.smN, title: item.metrics?.error || (item.metrics?.at ? `统计时间 ${new Date(item.metrics.at).toLocaleString()}` : "收录时的统计") }, `↓ ${compactCount(downloads)} 次下载`) : null,
                    !(Number.isFinite(downloads) && downloads >= 0) && Number.isFinite(stars) && stars >= 0 ? createElement("span", { key: "stars", style: styles.smN, title: item.metrics?.error || (item.metrics?.at ? `统计时间 ${new Date(item.metrics.at).toLocaleString()}` : "收录时的统计") }, `★ ${compactCount(stars)}`) : null,
                    createElement("span", { key: "action", style: { marginLeft: "auto" } }, action),
                ]),
			]);
		}

		// ---- Skill 市场：每个来源自己报数，页面只负责把它说清楚 ----------------
		// ClawHub 的 /api/v1/skills 是游标分页，
		// 只有 items + nextCursor），所以「N 个可用 Skill」只在四家都报数时才敢写；
		// 否则退回「本页列了几条」，并用 + 标出哪几个源是按页给的。
        const skillSourceTint = () => ({ background: T.soft, color: T.text3, borderColor: T.line2 });

		const skillSourceLabel = (id) => SKILL_MARKET_LABELS[id] ?? id;
        // Interpret the error for readers without changing the stored diagnostic.
        // In particular, a plain 403 is not evidence of rate limiting.
        function skillSourceErrorMessage(row, fallback) {
            const raw = String(row?.error ?? "");
            const github = ["official", "github"].includes(row?.id);
            if (github && /secondary rate limit|abuse detection/i.test(raw)) {
                return "GitHub 请求过于频繁，已被暂时限制。请暂停刷新，稍后再试。";
            }
            if (github && /API rate limit exceeded/i.test(raw)) {
                return "GitHub 的访问次数已用完。请稍后重试；也可在「MCP → 已注册 → GitHub 访问」中检测本机登录或配置 Token。";
            }
            if (/\b401\b|bad credentials/i.test(raw)) {
                return "身份验证未通过。请检查该来源的登录状态或访问凭据。";
            }
            if (/\b429\b|too many requests|rate limit/i.test(raw)) {
                return "请求过于频繁，来源暂时限制了访问。请稍后再试。";
            }
            if (/\b403\b/.test(raw)) {
                return "来源拒绝了本次访问。请检查访问权限，或稍后重试。";
            }
            if (/\b5\d{2}\b/.test(raw)) {
                return "来源服务器暂时异常，请稍后重试。";
            }
            if (/timeout|timed out|超时/i.test(raw)) {
                return "连接来源超时，请检查网络后重试。";
            }
            if (/fetch failed|ENOTFOUND|ECONN|EAI_AGAIN|network|网络/i.test(raw)) {
                return "暂时无法连接来源，请检查网络或代理设置后重试。";
            }
            return fallback || "获取技能列表失败，请稍后重试；可展开查看原始错误。";
        }

		// Where a source actually comes from. The short label above is fine inside a
		// chip ("官方 19"); on a card the reader wants to know *which* official list.
		const SKILL_SRC_ORIGIN = {
			official: "anthropics/skills",
			skillhub: "SkillHub",
			clawhub: "ClawHub",
			github: "GitHub",
		};
		const skillSourceOrigin = (id) => SKILL_SRC_ORIGIN[id] ?? skillSourceLabel(id);

		// Eight buckets that every source can land in. SkillHub publishes a real
		// category, ClawHub publishes free-form topics (the same idea spelled three
		// ways: "Web Search" / "web-search" / "search-the-web"), and anthropics and
		// GitHub publish nothing at all — so the last two are read by keyword. The
		// table is here rather than in the host because it is a reading aid: the
		// host keeps reporting what it was told, this decides where it goes.
		const SKILL_CATEGORIES = [
			["dev", "开发编程"],
			["search", "搜索与检索"],
			["office", "办公与文档"],
			["content", "内容创作"],
			["data", "数据分析"],
			["knowledge", "知识与笔记"],
			["agent", "自动化与智能体"],
			["other", "其他"],
		];
		const SKILL_CATEGORY_LABELS = Object.fromEntries(SKILL_CATEGORIES);
		const skillCategoryOf = item => Object.hasOwn(SKILL_CATEGORY_LABELS, item?.marketCategory) ? item.marketCategory : "other";
		/**
		 * One source's count, and whether it is a real total.
		 *
		 * Errors say so instead of showing a number that only means "we have no
		 * idea" — an unreachable source is a different fact from a small one.
		 */
		function skillMarketSourceSize(row) {
			if (!row) return { text: "?", exact: false };
			const featured = Number(row.featured) > 0 ? " · 内置 " + compactCount(row.featured) : "";
			if (row.error) return { text: (featured ? "实时查询暂不可用" : "暂不可用") + featured, exact: false };
			// The upstream total and our own row count are two facts, not one:
			// `total` is the population (when the source publishes it), `indexed`
			// is what the local index holds. Printing the second as the first is
			// the exact lie the "+" exists to avoid.
			const indexed = Number(row.indexed);
			const held = Number.isFinite(indexed) && indexed > 0 ? " · 已收录 " + compactCount(indexed) : "";
			if (Number.isFinite(row.total)) return { text: compactCount(row.total) + held + featured, exact: true };
			return { text: compactCount(Number(row.count) || 0) + "+" + held + featured, exact: false };
		}
		function skillMarketTotals(data) {
			const sources = Array.isArray(data && data.sources) ? data.sources : [];
			const items = Array.isArray(data && data.items) ? data.items : [];
			const sizes = sources.map(skillMarketSourceSize);
			const exact = sources.length > 0 && sizes.every((size) => size.exact);
			// What the local index holds, summed over the sources that report it.
			// Kept apart from `total` for the same reason as the per-source chip.
			const indexed = sources.reduce((sum, row) => sum + (Number(row.indexed) || 0), 0);
			// `count` is what the page is listing; `total` is the whole market as far
			// as anyone tells us: per source its total when reported, else the page
			// it just handed over. `totalExact` says whether that sum is a real
			// total or only a lower bound.
			const count = exact
				? sources.reduce((sum, row) => sum + row.total, 0)
				: items.length;
			const total = sources.reduce(
				(sum, row) => sum + (Number.isFinite(row.total) ? row.total : Number(row.count) || 0),
				0,
			);
			return { sources, items, sizes, exact, count, indexed, total, totalExact: exact };
		}
		const skillMarketTotalLabel = (data) => {
			const totals = skillMarketTotals(data);
			const upstream = compactCount(totals.total) + (totals.totalExact ? "" : "+");
			// Once the local index holds rows, the tab says both numbers: the
			// population the sources claim, and how much of it is on this machine.
			return totals.indexed > 0 ? upstream + " · 收录 " + compactCount(totals.indexed) : upstream;
		};

		/**
		 * The wide cards highlight the first two ranked rows from the same list, not a second
		 * request — the tab has one budget and this spends no extra.
		 */
        function SkillMarketDetail({ item, root, installed, action, busy, onInstall, onChange, onClose }) {
            const { sheet, tabs, section } = useSheet(onClose);
            const name = item.title || item.name;
            const source = publicPageUrl(item.pageUrl) || publicPageUrl(item.repository);
            const summary = item.summary || item.descriptionError || "来源未提供描述";
            return createElement("div",{className:"omkt-scrim",style:styles.overlay,onClick:e=>{if(e.target===e.currentTarget)onClose();}},
                createElement("div",{className:"omkt-panel",role:"dialog","aria-modal":true,"aria-label":name+" 详情","data-sheet":true,ref:sheet,style:styles.detailPanel},[
                    createElement("div",{key:"head",style:styles.detailIdentity},[
                        createElement(SkillIcon,{key:"icon",item,size:48}),
                        createElement("div",{key:"name",style:styles.cardLeft},[
                            createElement("strong",{key:"title",style:styles.detailTitle},name),
                            createElement("span",{key:"by",style:styles.detailSub},item.author||item.collection||skillSourceLabel(item.source))
                        ]),
                        createElement("button",{key:"close",type:"button",style:styles.outlineBtn,onClick:onClose},"关闭")
                    ]),
                    createElement("div",{key:"links",style:styles.detailLinks},
                        LinkChip({href:source,label:"来源主页 ↗"}),
                        item.repository!==source && LinkChip({href:publicPageUrl(item.repository),label:"项目仓库 ↗"})),
                    tabs(["概览","使用说明","版本记录","安装配置"]),
                    createElement("div",{key:"body",className:"omkt-sheet-body"},[
                        section("概览",createElement("p",null,summary),
                            DetailRow("分类",SKILL_CATEGORY_LABELS[skillCategoryOf(item)]),
                            DetailRow("来源",skillSourceOrigin(item.source)),
                            DetailRow("版本",versionText(item.version)||"未提供"),
                            DetailRow("安装状态",installed?"已安装至 "+root:"当前目录未安装"),
                            Number.isFinite(item.downloads)&&DetailRow("下载量",String(item.downloads)),
                            Number.isFinite(item.stars)&&DetailRow("Star",String(item.stars))),
                        section("使用说明",createElement("p",null,summary),
                            createElement("p",null,item.installNote || (item.browseRepository?"选择仓库内的技能并确认安装。":"安装后重启 DSH，在新会话中按技能说明使用。")),
                            LinkChip({href:source,label:"查看完整使用说明 ↗"})),
                        section("版本记录",DetailRow("目录版本",item.version || "未提供"),
                            action && DetailRow("已安装版本",action.current || "未记录"),
                            action && DetailRow("上游版本",action.latest || action.revision || "未提供"),
                            action?.reason && createElement("p",{role:"status"},action.reason),
                            action?.canRollback && createElement("button",{type:"button",style:styles.button,onClick:()=>onChange("rollback")},"回滚版本"),
                            installed && !action && createElement("p",null,"请通过检查 Skill 更新查看最新检查结果。")),
                        section("安装配置", DetailRow("目标目录",root),DetailRow("来源标识",item.id),
                            createElement("p",null,"可在市场顶部更改安装目录。安装前请核对技能文件和来源。"))
                    ]),
                    createElement("div",{key:"actions",className:"omkt-sheet-actions",style:styles.detailActions},
                        installed && action?.canUpdate ? createElement("button",{type:"button",style:styles.smallPrimary,onClick:()=>onChange("update")},"更新") :
                        installed ? "已安装" : item.metrics?.blocked ? createElement("span",{className:"omkt-issues"},"暂停安装 · "+item.metrics.error) : item.browseRepository || item.installable!==false ?
                        createElement("button",{type:"button",style:styles.smallPrimary,disabled:busy,onClick:onInstall},item.browseRepository?"选择技能":"安装至 "+root) : "只提供索引")
                ]));
        }

        function SkillMarketHero({ item, reason, alt, installed, installing, onInstall, onOpen }) {
            const name = item.title ?? item.name ?? "未命名";
            const titleStyle = { ...styles.smHTitle, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" };
            return createElement("div", { className: "omkt-skillhero", onClick:event=>cardClick(event,onOpen), "data-warm":alt, style: { ...styles.smHero, boxSizing: "border-box" } }, [
            createElement(RecommendationArt,{key:"art",warm:alt},createElement(SkillIcon,{item,size:56})),
            createElement("div",{key:"eyebrow",className:"omkt-kicker",title:reason},createElement(UiIcon,{name:"sparkle",size:15}), reason ? "为你推荐" : alt ? "推荐技能" : "精选技能"),
            createElement("div",{key:"main",className:"omkt-pick"},[
                        skillSourceLink({ item, name, style: titleStyle }) ?? createElement("div", { key: "name", style: titleStyle, title: name }, name),
                        createElement("div", { key: "summary", style: styles.smHDesc, title: item.summary }, item.summary || item.descriptionError || "来源未提供描述"),
                createElement("div",{ key:"buttons",className:"omkt-pick-actions"},[
                    createElement("button",{key:"detail",type:"button",onClick:onOpen,"aria-label":"查看 "+name+" 详情"},"查看详情 →"),
                    item.browseRepository ? repositoryButton(item, onInstall, installing)
                        : installed ? createElement("span", { key: "installed", style: styles.smBadge }, "已安装")
                        : item.metrics?.blocked ? createElement("span",{key:"blocked",className:"omkt-issues",title:item.metrics.error},"暂停安装")
                        : item.installable === false ? createElement("span", { key: "index", style: styles.smN, title: item.installNote }, "只提供索引")
                            : createElement("button", { key: "install", type: "button", className: "omkt-primary", style: styles.smallPrimary, disabled: installing, onClick: () => onInstall(item) }, installing ? "安装中…" : "安装"),
                ]),
                ]),
            ]);
        }

		/**
		 * Each Skill source reports its own counts and failures.
		 */
		function SkillMetricStatus({ note, onRetry }) {
            if (!note.failures) return createElement("span", { role:"status", style:styles.hint }, note.message);
            return createElement("details", { className:"omkt-issues", style:{ maxWidth:"100%", padding:"6px 10px" } },
                createElement("summary", { style:{cursor:"pointer"} }, createElement("span",{role:"status"},note.message)),
                createElement("ul", { style:{paddingLeft:18,maxHeight:210,overflowY:"auto",margin:"6px 0"} },
                    note.failures.map(({item,error}) => {
                        const name = item.title || item.name || item.id;
                        const source = skillSourceLabel(item.source);
                        const reason = skillSourceErrorMessage({id:item.source,error},error);
                        return createElement("li",{key:item.id,style:{marginBottom:5}},
                            skillSourceLink({item,name,style:{fontWeight:600}}) || createElement("strong",{style:{display:"block"}},name),
                            (reason.startsWith(source) ? "" : source+" · ")+reason,
                            reason !== error && createElement("details",null,createElement("summary",null,"原始错误"),error));
                    })),
                createElement("button",{type:"button",style:styles.outlineBtn,onClick:()=>onRetry(note.failures.map(row=>row.item),note.listingId)},"只重试失败项"));
        }

        function SkillMarket({ onRetryMetrics, indexDetailsOpen, setIndexDetailsOpen, controls, recommendations, updateActions, onChange, installRoot, roots, onInstallRoot, onBatch, feedback, metricNote, data, error, busy, query, appliedQuery, onQuery, onSearch, onRefresh, installing, installed, onInstall, source, onSource, category, onCategory, page, pageSize, onPage, onPageSize, index, walk, walkBusy, fullSel, onFullSel, onWalk, sort = "default", onSort }) {
			// Per-source slice vs full, as recorded by the walk that wrote the file.
            const [installOpen, setInstallOpen] = useState(false);
            const scroll = useRef(null);
            useEffect(() => {
                if ((indexDetailsOpen || walk) && scroll.current) scroll.current.scrollTop = 0;
            }, [indexDetailsOpen, Boolean(walk)]);
            const modes = (index && index.modes) || {};
			const totals = skillMarketTotals(data);
			const { sources, items, sizes, exact, count } = totals;
			const paging = data?.paging;
            const categoryCounts = paging?.categories && new Map(Object.entries(paging.categories));
            if (categoryCounts) categoryCounts.set("all", [...categoryCounts.values()].reduce((total,n)=>total+n,0));
			const indexed = paging?.mode === "index";
			const installedIds = Array.isArray(installed) ? installed : [];
			const searching = String(appliedQuery ?? "").trim().length > 0;
			const pageCount = Math.max(1, Math.ceil((paging?.matched ?? items.length) / pageSize));
			const safePage = paging ? Math.floor(paging.offset / paging.limit) : Math.min(page, pageCount - 1);
			const rows = paging ? items : items.slice(safePage * pageSize, (safePage + 1) * pageSize);
            const [detailId, setDetailId] = useState(null);
            const detail = rows.find(item=>item.id===detailId) || data?.recommendationCandidates?.find(item=>item.id===detailId);
            const preferences = controls.preferences;
            const openItem = item => { setDetailId(item.id); preferences.record("view",item); };
            const favorites = new Set(preferences.profile.favorites.map(row=>row.id));
            const actions = new Map((updateActions || []).map(row=>[row.marketId,row]));
            const canUpdate = item => installedIds.includes(item.id) && actions.get(item.id)?.canUpdate;
            const filtered = rows.filter(item=>includesState(controls.status,installedIds.includes(item.id),canUpdate(item)));
            const showPicks = safePage===0 && !searching && category==="all" && sort==="default" && controls.layout==="grid" && controls.status==="all";
            const batchItems = filtered.filter(item => item.installable && !item.metrics?.blocked && !item.browseRepository && !installedIds.includes(item.id));
			const cardFor = (item) => createElement(SkillMarketCard, {
				key: item.id,
				item,
                query:appliedQuery, onOpen:()=>openItem(item),
                favorite:favorites.has(item.id),
                onFavorite:preferences.supported ? ()=>preferences.request({kind:"favorite",id:item.id,enabled:!favorites.has(item.id),topics:topicsFor(item)}) : null,
                onUpdate:canUpdate(item)?()=>onChange("update",actions.get(item.id).id):null,
				installed: installedIds.includes(item.id),
				installing: installing === item.id,
				onInstall,
			});
			return createElement("div", { className: "omkt-skillpanel omkt-skill-browser", style: { ...styles.market, flexBasis: 0, gap: 6 } }, [
                createElement("div", { key: "scroll", ref:scroll, "data-omkt": "scroller", style: styles.marketScroll }, [
                createElement("div", { key: "controls", className: "omkt-skill-tools" }, [
				createElement("div", { key: "stick", style: styles.smSticky }, [
                    createElement(MarketToolbar, { key: "toolbar", skill: true, refreshHint:metricNote?.message,
                    installation:createElement("button",{key:"install-options",type:"button",style:{...styles.button,maxWidth:165,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"},
                        title:roots?.find(entry=>entry.id===installRoot)?.dir || "安装目录与批量安装", "aria-expanded":installOpen,
                        onClick:()=>setInstallOpen(value=>!value)}, "安装到 "+(roots?.find(entry=>entry.id===installRoot)?.label || "本插件")+" ▾"), controls, counts:categoryCounts, suggestions:items.slice(0,3).map(row=>row.title || row.name).filter(Boolean), query, onQuery, onSearch, busy,
                        source: source || "all", sources: [["all", "全部来源"], ...Object.keys(SKILL_MARKET_LABELS).map(id => [id, skillSourceLabel(id)])], onSource,
                        category: category || "all", categories: [["all", "全部分类"], ...SKILL_CATEGORIES], onCategory,
                        sort, onSort, sorts: [["default", "热门排序（默认）"], ["name", "名称 A–Z"]], onRefresh,
                    }),
                    createElement("div", { key: "warn", hidden:!installOpen, style: { display: installOpen ? "flex" : "none", gap: 12, alignItems: "center", padding: "3px 8px", borderTop: `1px solid ${T.line2}`, flexWrap: "wrap", color: T.text2, fontSize: 14 } }, [
                        createElement(UiIcon, { key: "info", name: "info", size: 16 }),
                        createElement("span", { key: "text" }, roots?.length ? "安装到" : "安装到本插件目录"),
                        roots?.length ? createElement("select", { key: "target", "aria-label": "选择安装目录", className: "omkt-select", value: installRoot,
                            style: { color: T.text, background: T.cardBg, maxWidth: "100%", borderRadius: 6, border: "1px solid " + T.line, padding: "3px 6px" },
                            disabled: Boolean(installing), title: roots.find(entry => entry.id === installRoot)?.dir, onChange: e => onInstallRoot(e.target.value) },
                            roots.map(entry => createElement("option", { key: entry.id, value: entry.id, title: entry.dir }, entry.label))) : null,
                        createElement("span", { key: "restart", style: { overflowWrap: "anywhere" } }, installRoot && installRoot !== "plugin"
                            ? roots.find(entry => entry.id === installRoot)?.dir : "重启 DSH 后在新会话中加载。"),
                        batchItems.length && onBatch ? createElement("button", { key: "batch", type: "button", style: { ...styles.textBtn, color: T.brand },
                            disabled: Boolean(installing), onClick: () => onBatch(batchItems) }, "批量安装") : null,
                    ]),
				error ? createElement("div", { key: "e", style: styles.error }, error) : null,
				createElement("details", { key: "metadata", "data-omkt": "index-details", className: "omkt-index-details", style: styles.sourceBox, open: Boolean(walk) || indexDetailsOpen }, [
                    createElement("summary", { key: "summary", style: { cursor: walk ? "default" : "pointer", color: T.text2 }, onClick: event => { event.preventDefault(); if (!walk) setIndexDetailsOpen(false); } }, `来源与本地索引 · ${sources.length} 个来源${index?.stale ? " · 索引已过期" : ""}${walk ? " · 正在收录" : ""}`),
                    createElement("div", { key: "s", style: { ...styles.smStat, paddingTop: 8 } }, [
					createElement("span", { key: "n" }, !data
						? "还没读过市场"
						: indexed
							? compactCount(Number(paging.matched) || 0) + " 行匹配（本地索引 " + compactCount(Number(paging.rows) || 0) + " 行）"
							: exact
								? compactCount(count) + " 个可用 Skill"
								: (paging?.matched ?? count) + " 个已列出（各源首屏）"),
					// The pager's range is the fetched window, not the catalog the tab
					// counts. Spell that out or the numbers look like a bug.
					createElement("span", { key: "p" }, !paging && count && items.length
						? " · 翻页只在这 " + items.length + " 条之内"
						: ""),
					sources.length && sizes.some((size) => size && !size.exact)
						? createElement("span", { key: "x" }, " · 带 + 的来源按页给，没有总数")
						: null,
					createElement("span", { key: "c", style: styles.smChips }, sources.map((row, index) => {
						const label = skillSourceLabel(row.id) + " " + (sizes[index]?.text ?? "?");
						// The walkable sources are the choice: a slice (the default) or
						// everything the upstream has. Official is fixed and stays a label,
						// and a failed source has to keep carrying its reason, so it is
						// never turned into a button.
						if (!onWalk || row.error || !["skillhub", "clawhub", "github"].includes(row.id)) {
							return createElement("span", {
								key: row.id,
								style: row.error
									? { ...styles.smSrcPill, ...styles.marketChipBad }
									: { ...styles.smSrcPill, ...skillSourceTint(row.id) },
								title: row.error ? skillSourceErrorMessage(row) : (row.total
									? (Number.isFinite(Number(row.minStars))
										? "上游报的总数（只算 ≥" + row.minStars + " 星的仓库）"
										: "上游报的总数")
									: "上游按页给，只有本页条数"),
							}, label);
						}
						const selected = Array.isArray(fullSel) && fullSel.includes(row.id);
						const modeFull = modes && modes[row.id] === "full";
						return createElement("button", {
							key: row.id,
							type: "button",
							style: {
								...styles.smSrcPill,
								...skillSourceTint(row.id),
								cursor: walkBusy ? "progress" : "pointer",
								outline: selected ? "2px solid #4d6bfe" : "none",
								outlineOffset: "1px",
								opacity: selected ? 1 : 0.82,
							},
							disabled: Boolean(walkBusy),
							"aria-pressed": selected ? "true" : "false",
							title: selected
								? "已选全量收录，再点一下取消（回到切片）"
								: modeFull
									? "上次选择了全量收录，点击加入本次全量收录"
									: "点一下选择「全量收录」：把该源收到底，而不是只收切片",
							onClick: () => onFullSel && onFullSel(row.id),
						}, label + (selected ? " · 全量" : modeFull ? " · 上次选全量" : ""));
					})),
				]),
                index?.truncations?.length ? createElement("details", { key: "coverage-gaps", style: { fontSize: 13, color: T.text2, overflowWrap: "anywhere" } }, [
                    createElement("summary", { key: "caption", style: { cursor: "pointer" } }, `上次索引有 ${index.truncations.length} 个收录范围未完成，查看原因`),
                    ...index.truncations.map(({ source, reason }, i) => createElement("div", { key: i }, skillSourceLabel(source) + " · " + reason)),
                ]) : null,
				// The local index: what it holds, and the one verb that changes it.
				// It sits under the counts because it is about coverage rather than
				// about this page, and it is the only place a walk can be started.
				createElement("div", { key: "idx", style: styles.smHintRow }, [
					createElement("button", {
						key: "go", type: "button", className: "omkt-btn omkt-btn-outline",
						style: styles.outlineBtn, disabled: busy || walkBusy,
						onClick: () => onWalk && onWalk(walk ? "stop" : "start"),
					}, walk ? "停止收录" : "收录到本机"),
					createElement("span", { key: "t" }, walk
						? "正在收录：已收 " + compactCount(Number(walk.rows) || 0) + " 行 · 第 " + (Number(walk.requests) || 0) + " 次请求"
						: index
							? "本地已收录 " + compactCount(Number(index.rows) || 0) + " 行"
								+ (index.at ? " · " + String(index.at).slice(0, 16).replace("T", " ") : "")
								+ (index.partial ? " · 上次没走完：" + index.partial : "")
								// The host's answer to "would a walk add anything":
								// an old file is worth refreshing, and saying so is
								// all this page is allowed to do about it — it never
								// starts a walk on its own.
								+ (index.stale && !index.partial ? " · 索引已过期，建议重新收录" : "")
							: "还没有本地索引：收录一次后，搜索与翻页都在本机完成"),
					// Say what the next 收录 means before it costs 200 MB or two hours.
					createElement("span", { key: "sel", style: styles.smHintChip }, fullSel && fullSel.length
						? " · 已选全量：" + fullSel.map((id) => skillSourceLabel(id)).join("、")
							+ "（其余按切片）"
							// The request budget is per run: SkillHub 2,103 + ClawHub
							// 3,000 + GitHub 390 is about 5,500, over the 3,500 cap, so
							// two or more full sources cannot finish in one click.
							+ (fullSel.length > 1 ? " · 一次跑不完会接着续跑" : "")
						: " · 按切片收录（点上面带圈出的来源可选全量）"),
				]),
                ]),
				]),
				...sources.filter((row) => row.error).map((row) => createElement("div", { key: `source-error:${row.id}`, style: { ...styles.error, overflowWrap: "anywhere", margin: "6px 0" } }, [
                    createElement("div", { key: "message", role: "alert" }, `${skillSourceLabel(row.id)}暂时无法更新：${skillSourceErrorMessage(row)}`),
                    createElement("details", { key: "diagnostic", style: { color: T.text2, marginTop: 4 } }, [
                        createElement("summary", { key: "summary", style: { cursor: "pointer", fontSize: 12 } }, "查看原始错误"),
                        createElement("pre", { key: "raw", style: { whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: 120, overflow: "auto", fontSize: 12, margin: "6px 0" } }, String(row.error)),
                    ]),
                ])),
                data?.cacheError ? createElement("div", { key: "cache-error", role:"alert", style: styles.error }, data.cacheError) : null,
                busy ? createElement("div", { key: "l", style: styles.message }, data ? "正在后台更新技能…" : "正在加载技能…") : null,
                ]),
                feedback || metricNote ? createElement("div", { key: "feedback", style: { display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap", marginBottom: 8, overflowWrap: "anywhere" } }, [
                    feedback ? createElement("span", { key: "note", role: "status", style: styles.message }, feedback) : null,
                    metricNote ? createElement(SkillMetricStatus, { key:"metrics-note", note:metricNote, onRetry:onRetryMetrics }) : null,
                ]) : null,
                showPicks && createElement(Recommendations,{key:"h",rows:recommendations,onVisible:controls.loadArtwork,
                    render:(item,index,reason)=>createElement(SkillMarketHero,{
                        key:item.id, item, reason, alt:index>0, onOpen:()=>openItem(item),
                        installed:installedIds.includes(item.id), installing:installing===item.id, onInstall,
                    })}),
				!busy && !error && paging?.deferredSkillHub ? createElement("div", { key: "skillhub-deferred", style: styles.message }, [
					createElement("span", { key: "text" }, `当前混排未显示 ${compactCount(paging.deferredSkillHub)} 条 SkillHub 结果。`),
					createElement("button", { key: "view", type: "button", style: styles.textBtn, onClick: () => onSource("skillhub") }, "查看 SkillHub"),
				]) : null,
				data && !items.length && !busy && !error && !paging?.deferredSkillHub
					? createElement("div", { key: "nores", style: styles.message },
						searching ? `没有匹配「${String(appliedQuery).trim()}」的 Skill，试试换个关键词或筛选条件。` : "当前筛选没有匹配的 Skill。")
					: null,
                !filtered.length && !!rows.length && createElement("div",{key:"filtered",style:styles.message},"本页没有符合安装状态的技能。请切换页码或选择全部状态。"),
                detail && createElement(SkillMarketDetail,{key:detail.id,item:detail,root:roots?.find(r=>r.id===installRoot)?.label || installRoot,
                    installed:installedIds.includes(detail.id), action:actions.get(detail.id),busy:Boolean(installing),
                    onInstall:()=>{setDetailId(null);onInstall(detail);}, onChange:kind=>{setDetailId(null);onChange(kind,actions.get(detail.id).id);},
                    onClose:()=>setDetailId(null)}),
				createElement("div", { key: "g", className: "omkt-grid", "data-layout":controls.layout, style: styles.skillGrid }, filtered.map(cardFor)),
                ]),
				// With a local index each page arrives already paged, so `rest` is
				// never longer than one page — gating the pager on `rest.length` hid
				// it from page 2 onwards (and after any search), making rows past
				// the first page unreachable. Gate on "there is more than one page"
				// instead, which is true for both the index and the live path.
                data ? createElement(PageFooter, { key: "pager", page: safePage, pageCount, pageSize, onPage, onPageSize, marketplace:true, note: `${compactCount(paging?.matched ?? items.length)+" 个匹配 · "}${sources.length} 个来源 · ${indexed ? "本地索引" : "实时目录"}` }) : null,

			]);
		}

// ---- 「调用」 -------------------------------------------------------
		// A read-only feed of what actually ran: the MCP round trips and the
		// skill events the host recorded (lib/calls.js owns the rows and their
		// redaction). Nothing on this tab changes a configuration, so every
		// control here is a filter on what is already in the file.
		const CALL_RANGES = [["1h", "近1小时"], ["24h", "近24小时"], ["7d", "近7天"]];

// How long repeated slash references count as one 调用 (the folding window).
const CALL_MERGES = [[0, "关"], [5 * 60 * 1000, "5 分"], [30 * 60 * 1000, "30 分"]];

const callStyles = {
  scroll: { flex: "1 1 auto", minHeight: 0, minWidth: 0, overflowY: "auto", paddingRight: 2 },
  mergeGroup: { display: "flex", alignItems: "center", gap: 6, marginLeft: "auto" },
  mergeLabel: { fontSize: 14, color: T.text3 },
  hint: { display: "flex", gap: 8, flexWrap: "wrap", fontSize: 14, color: T.text3, alignItems: "center" },
  layout: { display: "flex", gap: 12, alignItems: "stretch", flex: "1 1 auto", minHeight: 0 },
  toolbar: { display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", width: "100%" },
  chip: { border: "1px solid " + T.line, background: T.cardBg, borderRadius: 999, padding: "4px 10px", fontSize: 14, font: "inherit", color: T.text2, cursor: "pointer" },
  note: { fontSize: 13, color: T.text3 },
  detail: { display: "flex", gap: 8, flexWrap: "wrap", marginTop: 4 },
  blk: { flex: "1 1 240px", minWidth: 0, display: "flex", flexDirection: "column", gap: 3 },
  blkLab: { fontSize: 13, fontWeight: 600, color: T.text2 },
  pre: { margin: 0, padding: 8, background: T.soft, borderRadius: 8, fontSize: 13, whiteSpace: "pre-wrap", wordBreak: "break-word", maxHeight: 220, overflow: "auto", color: T.text2 },
  why: { flex: "1 1 100%", fontSize: 13, color: T.text3, background: T.soft, borderRadius: 8, padding: "6px 8px" },
  empty: { border: "1px dashed " + T.line, borderRadius: 10, padding: "22px 16px", display: "flex", flexDirection: "column", gap: 6, alignItems: "center", textAlign: "center", color: T.text3 },
  emptyTitle: { fontSize: 13, fontWeight: 600, color: T.text2 },
  emptyHint: { fontSize: 14, lineHeight: 1.5, maxWidth: 460 },
};

function clockText(iso) {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return "";
  const date = new Date(at);
  const pad = (n) => String(n).padStart(2, "0");
  return pad(date.getHours()) + ":" + pad(date.getMinutes()) + ":" + pad(date.getSeconds());
}

/** null is "no result yet"; a number is milliseconds, seconds past 1000. */
function durationText(row) {
  if (row.status === "running") return "…";
  if (row.status === "lost") return "无结果";
  const ms = row.ms;
  if (!Number.isFinite(ms)) return "—";
  if (ms < 1000) return ms + " ms";
  return (ms / 1000).toFixed(1).replace(/\.0$/, "") + " s";
}

/** A small waveform, the way the prototype marks "there is nothing on the line yet". */
function callWave() {
  return createElement(
    "svg",
    { width: 44, height: 22, viewBox: "0 0 44 22", style: { color: SKILL_ACCENT, opacity: 0.6 } },
    createElement("path", {
      d: "M2 11 H8 L11 5 L15 17 L19 8 L23 14 L27 11 H42",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": 1.6,
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
    }),
  );
}

/** Everything a search may hit, lower-cased once. */
function callHaystack(row) {
  return [row.tool, row.skill, row.kind, row.session, row.note, row.name]
    .filter((part) => typeof part === "string")
    .join(" ")
    .toLowerCase();
}

function callStatus(row) {
    if (row.via === "用户引用") return "已记录";
    return { ok: "成功", fail: "失败", running: "执行中", lost: "无结果" }[row.status] ?? "未知";
}

// A recorded slash reference contributes to completion, without an elapsed time.
function callMetrics(space, data, shown, narrowed) {
    const stats = data?.stats;
    if (space === "mcp" && !narrowed && stats) {
        return { ok: stats.ok ?? 0, fail: stats.fail ?? 0, rate: Number.isFinite(stats.rate) ? stats.rate : null,
            avgMs: Number.isFinite(stats.avgMs) ? stats.avgMs : null, scope: "当前时间范围", count: stats.shown ?? shown.length };
    }
    let loaded = 0, fail = 0, references = 0, count = 0, duration = 0, timed = 0;
    for (const row of shown) {
        if (space === "skill" && row.via === "用户引用") {
            const n = Number.isInteger(row.count) && row.count > 0 ? row.count : 1;
            references += n;
            count += n;
            continue;
        }
        count++;
        if (row.status === "ok") loaded++;
        else if (row.status === "fail") fail++;
        else continue;
        if (Number.isFinite(row.ms)) { duration += row.ms; timed++; }
    }
    const ok = loaded + references;
    const settled = ok + fail;
    return { ok, loaded, fail, references, rate: settled ? Math.round(ok / settled * 1000) / 10 : null,
        avgMs: timed ? Math.round(duration / timed) : null, scope: "当前列表", count };
}

function CallDetail({ row, onClose, onDiagnostics }) {
    const reference = row.via === "用户引用";
    const isSkill = row.space === "skill";
    const name = isSkill ? row.skill || row.tool || row.name : row.tool || row.name;
    const payload = [
        createElement("div", { key: "req", style: callStyles.blk }, [
            createElement("div", { key: "label", style: callStyles.blkLab }, "请求参数"),
            createElement("pre", { key: "value", style: callStyles.pre }, row.req || "没有记录请求内容"),
        ]),
        createElement("div", { key: "res", style: callStyles.blk }, [
            createElement("div", { key: "label", style: callStyles.blkLab }, reference ? "引用记录" : row.status === "fail" ? "错误响应" : "执行结果"),
            createElement("pre", { key: "value", style: callStyles.pre }, row.status === "running" ? "正在等待结果…" : row.res || "没有记录响应内容"),
        ]),
    ];
    const facts = [
        ["会话", row.session], ["记录 ID", row.id], [isSkill ? "事件" : "连接器", isSkill ? (reference ? "命令引用" : "工具加载") : row.server],
        ["耗时", reference ? "—" : durationText(row)], [isSkill ? "触发时间" : row.status === "fail" || row.status === "lost" ? "错误" : "说明", isSkill ? clockText(row.startedAt) : row.note],
    ].filter(([, value]) => value);
    return createElement("section", { className: "omkt-call-detail", "aria-label": "执行详情", style: { margin: "7px 12px", padding: "9px 16px", borderRadius: 10, border: `1px solid ${T.line}`, background: "rgba(114,130,167,.045)", minWidth: 0 } }, [
        createElement("div", { key: "heading", style: { ...styles.toolbar, justifyContent: "space-between", gap: 6, marginBottom: 8 } }, [
            createElement("div", { key: "title", style: { ...styles.toolbar, minWidth: 0, overflowWrap: "anywhere" } }, [
                createElement("strong", { key: "name", style: { fontSize: 17 } }, isSkill ? name : "执行详情"),
                createElement(CallStatusBadge, { key: "status", row }),
            ]),
            createElement("button", { key: "close", type: "button", "aria-label": "收起执行详情", style: { ...styles.textBtn, fontSize: 18, padding: "0 6px" }, onClick: onClose }, "×"),
        ]),
        createElement("div", { key: "facts", className: "omkt-call-facts", style: { display: "grid", gap: "2px 18px", fontSize: 14, lineHeight: 1.4, overflowWrap: "anywhere" } }, facts.map(([label, value]) => createElement("div", { key: label }, [
            createElement("span", { key: "label", style: { color: T.text3, marginRight: 10 } }, label), value,
        ]))),
        isSkill && row.note ? createElement("div", { key: "note", style: { ...callStyles.why, marginTop: 8 } }, row.note) : null,
        isSkill ? createElement("details", { key: "payload", style: { marginTop: 8, fontSize: 14 } }, [
            createElement("summary", { key: "toggle", style: { color: T.brand, cursor: "pointer" } }, "请求参数与原始响应"),
            createElement("div", { key: "content", style: callStyles.detail }, payload),
        ]) : createElement("div", { key: "payload", style: { ...callStyles.detail, marginTop: 10 } }, payload),
        onDiagnostics ? createElement("button", { key: "diagnostics", type: "button", style: { ...styles.textBtn, display: "inline-flex", gap: 7, alignItems: "center", color: T.brand, marginTop: 5, paddingLeft: 0 }, onClick: onDiagnostics }, [createElement(UiIcon, { key: "icon", name: "diagnostics", size: 16 }), "查看运行诊断"]) : null,
    ]);
}

function CallStatusBadge({ row }) {
    const reference = row.via === "用户引用";
    const success = !reference && row.status === "ok";
    const failure = !reference && (row.status === "fail" || row.status === "lost");
    const dotColor = success ? T.green : failure ? T.amber : T.text4;
    // Readable host text on the tinted badge in either theme, with color carried by the dot.
    return createElement("span", { style: { display: "inline-flex", alignItems: "center", justifySelf: "start", gap: 5, whiteSpace: "nowrap", fontSize: 14, fontWeight: 500, padding: "0 7px", borderRadius: 10, color: T.text, background: success ? "rgba(36,186,98,.12)" : failure ? "rgba(255,157,0,.15)" : T.soft } }, [
        createElement("span", { key: "dot", "aria-hidden": true, style: { width: 7, height: 7, borderRadius: "50%", background: dotColor } }), callStatus(row),
    ]);
}

function CallCard({ row, open, onToggle }) {
    const isSkill = row.space === "skill";
    const name = isSkill ? row.skill || row.tool || row.name : row.tool || row.name;
    const reference = row.via === "用户引用";
    return createElement("div", { style: { background: T.cardBg, borderBottom: `1px solid ${T.line2}` } }, [
        createElement("div", { key: "row", className: isSkill ? "omkt-callrow omkt-callrow-skill" : "omkt-callrow", style: { padding: "3px 12px", ...(open ? { background: row.status === "fail" ? "rgba(255,159,0,.14)" : "rgba(69,102,233,.09)" } : {}) } }, [
            createElement("span", { key: "time", style: { fontSize: 14, color: T.text2, fontVariantNumeric: "tabular-nums" }, title: row.startedAt }, clockText(row.startedAt)),
            createElement("div", { key: "identity", style: { display: "flex", alignItems: "center", gap: 8, minWidth: 0 } }, [
                !isSkill && row.server ? createElement(ProductIcon, { key: "icon", item: { name: row.server }, size: 23 }) : null,
                createElement("div", { key: "text", style: { minWidth: 0 } }, [
                    createElement("div", { key: "name", style: { fontSize: 15, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }, title: [name, row.session].filter(Boolean).join(" / ") }, [
                        createElement("strong", { key: "resource", style: { fontWeight: 600 } }, name || "调用"),
                        row.session ? createElement("span", { key: "session", style: { fontSize: 14, color: T.text2 } }, ` / ${row.session}`) : null,
                    ]),
                    isSkill ? createElement("div", { key: "meta", className: "omkt-callmeta", style: { fontSize: 13, color: T.text3 } }, reference ? `用户引用${row.count > 1 ? ` ×${row.count}` : ""}` : "工具加载") : null,
                ]),
            ]),
            isSkill ? createElement("span", { key: "event-type", className: "omkt-eventtype", style: { fontSize: 14, color: T.text2 } }, reference ? `命令引用${row.count > 1 ? ` ×${row.count}` : ""}` : "工具加载") : null,
            createElement(CallStatusBadge, { key: "status", row }),
            createElement("span", { key: "duration", className: "omkt-callduration", style: { fontSize: 14, fontVariantNumeric: "tabular-nums", color: T.text2 } }, reference ? "—" : durationText(row)),
            createElement("button", { key: "toggle", type: "button", className: "omkt-calltoggle", "aria-expanded": open, "aria-label": `${open ? "收起" : "展开"} ${name} 请求和响应`, onClick: onToggle }, open ? "⌃" : "⌄"),
        ]),
        open && isSkill ? createElement(CallDetail, { key: "detail", row, onClose: onToggle }) : null,
    ]);
}

const CALL_VIEW_DEFAULT = { mode: "all", id: null, page: 0, limit: 5 };

function CallsPanel({ space, data, error, busy, range, onRange, merge, onMerge, query, onQuery, filter, onFilter, onExport, note, view, onView, onDiagnostics, onRetryStorage }) {
    const selectedMode = view.mode;
    const isMcp = space === "mcp";
    const rail = Array.isArray(data?.rail) ? data.rail : [];
    const rows = Array.isArray(data?.rows) ? data.rows : [];
    const needle = String(query ?? "").trim().toLowerCase();
    const shown = rows.filter((row) => (!needle || callHaystack(row).includes(needle)) && (
        selectedMode === "all" || selectedMode === "reference" && row.via === "用户引用"
        || selectedMode === "load" && row.via !== "用户引用" || selectedMode === row.status
    ));
    const metrics = callMetrics(space, data, shown, Boolean(needle) || selectedMode !== "all");
    const rangeLabel = CALL_RANGES.find(([id]) => id === range)?.[1] ?? range;
    const pageCount = Math.max(1, Math.ceil(shown.length / 6));
    const page = Math.min(view.page, pageCount - 1);
    const visible = isMcp ? shown.slice(0, view.limit) : shown.slice(page * 6, (page + 1) * 6);
    const selected = visible.find(row => row.id === view.id);
    const resetView = patch => onView({ id: null, page: 0, limit: 5, ...patch });
    const selectRow = row => onView({ id: view.id === row.id ? null : row.id });
    const chooseFilter = id => { onFilter(id); resetView(); };
    const stat = (key, label, value, hint) => createElement(key === "fail" ? "button" : "div", { key,
        ...(key === "fail" ? { type:"button", disabled:!data, "aria-pressed":selectedMode==="fail", onClick:()=>resetView({mode:selectedMode==="fail"?"all":"fail"}) } : {}), className: "omkt-callstat", style: { flex: "1 1 150px", minWidth: 136, padding: "10px 26px", borderRight: `1px solid ${T.line2}` } }, [
        createElement("div", { key: "label", style: { fontSize: 14, color: T.text3 } }, label),
        createElement("div", { key: "numbers", style: { display: "flex", flexDirection:"column",gap:2 } }, [
            createElement("strong", { key: "value", style: { fontSize: 30, fontWeight: 700, fontVariantNumeric: "tabular-nums", lineHeight: 1.25 } }, value),
            createElement("span", { key: "hint", title:hint, style: { whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis",fontSize: 13, color: T.text3 } }, hint),
        ]),
    ]);
    return createElement("div", { className: "omkt-skillpanel", style: { display: "flex", flexDirection: "column", gap: 12, flex: "1 1 auto", minHeight: 0 } }, [
        createElement(PageHeading, { key: "heading", title: isMcp ? "MCP 调用记录" : "Skill 调用记录", hint: isMcp ? "追踪工具执行与连接异常" : "查看技能加载与命令引用事件", actions: [
            createElement("div", { key: "range", className: "omkt-call-ranges", style: { display: "flex", alignItems: "center", gap: 3, padding: 2, borderRadius: 14, border: `1px solid ${T.line}`, background: T.cardBg } },
                CALL_RANGES.map(([id, label]) => createElement("button", { key: id, type: "button", style: { ...callStyles.chip, border: 0, padding: "5px 13px", fontWeight: range === id ? 600 : 500, ...(range === id ? { background: T.brand, color: "#fff" } : {}) }, "aria-pressed": range === id, onClick: () => { onRange(id); resetView(); } }, label))),
            createElement("button", { key: "export", type: "button", className: "omkt-btn", style: { ...styles.button, display: "inline-flex", gap: 8, alignItems: "center" }, title: "导出当前筛选结果", onClick: () => onExport({ rows: shown, eventFilter: selectedMode }), disabled: !data || busy }, [createElement(UiIcon, { key: "icon", name: "upload", size: 16 }), "导出记录"]),
        ] }),
        createElement("div", { key: "stats", className: "omkt-callsummary", style: { display: "flex", flexWrap: "wrap", background: T.cardBg, border: `1px solid ${T.line}`, borderRadius: 12, minHeight: 88, overflow: "hidden" } }, [
            stat("count", isMcp ? "工具调用" : "触发事件", data ? String(metrics.count) : "—", metrics.scope),
            stat("rate", isMcp ? "成功率" : "触发完成", metrics.rate === null ? "—" : isMcp ? `${metrics.rate}%` : `${metrics.ok} / ${metrics.ok + metrics.fail}`, isMcp ? `${metrics.ok} 成功 · ${metrics.fail} 失败` : `${metrics.loaded} 加载成功 · ${metrics.references} 命令引用 · ${metrics.fail} 失败`),
            stat("fail", "失败次数", data ? String(metrics.fail) : "—", selectedMode==="fail" ? "查看全部" : "仅看失败"),
            stat("avg", "平均耗时", metrics.avgMs === null ? "—" : durationText({ status: "ok", ms: metrics.avgMs }), isMcp ? "工具往返延迟" : "工具加载实测耗时"),
        ]),
        !isMcp && createElement("details",{key:"hint",style:styles.hint},createElement("summary",{style:{cursor:"pointer"}},"统计说明"),
            "斜杠命令引用计入触发完成数，合并后仍按实际引用次数计。引用没有实测耗时。新增或移除 Skill 后需重启 DSH。"),
        error ? createElement("div", { key: "error", role: "alert", style: styles.error }, error) : null,
        data?.coverage?.persistence?.ok === false ? createElement("div", { key: "storage-error", role: "alert", style: styles.error }, [
            createElement("span", { key: "reason" }, "调用记录未完整保存，重启可能丢失未保存记录。" + (data.coverage.persistence.errors ?? []).map(item => item.message).join("；")),
            createElement("button", { key: "retry", type: "button", style: styles.button, disabled: busy, onClick: onRetryStorage }, "重试保存"),
        ]) : null,
        data?.coverage?.persistence?.dropped > 0 ? createElement("div", { key: "storage-dropped", role: "alert", style: styles.error }, `本次运行有 ${data.coverage.persistence.dropped} 条写入记录超出待保存上限，无法恢复。`) : null,
        data?.coverage?.damaged || data?.coverage?.repairedDamaged ? createElement("div", { key: "storage-damaged", role: "status", style: styles.message }, [
            data.coverage.damaged ? `有 ${data.coverage.damaged} 条损坏日志无法读取。` : "",
            data.coverage.repairedDamaged ? `本次运行已清理 ${data.coverage.repairedDamaged} 条损坏日志。` : "",
        ]) : null,
        note ? createElement("div", { key: "note", style: styles.message }, note) : null,
        createElement("div", { key: "toolbar", style: callStyles.toolbar }, [
            !isMcp ? createElement("select", { key: "merge", className: "omkt-select", style: styles.select, value: merge ?? "", "aria-label": "合并命令引用", onChange: event => { onMerge(Number(event.target.value)); resetView(); } }, [
                merge == null ? createElement("option", { key: "loading", value: "", disabled: true }, "读取合并设置…") : null,
                ...CALL_MERGES.map(([id, label]) => createElement("option", { key: id, value: id }, id ? `合并 ${label}钟` : "不合并")),
            ]) : null,
            createElement(SearchField, { key: "search", value: query ?? "", onChange: value => { onQuery(value); resetView(); }, label: "搜索调用记录", placeholder: isMcp ? "搜索工具或会话…" : "搜索 Skill 或会话…", style: { flex: "1 1 220px", height: 38 } }),
            createElement("select", { key: "eventFilter", className: "omkt-select omkt-call-kind", style: styles.select, value: selectedMode, "aria-label": isMcp ? "按调用状态筛选" : "按事件类型筛选", onChange: event => resetView({ mode: event.target.value }) }, (
                isMcp ? [["all", "全部状态"], ["ok", "成功"], ["fail", "失败"], ["running", "执行中"], ["lost", "无结果"]]
                    : [["all", "全部事件"], ["load", "工具加载"], ["reference", "命令引用"], ["fail", "加载失败"]]
            ).map(([value, label]) => createElement("option", { key: value, value }, label))),
            createElement("select", { key: "resourceFilter", className: "omkt-select omkt-callfilter", style: styles.select, title:rangeLabel,value: filter, "aria-label": isMcp ? "按连接器筛选调用" : "按 Skill 筛选事件", onChange: event => chooseFilter(event.target.value) }, [
                createElement("option", { key: "all", value: "" }, (isMcp ? "全部连接器" : "全部 Skill")+"（"+(data?.stats?.inRange ?? 0)+"）"),
                ...rail.map((item) => createElement("option", { key: item.id, value: item.id }, (item.name ?? item.id)+"（"+(item.total ?? 0)+"）")),
                filter && !rail.some((item) => item.id === filter) ? createElement("option", { key: "current", value: filter }, filter) : null,
            ]),
        ]),
        createElement("div", { key: "layout", className: "omkt-calllayout", style: { ...callStyles.layout, alignItems: shown.length ? "stretch" : "flex-start" } }, [
            createElement("div", { key: "scroll", "data-omkt": "scroller", style: { ...callStyles.scroll, border: `1px solid ${T.line}`, borderRadius: 12, background: T.cardBg } }, [
                shown.length ? createElement("div", { key: "header", className: isMcp ? "omkt-callrow" : "omkt-callrow omkt-callrow-skill", style: { padding: "7px 12px", fontSize: 15, fontWeight: 500, color: T.text2, background: "rgba(114,130,167,.075)" } }, [
                    createElement("span", { key: "time" }, "时间"), createElement("span", { key: "tool" }, isMcp ? "工具 / 会话" : "Skill / 会话"), !isMcp ? createElement("span", { key: "type", className: "omkt-eventtype" }, "事件类型") : null, createElement("span", { key: "status" }, "状态"), createElement("span", { key: "duration", className: "omkt-callduration" }, "耗时"), createElement("span", { key: "spacer", className: "omkt-callspacer" }),
                ]) : null,
                busy && !rows.length ? createElement("div", { key: "loading", style: { ...styles.message, padding: 30 } }, "正在读取本机调用记录…")
                    : visible.length ? visible.map(row => createElement(CallCard, { key: row.id, row, open: selected === row, onToggle: () => selectRow(row) }))
                        : createElement("div", { key: "empty", style: { ...callStyles.empty, border: 0, padding: "40px 20px" } }, [
                            createElement("div", { key: "icon" }, callWave()),
                            createElement("div", { key: "title", style: callStyles.emptyTitle }, error ? "读取调用记录失败" : needle ? "没有匹配的调用记录" : selectedMode !== "all" || filter ? "当前筛选下没有记录" : "这段时间还没有调用"),
                            createElement("div", { key: "hint", style: callStyles.emptyHint }, error ? "上方显示了错误原因，可切换时间范围重试。" : needle || selectedMode !== "all" || filter ? "调整搜索词或清除筛选，查看其他记录。" : "可扩大时间范围，或在对话中使用已注册的连接器和 Skill。"),
                            createElement("button", { key: "action", type: "button", style: styles.button, onClick: () => {
                                if (needle || selectedMode !== "all" || filter) { onQuery(""); chooseFilter(""); resetView({ mode: "all" }); }
                                else onRange(range === "7d" ? "24h" : "7d");
                            } }, needle ? "清空搜索" : selectedMode !== "all" || filter ? "清除筛选" : range === "7d" ? "查看近 24 小时" : "查看近 7 天"),
                        ]),
                isMcp && selected ? createElement(CallDetail, { key: "detail", row: selected, onClose: () => selectRow(selected), onDiagnostics }) : null,
                isMcp && shown.length ? createElement("div", { key: "footer", style: { ...styles.toolbar, justifyContent: "space-between", borderTop: `1px solid ${T.line2}`, padding: "7px 14px", fontSize: 14, color: T.text3 } }, [
                    createElement("span", { key: "note" }, `显示 ${visible.length} 条 · 共 ${shown.length} 条 · ${rangeLabel}${data?.stats?.shown > rows.length ? " · 仅最近 " + rows.length + " 条" : ""}`),
                    visible.length < shown.length ? createElement("button", { key: "more", type: "button", style: { ...styles.textBtn, color: T.brand }, onClick: () => onView({ limit: view.limit + 5 }) }, "加载更多") : null,
                ]) : null,
            ]),
        ]),
        !isMcp && shown.length ? createElement(PageFooter, { key: "pager", page, pageCount, onPage: next => onView({ page: next, id: null }), note: `显示 ${page * 6 + 1}–${page * 6 + visible.length} 条 · 共 ${shown.length} 条${data?.stats?.shown > rows.length ? " · 仅最近 " + rows.length + " 条" : ""}` }) : null,
    ]);
}

		function SkillRemoveDialog({ skill, rootLabel, busy, onCancel, onConfirm }) {
			useEffect(() => {
				const onKey = (event) => { if (event.key === "Escape") onCancel(); };
				window.addEventListener("keydown", onKey);
				return () => window.removeEventListener("keydown", onKey);
			}, [onCancel]);
			if (!skill) return null;
			const foreign = skill.root !== "plugin";
			return createElement("div", {
				style: styles.dialogScrim,
				onClick: (event) => { if (event.target === event.currentTarget) onCancel(); },
			}, [
				createElement("div", {
					key: "b", role: "dialog", "aria-label": `移除 skill ${skill.name}`,
					style: styles.dialogBox,
				}, [
					createElement("div", { key: "h", style: styles.dialogHead }, `移除 ${skill.name}？`),
					createElement("div", { key: "d", style: styles.dialogBody }, [
						createElement("div", { key: "w", style: styles.dialogLine },
							"只移动，不删除。回收目录为 $DSH_HOME/overall-mcp/skills-trash/，可从「已注册 Skill」的回收站恢复。"),
						createElement("div", { key: "p", style: styles.dialogLine },
							[rootLabel ? `${rootLabel} · ` : "", skill.dir ?? ""].join("")),
						foreign
							? createElement("div", { key: "f", style: styles.dialogLine },
								"此操作会影响使用该目录的其他工具。")
							: null,
						createElement("div", { key: "t", style: styles.dialogLine },
							"会话里的 skill 在启动时加载，移完要重启 DSH 才会消失。"),
					]),
					createElement("div", { key: "f", style: styles.dialogFoot }, [
						createElement("button", {
							key: "c", type: "button", className: "omkt-btn omkt-btn-outline",
							style: styles.textBtn, onClick: onCancel,
						}, "取消"),
						createElement("button", {
							key: "o", type: "button", className: "omkt-btn omkt-btn-outline",
							style: { ...styles.textBtn, ...styles.dangerBtn }, disabled: busy,
							onClick: onConfirm,
						}, busy ? "正在移动…" : "移到回收目录"),
					]),
				]),
			]);
		}
		/** Guard against a host that predates `rootLabel` on the row. */
		function sill(value) {
			return typeof value === "string" ? value : "";
		}

		/** The root label for a skill row, read from the scan's own root list. */
		function rootLabelOf(data, root) {
			const group = (Array.isArray(data?.roots) ? data.roots : []).find((row) => row.id === root);
			return sill(group?.label);
		}

		// Collapsible per-root block. A machine with four roots and hundreds of
		// skills has to be able to fold the ones it is not looking at, so the header
		// is the control and the body is simply absent while folded.

        const SKILL_LETTERS = Array.from("ABCDEFGHIJKLMNOPQRSTUVWXYZ");
        const skillIndexLetter = skill => {
            const initial = skill.name.trim().charAt(0).toUpperCase();
            return SKILL_LETTERS.includes(initial) ? initial : "";
        };

        function SkillPanel({ data, error, busy, query, onQuery, root, onRoot, onOpen, onReveal, onRemove, onRefresh, onRemoveBatch, onTrash, trashBusy, view, onView }) {
            const scrollRef = useRef(null);
            const alphabetRef = useRef(null);
            const letterAnimation = useRef(null);
            const pendingJump = useRef(null);
            const clampedJump = useRef(null);
            const [visibleLetter, setVisibleLetter] = useState(null);
            const usageSort = view.order === "usage-count" || view.order === "usage-recent";
            const {usage, error:usageError, refresh:refreshUsage} = useRegistryUsage("skills", true);
            const getUsage = skill => usage?.get(skill.name);
            const pageSize = view.pageSize ?? 20;
            const roots = Array.isArray(data?.roots) ? data.roots : [];
            const hasCopies = Boolean(data?.copies?.length);
            const copiesOnly = hasCopies && view.copiesOnly;
            const skills = useMemo(() => {
                if (!hasCopies || (!root && !copiesOnly)) return data?.skills;
                const all = data.skills.concat(data.copies);
                if (!copiesOnly) return all;
                const originals = new Set(data.copies.map(row => row.copyOf));
                return all.filter(row => row.copyOf || originals.has(row.id));
            }, [data, root, copiesOnly]);
            const sourceCount = group => copiesOnly ? skills.filter(row => row.root === group.id).length : group.found ?? group.count ?? 0;
            const needle = String(query ?? "").trim().toLowerCase();
            const total = data?.totals?.count ?? (Array.isArray(skills) ? skills.length : 0);
            const shown = useMemo(() => ((usageSort && !usage) || !Array.isArray(skills) ? [] : skills).filter(skill => (!root || skill.root === root)
                && (!needle || `${skill.name} ${skill.description ?? ""} ${skill.origin ?? ""} ${skill.dir ?? ""} ${skill.marketId ?? ""}`.toLowerCase().includes(needle)))
                .sort((a, b) => {
                    if (usageSort) {
                        const left = getUsage(a), right = getUsage(b);
                        const byTime = (right?.lastUsedAt ?? 0) - (left?.lastUsedAt ?? 0);
                        const byCount = (right?.count ?? 0) - (left?.count ?? 0);
                        const difference = view.order === "usage-count" ? byCount || byTime : byTime || byCount;
                        if (difference) return difference;
                    }
                    return (view.order === "desc" ? -1 : 1) * a.name.localeCompare(b.name);
                }), [skills, needle, root, usageSort, usage, view.order]);
            const pageCount = Math.max(1, Math.ceil(shown.length / pageSize));
            const page = Math.min(view.page, pageCount - 1);
            const start = page * pageSize;
            const rows = shown.slice(start, start + pageSize);
            const resetScroll = () => {
                pendingJump.current = null;
                clampedJump.current = null;
                setVisibleLetter(null);
                scrollRef.current?.scrollTo({ top: 0, behavior: "instant" });
            };
            const setPage = page => { resetScroll(); onView({ page }); };
            const setPageSize = pageSize => { resetScroll(); onView({ pageSize, page: 0 }); };
            const changeRoot = next => { onRoot(next); setPage(0); };
            const firstIndex = useMemo(() => {
                const indices = new Map();
                if (!usageSort) shown.forEach((skill, index) => {
                    const letter = skillIndexLetter(skill);
                    if (letter && !indices.has(letter)) indices.set(letter, index);
                });
                return indices;
            }, [shown, usageSort]);
            const activeLetter = usageSort ? "" : (visibleLetter ?? (rows.length ? skillIndexLetter(rows[0]) : ""));
            const syncVisibleLetter = () => {
                const scroller = scrollRef.current;
                if (!scroller || usageSort) return;
                const clamped = clampedJump.current;
                if (clamped && Math.abs(scroller.scrollTop - clamped.top) < 1) {
                    setVisibleLetter(clamped.letter);
                    return;
                }
                clampedJump.current = null;
                const top = scroller.getBoundingClientRect().top + scroller.clientTop;
                const bottom = top + scroller.clientHeight;
                const first = Array.from(scroller.querySelectorAll("[data-skill-initial]")).find(row => {
                    const bounds = row.getBoundingClientRect();
                    return bounds.bottom > top + 1 && bounds.top < bottom;
                });
                setVisibleLetter(first?.dataset.skillInitial ?? (scroller.scrollTop === 0 && rows.length ? skillIndexLetter(rows[0]) : ""));
            };
            const scrollToLetter = letter => {
                const scroller = scrollRef.current;
                const row = scroller.querySelector(`[data-skill-initial="${letter}"]`);
                if (!row) throw new Error(`Skill 字母索引 ${letter} 在第 ${page + 1} 页没有目标行`);
                const top = scroller.scrollTop + row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - scroller.clientTop;
                scroller.scrollTo({ top, behavior: "instant" });
                // Near the end of a page the browser cannot align the target to the top.
                // Keep that target current until the user moves the list again.
                clampedJump.current = Math.abs(scroller.scrollTop - top) > 1 ? { letter, top: scroller.scrollTop } : null;
                setVisibleLetter(letter);
            };
            const playLetterClick = button => {
                letterAnimation.current?.cancel();
                if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
                letterAnimation.current = button.animate([
                    { transform: "scale(.88)" },
                    { transform: "scale(1.15)", offset: .48 },
                    { transform: "scale(1)" },
                ], { duration: 230, easing: "ease-out" });
            };
            const jumpToLetter = letter => {
                const index = firstIndex.get(letter);
                if (index === undefined) return;
                const targetPage = Math.floor(index / pageSize);
                if (targetPage === page) scrollToLetter(letter);
                else {
                    pendingJump.current = { letter, page: targetPage, shown };
                    onView({ page: targetPage });
                }
            };
            useEffect(() => {
                const jump = pendingJump.current;
                pendingJump.current = null;
                clampedJump.current = null;
                if (jump?.page === page && jump.shown === shown) scrollToLetter(jump.letter);
                else syncVisibleLetter();
            }, [page, pageSize, shown]);
            useEffect(() => {
                const rail = alphabetRef.current;
                const button = rail?.querySelector('[aria-current="true"]');
                if (!button) return;
                const frame = rail.getBoundingClientRect();
                const bounds = button.getBoundingClientRect();
                if (bounds.top < frame.top) rail.scrollTop -= frame.top - bounds.top;
                else if (bounds.bottom > frame.bottom) rail.scrollTop += bounds.bottom - frame.bottom;
            }, [activeLetter]);
            const directoryErrors = roots.filter(group => group.error && group.error !== "missing");
            return createElement("div", { className: "omkt-skill-registered", style: { ...styles.skillPanel, flex: "1 1 0", minHeight: 0 } }, [
                createElement("div", { key: "header", className: "omkt-skill-controls", style: styles.regHeader }, [
                    createElement(PageHeading, { key: "heading", title: "已注册 Skill", hint: "浏览本机技能与来源", actions: [
                        createElement("button", { key: "refresh", type: "button", className: "omkt-btn", style: { ...styles.textBtn, color: T.brand }, disabled: busy, onClick: () => { refreshUsage(); onRefresh(); } }, busy ? "扫描中…" : "重新扫描"),
                        createElement("button", { key: "remove-batch", type: "button", className: "omkt-btn", style: styles.button, disabled: busy || !rows.length || trashBusy, onClick: () => onRemoveBatch(rows) }, "批量移除"),
                        createElement("button", { key: "trash", type: "button", className: "omkt-btn", style: styles.button, disabled: busy || trashBusy, onClick: onTrash }, trashBusy ? "读取中…" : "回收站"),
                        createElement("button", { key: "directories", type: "button", style: { ...styles.button, display: "inline-flex", gap: 8, alignItems: "center" }, "aria-expanded": view.directories, onClick: () => onView({ directories: !view.directories }) }, [createElement(UiIcon, { key: "icon", name: "folder" }), "技能目录"]),
                    ] }),
                    data ? createElement("div", { key: "stats", style: { ...styles.stats, ...styles.toolbar } }, [
                        copiesOnly ? `重复项 · ${skills.length} 份安装，文件内容可能不同`
                            : `${total} 个 Skill　 ${roots.length} 个来源　 ${data.duplicates ? `已合并 ${data.duplicates} 个重复副本` : ""}`,
                        hasCopies ? createElement("button", { key: "copies", type: "button", style: { ...styles.textBtn, color: T.brand, padding: 0 },
                            "aria-pressed": Boolean(copiesOnly), onClick: () => { resetScroll(); if (!copiesOnly) onRoot(""); onView({ copiesOnly: !copiesOnly, page: 0 }); } },
                            copiesOnly ? "返回全部技能" : "查看重复项") : null,
                        createElement("span", { key: "restart", className: "omkt-skill-restart" }, "更改后需重启 DSH，在新会话中加载"),
                    ]) : null,
                    createElement("div", { key: "filters", className: "omkt-reg-filters", style: styles.toolbar }, [
                        createElement(SearchField, { key: "search", value: query, onChange: value => { onQuery(value); setPage(0); }, label: "搜索 skill", placeholder: "搜索 Skill 名称或用途…", style: { flex: "1 1 240px" } }),
                        createElement("select", { key: "source", className: "omkt-select omkt-root-options", style: styles.select, value: root, "aria-label": "按来源筛选 skill", onChange: event => changeRoot(event.target.value) }, [
                            createElement("option", { key: "all", value: "" }, "全部来源"),
                            ...roots.map(group => createElement("option", { key: group.id, value: group.id }, `${group.label}（${sourceCount(group)}）`)),
                        ]),
                        createElement("select", { key: "order", className: "omkt-select", style: styles.select, value: view.order, "aria-label": "Skill 排序", onChange: event => {
                            resetScroll();
                            onView({ order: event.target.value, page: 0 });
                        } }, [
                            createElement("option", { key: "asc", value: "asc" }, "名称 A–Z"),
                            createElement("option", { key: "desc", value: "desc" }, "名称 Z–A"),
                            createElement("option", { key: "usage-count", value: "usage-count" }, "使用次数最多"),
                            createElement("option", { key: "usage-recent", value: "usage-recent" }, "最近使用"),
                        ]),
                        !usageSort && firstIndex.size ? createElement("select", { key: "letter-select", className: "omkt-select omkt-skill-letter-select", style: styles.select, "aria-label": "按字母跳转", value: activeLetter, onChange: event => jumpToLetter(event.target.value) }, [
                            createElement("option", { key: "placeholder", value: "", disabled: true }, "按字母跳转"),
                            ...SKILL_LETTERS.filter(letter => firstIndex.has(letter)).map(letter => createElement("option", { key: letter, value: letter }, letter)),
                        ]) : null,
                    ]),
                    usageSort ? createElement("div", { key: "usage-scope", style: styles.stats }, "按近 7 天保留的本机记录统计，包含成功加载和斜杠引用；同名 Skill 共用统计。") : null,
                    createElement("div", { key: "sources", className:"omkt-root-buttons", style: styles.toolbar }, [
                        createElement("button", { key: "all", type: "button", style: { ...styles.sourceMiniBtn, fontSize: 15, borderRadius: 18, padding: "4px 16px", ...(!root ? { background: MCP_SOFT, color: T.brand } : {}) }, "aria-pressed": !root, onClick: () => changeRoot("") }, `全部 ${copiesOnly ? skills.length : total}`),
                        ...roots.slice().sort((a,b) => Number(a.id === "plugin") - Number(b.id === "plugin")).map(group => createElement("button", { key: group.id, type: "button", style: { ...styles.sourceMiniBtn, fontSize: 15, borderRadius: 18, padding: "4px 16px", ...(root === group.id ? { background: MCP_SOFT, color: T.brand } : {}) }, "aria-pressed": root === group.id, onClick: () => changeRoot(group.id) }, `${group.label} ${sourceCount(group)}`)),
                    ]),
                ]),
                !usageSort && usageError && createElement("div", {key:"usage-error",role:"alert",style:styles.error},"读取 Skill 使用记录失败："+usageError),
                error ? createElement("div", { key: "error", role: "alert", style: styles.error }, error) : null,
                !data ? createElement("div", { key: "loading", style: styles.emptyBox }, busy ? "正在扫描 Skill 目录…" : "还没有读到 Skill 目录。") : null,
                createElement("div", { key: "list-layout", style: { display: "flex", gap: 12, flex: "1 1 auto", minHeight: 0 } }, [
                createElement("div", { key: "scroll", ref: scrollRef, "data-omkt": "scroller", style: styles.regScroll, onScroll: usageSort ? undefined : syncVisibleLetter }, [
                    (view.directories || directoryErrors.length) ? createElement("div", { key: "source-details", style: { ...styles.sourceBox, display: "grid", gap: 6, marginBottom: 12 } },
                        (view.directories ? roots : directoryErrors).map(group => createElement("div", { key: group.id, role: group.error && group.error !== "missing" ? "alert" : undefined, style: { ...styles.sectionHint, overflowWrap: "anywhere" } }, [
                            createElement("strong", { key: "label" }, group.label),
                            ` · ${group.dir || "未报告目录"}${group.error === "missing" ? " · 目录尚未创建" : group.error ? ` · 读取失败：${group.error}` : ""}${group.folded > 0 ? ` · ${group.folded} 个重复副本已折叠` : ""}`,
                        ]))) : null,
                    usageSort && !usage ? createElement("div", { key: "usage-status", role: usageError ? "alert" : "status", style: usageError ? styles.error : styles.emptyBox }, usageError ? `读取 Skill 使用记录失败：${usageError}` : "正在读取 Skill 使用记录…")
                    : shown.length ? createElement("div", { key: "list", className: "omkt-skill-list" }, [createElement(RegistryColumns, { key: "columns", skill: true, skillMetric: view.order === "usage-count" ? "使用次数" : "最近使用" }), ...rows.map(skill => createElement(SkillCard, { key: `${skill.root}:${skill.dir}`, skill, initial: usageSort ? undefined : skillIndexLetter(skill), rootLabel: rootLabelOf(data, skill.root), usageLabel: view.order === "usage-count" ? (getUsage(skill)?.count ?? 0)+" 次" : undefined, usage:getUsage(skill), available:Boolean(usage), busy, onOpen, onReveal, onRemove }))])
                    : data ? createElement("div", { key: "empty", style: styles.emptyBox }, needle ? "没有匹配的 Skill。" : copiesOnly ? "当前来源没有重复项。" : "当前来源没有 Skill。") : null,
                ]),
                !usageSort && firstIndex.size ? createElement("nav", { key: "letters", ref: alphabetRef, className: "omkt-skill-alphabet", "aria-label": "按字母跳转" }, SKILL_LETTERS.map(letter => createElement("button", {
                    key: letter, type: "button", disabled: !firstIndex.has(letter), title: `跳转到 ${letter}`, "aria-current": letter === activeLetter ? "true" : undefined,
                    className: "omkt-btn", style: { ...styles.textBtn, padding: 0, width: 22, height: 18, fontSize: 12, lineHeight: 1, borderRadius: 5,
                        ...(letter === activeLetter ? { background: T.brand, color: "#fff", fontWeight: 700 } : {}),
                        ...(!firstIndex.has(letter) ? { opacity: .45, cursor: "default" } : {}) }, onClick: event => { playLetterClick(event.currentTarget); jumpToLetter(letter); },
                }, letter))) : null,
                ]),
                data && (!usageSort || usage) ? createElement(PageFooter, { key: "pager", page, pageCount, pageSize, onPageSize: setPageSize, onPage: setPage, note: rows.length ? `显示 ${start + 1}–${start + rows.length} 项，共 ${shown.length} 项` : "显示 0 项" }) : null,
            ]);
        }

		// Space classes remain selection hooks for theme, keyboard and layout checks.
const spaceClasses = (base, which) => `${base} ${base}-${which}`;
let marketSession = {};
        function Section({ close }) {
            const restored = marketSession;
            const sessionEpoch = useRef(restored.marketEpoch);
            const verifiedEpoch = useRef(null);
            const statusRequest = useRef(0);
            const [verifiedTab, setVerifiedTab] = useState(null);
            const visibleListing = (data, target) => {
                if (data?.marketEpoch == null) return data;
                if (tab === target && verifiedTab !== target) return null;
                return data.marketEpoch === verifiedEpoch.current ? data : null;
            };
			ensureStyles();
			const [tab, setTab] = useState("registry");

			// ---- calls tab state ----
			// The badge must show today's count before the tab is ever opened, so
			// each space keeps its own number, read on its own.
			const [callBadges, setCallBadges] = useState({ mcp: null, skill: null });
			const [calls, setCalls] = useState(null);
			const [callsBusy, setCallsBusy] = useState(false);
			const [callsError, setCallsError] = useState("");
			const [callsNote, setCallsNote] = useState("");
			const [callRange, setCallRange] = useState("24h");
            const [callView, setCallView] = useState(CALL_VIEW_DEFAULT);
            const callsRequest = useRef(0);
			// null until the host says what it is folding with (or the reader picks).
			const [callMergeChoice, setCallMergeChoice] = useState(null);
			const callMerge = callMergeChoice ?? (Number.isFinite(calls?.merge) ? calls.merge : null);
			const [callQuery, setCallQuery] = useState("");
			const [callFilter, setCallFilter] = useState("");

			// ---- registry tab state ----
			const [servers, setServers] = useState(null);
			// 注册表文件读不出来时由宿主带回来的原因（见 index.js
			// readRegistryDocument）：列表会是空的，没有这句话就和「你从没加过
			// 服务器」长得一样。
			const [registryError, setRegistryError] = useState("");
			const [busy, setBusy] = useState(false);
			// Which rows have a 检查 in flight. Per row, not global: one slow
			// handshake must not freeze the rest of the list, and the row's button
			// has to say 检查中… for as long as this list contains it.
			const [checkingKeys, setCheckingKeys] = useState([]);
			// The row whose 「配置」 is asking its source what it takes. One at a
			// time is the honest model: the sheet is a single place, and each ask
			// is a request to a third party.
			const [configHintKey, setConfigHintKey] = useState(null);
			const [error, setError] = useState("");
			const [message, setMessage] = useState("");
			// A mount failure is its own block, not a one-line error: it carries
			// the host's raw reason, the model's explanation (when the host could
			// ask one), and what to do next — text that needs to survive the next
			// render without being overwritten by the next success message.
			const [installFailure, setInstallFailure] = useState("");
			// 用途说明的译文，键是「语言 + 原句」（见 localizeRows）。空对象就表示
			// 一行都还没翻，行上显示服务器原本的措辞。
			const [aboutI18n, setAboutI18n] = useState({});
			const [sourceFilter, setSourceFilter] = useState("");
			const [stateFilter, setStateFilter] = useState("");
			const [nameFilter, setNameFilter] = useState("");
			const [collapsed, setCollapsed] = useState(() => new Set());
            const [groupBySource, setGroupBySource] = useState(false);
            const [registryView, setRegistryView] = useState({ page: 0, pageSize: 20 });
            const registryScroll = useRef(null);
			// The row whose config sheet is open, if any. A row object rather than
			// a name: two rows can share a name, and the sheet must edit the one
			// that was clicked.
			const [configTarget, setConfigTarget] = useState(null);
			// The market card whose install is running, by item id. Deliberately
			// not the page-level `busy`: an install is one row's work (npx has to
			// fetch the package), and disabling every other card's button during
			// it made the whole market look frozen — the user's second install
			// just waited on a spinner nobody asked for.
			const [installingKey, setInstallingKey] = useState(null);
			// What this client is installing right now. `installingKey` drives the
			// spinner; this guards the click: a second click while the first POST is
			// in flight used to start a second install and overwrite the key, so the
			// spinner of the first was never shown again.
			const installingRef = useRef(null);

			// ---- market tab state ----
			const [marketData, setMarket] = useState(restored.market ?? null);
            const market = visibleListing(marketData, "market");
			const [marketBusy, setMarketBusy] = useState(false);
			const [marketError, setMarketError] = useState("");
			const [marketQuery, setMarketQuery] = useState(restored.marketQuery ?? "");
			const [marketAppliedQuery, setMarketAppliedQuery] = useState(restored.marketAppliedQuery ?? "");
			const marketRequest = useRef({ id: 0, filters: restored.catalogFilters ?? { query: "", source: "" } });
			const [marketSource, setMarketSource] = useState(restored.marketSource ?? "");
			const [marketAt, setMarketAt] = useState(restored.marketAt ?? "");
			// ---- user-added catalogue sources ----
			// The five built-in sources are compiled in; these are the ones the
			// user points at (`$DSH_HOME/overall-mcp/sources.json`). `null` means
			// "not asked yet", and `sourcesMissing` records a host bundle that
			// predates the route, so the page can say which one it is talking to
			// instead of showing an empty list as if nothing was configured.
			const [catalogSources, setCatalogSources] = useState(null);
			const [sourcesMissing, setSourcesMissing] = useState(false);
			const [sourcesOpen, setSourcesOpen] = useState(false);
            const [catalogDetailsOpen, setCatalogDetailsOpen] = useState(false);
			const [sourceDraft, setSourceDraft] = useState("");
			const [sourceBusy, setSourceBusy] = useState(false);
			const [sourceNote, setSourceNote] = useState("");
			const [repoStats, setRepoStats] = useState({});
            const statsRequests = useRef(new Map());
            const mediaRequests = useRef(new Map());
            const statsBatch = useRef(0);
            const metricRefreshStamp = useRef(new Map());
            const [statsBusy, setStatsBusy] = useState(false);
            const [skillMetricNote, setSkillMetricNote] = useState(null);
            const skillMetricRequest = useRef(0);
			const [repoMedia, setRepoMedia] = useState({});
			// Repos whose picture lookup failed. Kept separately because a failed
			// repo does get an empty media entry (the strip must render), so
			// "no images" and "could not ask" would otherwise look identical.
			const [mediaFailures, setMediaFailures] = useState([]);
			const [starNote, setStarNote] = useState("");
			const [marketSort, setMarketSort] = useState(restored.marketSort ?? "default");
			const [marketGroup, setMarketGroup] = useState(restored.marketGroup ?? "");
			// 「仅看收藏」: a view filter over the loaded listing, plus the host's
			// own total so the page can say when the filter is hiding entries
			// rather than the set being empty. `favTotal` stays null until asked —
			// one small request, only when the user turns the filter on.
			const [favOnly, setFavOnly] = useState(restored.favOnly ?? false);
			const [favTotal, setFavTotal] = useState(restored.favTotal ?? null);
			const [marketPage, setMarketPage] = useState(restored.marketPage ?? 0);
			const [selectedPageSize, setPageSize] = useState(restored.selectedPageSize ?? null);

            const scrollPositions = useRef(restored.scroll ?? new Map());
			const [detail, setDetail] = useState(null);
            const [updateChecks, setUpdateChecks] = useState({});
            const [reminder, setReminder] = useState(null);
            const pollRevision = useRef(0);
            const pluginState = updateChecks.plugin;
            const snoozed = !pluginState?.installing && !pluginState?.restartRequired && !pluginState?.installError && !pluginState?.result?.blocked && reminder && reminder.version === pluginState?.result?.latest && reminder.until > Date.now();
            const selfUpdate = snoozed ? null : pluginState?.result;
            const releasePage = publicPageUrl(selfUpdate?.releaseUrl);
            const checkingUpdates = useRef(new Set());
			// ---- update queue ----
			// One queue for every update this page can start: a row's 「更新」 and
			// 「全部更新」 run through the same runner below. `null` means "nothing
			// has been updated yet in this session"; after a run the queue stays
			// put, held at its final state, because the outcome is what the user
			// came back to read. There is no percentage here and there cannot be
			// one: the host answers a single /update request only when the whole
			// rewrite-and-reconnect cycle is done, so the page reports the two
			// things it does know — how many items are finished, and which one is
			// running.
			const [updateJobs, setUpdateJobs] = useState(null);
			// The queue's answers outlive its progress panel. 关闭进度 puts the
			// panel away; it does not un-answer the entries the run settled, so
			// the batch count and the rows keep agreeing with the run instead of
			// falling back to a listing that may still carry the badge the run
			// was started from. A fresh answer (or a newer release) supersedes
			// the old one.
			const [updateAnswers, setUpdateAnswers] = useState({});
			const [jobsOpen, setJobsOpen] = useState(false);
			// Re-rendered about once a second while a queue runs, so the elapsed
			// time in the bar moves.
			const [clockMs, setClockMs] = useState(0);
			// A queue owns the registry file and the mcp-client fibers while it
			// runs. `busy` disables the buttons on the next render, but a double
			// click lands before that render — this ref is the guard that makes
			// "one writer at a time" true at click time rather than paint time.
			const updateRunRef = useRef(false);
			// The same guard for row actions and checks: a double click on 停用 or
			// 检查 lands before the disabled attribute is painted, and two writes
			// would race each other in the host.
			const actionRef = useRef(false);
			const checkRef = useRef(false);
			const pageRef = useRef(null);
            useEffect(() => {
                if (tab === "calls" && callView.id) pageRef.current?.querySelector(".omkt-call-detail")?.scrollIntoView({ block: "nearest" });
            }, [tab, callView.id]);
			const scrollerRef = useRef(null);
			const [showTop, setShowTop] = useState(false);

			// ---- the skill space --------------------------------------------
			// MCP and Skill are peers on one page: `space` is which one is on
			// screen, and the tab underneath (registered / market) keeps its own
			// value per space so flipping between them does not move the user.
			const [space, setSpace] = useState("mcp");
			const [skills, setSkills] = useState(null);
			const [skillsError, setSkillsError] = useState("");
			const [skillsBusy, setSkillsBusy] = useState(false);
			const [skillQuery, setSkillQuery] = useState("");
			const [skillRoot, setSkillRoot] = useState("");
            const [skillRegistryView, setSkillRegistryView] = useState({ page: 0, pageSize: 20, order: "asc", directories: false });
			const [skillTarget, setSkillTarget] = useState(null);
			const [skillNote, setSkillNote] = useState("");
			// The skill whose removal is being confirmed. A row object, not an id:
			// the sheet has to name the directory, and the list can be re-read
			// between the click and the confirmation.
			const [skillRemove, setSkillRemove] = useState(null);
			const [skillRemoving, setSkillRemoving] = useState(false);
			const [skillMarketData, setSkillMarket] = useState(restored.skillMarket ?? null);
            const skillMarket = visibleListing(skillMarketData, "skillmarket");
			const [skillMarketError, setSkillMarketError] = useState("");
			const [skillMarketBusy, setSkillMarketBusy] = useState(false);
			const [skillMarketQuery, setSkillMarketQuery] = useState(restored.skillMarketQuery ?? "");
            const [skillMarketSort, setSkillMarketSort] = useState(restored.skillMarketSort ?? "default");
			const [skillMarketSource, setSkillMarketSource] = useState(restored.skillMarketSource ?? "all");
			const [skillMarketCategory, setSkillMarketCategory] = useState(restored.skillMarketCategory ?? "all");
			const skillMarketRequest = useRef({ id: 0, filters: restored.skillFilters ?? { query: "", source: "all", category: "all", sort: "default", limit: 20, offset: 0 } });
			const [skillMarketAppliedQuery, setSkillMarketAppliedQuery] = useState(restored.skillMarketAppliedQuery ?? "");
		// Market paging lives here rather than inside SkillMarket: that component is
		// rendered as a child element, and a hook declared there would be attributed
		// to the enclosing frame.
		const [skillMarketPage, setSkillMarketPage] = useState(restored.skillMarketPage ?? 0);
		const [skillMarketPageSize, setSkillMarketPageSize] = useState(restored.skillMarketPageSize ?? 20);
			const [skillMarketInstalling, setSkillMarketInstalling] = useState("");
			const [storageOpen, setStorageOpen] = useState(false);
			const [skillBatch, setSkillBatch] = useState(null);
            const [trashBusy, setTrashBusy] = useState(false);
            const [installRoot, setInstallRoot] = useState("plugin");
			const skillsRequest = useRef(0);
            const skillMarketInstalled = useMemo(() => skills?.installedByRoot?.[installRoot] ?? skills?.installedMarketIds ?? (skills?.skills ?? []).map(row => row.marketId).filter(Boolean), [skills, installRoot]);
            const [usageSupported,setUsageSupported] = useState(false);
            const mcpUsage = useRegistryUsage("mcp",usageSupported && space==="mcp" && tab==="registry");
            const mcpPrefs = usePreferences("mcp",space==="mcp" && tab==="market",market?.recommendationsSupported);
            const [indexDetailsOpen,setIndexDetailsOpen] = useState(false);
            const skillPrefs = usePreferences("skill",space==="skill" && tab==="skillmarket",skillMarket?.recommendationsSupported);
            const mcpControls = useMarketControls(setMarketPage,mcpPrefs,restored.mcpControls);
            const skillControls = useMarketControls(null,skillPrefs,restored.skillControls);
            const session = useRef(null);
            useEffect(() => {
                const controls = ({ layout, status, history }) => ({ layout, status, history });
                session.current = {
                    marketEpoch: sessionEpoch.current,
                    market: marketData, marketQuery, marketAppliedQuery, marketSource, marketAt, marketSort, marketGroup,
                    favOnly, favTotal, marketPage, selectedPageSize, scroll: scrollPositions.current,
                    skillMarket: skillMarketData, skillMarketQuery, skillMarketSort, skillMarketSource, skillMarketCategory,
                    skillMarketAppliedQuery, skillMarketPage, skillMarketPageSize,
                    mcpControls: controls(mcpControls), skillControls: controls(skillControls),
                    catalogFilters: { source: marketSource, query: marketAppliedQuery },
                    skillFilters: { source: skillMarketSource, category: skillMarketCategory, sort: skillMarketSort,
                        query: skillMarketAppliedQuery, limit: skillMarketPageSize, offset: skillMarketPage * skillMarketPageSize },
                };
            });
            useEffect(() => () => { marketSession = session.current ?? {}; }, []);
            const skillCandidates = skillMarket?.recommendationCandidates ?? skillMarket?.items;
            const skillPicks = useMemo(()=>rankRecommendations("skill",skillCandidates ?? [],skillPrefs.profile,
                [...(skills?.skills ?? []),...(skills?.copies ?? [])],skillMarketInstalled,Date.now()),[skillCandidates,skillPrefs.profile,skills,skillMarketInstalled]);
            const skillMarketActions = useMemo(() => {
                const actions = updateChecks.skill?.result?.actions;
                if (!actions?.length) return [];
                const local = new Map();
                for (const row of [...(skills?.skills ?? []), ...(skills?.copies ?? [])]) {
                    if (row.root === installRoot && row.marketId) local.set(row.id, row.marketId);
                }
                return actions.filter(row => row.marketId && local.get(row.id) === row.marketId);
            }, [skills, installRoot, updateChecks.skill]);
			const [skillWalkBusy, setSkillWalkBusy] = useState(false);
			// Which sources the next walk should take to the end. Empty = every
			// source on its slice, i.e. the 19.8k default.
			const [skillFullSel, setSkillFullSel] = useState([]);
			// Before the user touches a chip, the *recorded* modes are the
			// selection: a full crawl already on disk must not be silently
			// downgraded to a slice walk by the next 收录 click — that walk resets
			// the cursor and trims the file back to the slice cap.
			const skillFullTouched = useRef(false);
			// The GitHub access box starts folded; `ghAccessPinned` is what the
			// header's own toggle writes. A running census or recovery walk opens it
			// regardless (derived below), so progress is never hidden.
			const [ghAccessPinned, setGhAccessPinned] = useState(false);
			// ---- what this page is running, and what it has been doing ----
			// Both answers come from the host, not from this bundle:
			// `CLIENT_VERSION` is a literal compiled into the page, so it can only
			// say what the page *is* — never whether the code on disk has moved
			// ahead of the process serving it. That difference is not academic:
			// after the 2026-10-16 fixes the panel still reported a source as
			// unavailable, because DSH had been up since before the fix and
			// nothing on screen could say so.
			const [hostStatus, setHostStatus] = useState(null);
            const [pluginPollError,setPluginPollError] = useState("");
            const watchPlugin = Boolean(hostStatus?.plugin?.update);
            useEffect(() => {
                if (!watchPlugin || pluginState?.restartRequired) return;
                let stopped = false, timer;
                const poll = async () => {
                    const revision = pollRevision.current;
                    let wait = 30000;
                    try {
                        const state = await api("/self?state=1", {timeoutMs:5000});
                        if (stopped || revision !== pollRevision.current) return;
                        if (typeof state.checking !== "boolean" || (state.result && typeof state.result.reason !== "string")) throw new Error("插件更新状态格式无效");
                        setPluginPollError("");
                        if (state.progress || pluginState?.installing) wait = 400;
                        else if (state.checking || !state.result) wait = 1500;
                        if (checkingUpdates.current.has("plugin")) {
                            if (state.progress) setUpdateChecks(prev=>prev.plugin?.installing ? {...prev,plugin:{...prev.plugin,progress:state.progress}} : prev);
                            return;
                        }
                        const result = state.result;
                        if (!result) return;
                        setUpdateChecks(prev=>{
                            if (prev.plugin?.restartRequired || prev.plugin?.pending) return prev;
                            if (!state.progress && !result.updateAvailable && !state.restartRequired && result.reason !== "lookup-failed") {
                                if (prev.plugin?.installing || prev.plugin?.error || prev.plugin?.result?.reason === "lookup-failed" || prev.plugin?.result?.updateAvailable) {
                                    return {...prev,plugin:null};
                                }
                                return prev;
                            }
                            return {...prev,plugin:{result,installing:Boolean(state.progress),progress:state.progress,
                                installError:state.installError,restartRequired:state.restartRequired}};
                        });
                    } catch (error) {
                        if (!stopped && revision === pollRevision.current) { console.warn("[overall-mcp] 读取插件更新状态失败",error); setPluginPollError(error.message); }
                    } finally {
                        if (!stopped) timer = setTimeout(poll,wait);
                    }
                };
                void poll();
                return ()=>{stopped=true;clearTimeout(timer);};
            },[watchPlugin,Boolean(pluginState?.installing),Boolean(pluginState?.restartRequired)]);
            useEffect(()=>{
                if (!reminder) return;
                const timer=setTimeout(()=>setReminder(null),Math.max(0,reminder.until-Date.now()));
                return ()=>clearTimeout(timer);
            },[reminder]);
			const [statusError, setStatusError] = useState("");
			const [eventLog, setEventLog] = useState(null);
			const [logOpen, setLogOpen] = useState(false);
			const [logBusy, setLogBusy] = useState(false);
			// The GitHub credential. Held as a draft here and nowhere else: the
			// page never reads the token back from the host (it cannot — only a
			// mask comes back), so the box is empty until somebody types into it.
			const [authBusy, setAuthBusy] = useState(false);
			// Set when a detection came back empty-handed: from then on the same
			// spot offers the path that always works (create a token on the web)
			// instead of repeating a verb that just failed.
			const [webLogin, setWebLogin] = useState(false);
			const [authDraft, setAuthDraft] = useState("");
			const [authNote, setAuthNote] = useState("");

			// The servers the host's last 检查更新 marked as updatable. Derived
			// rather than stored, and derived from the *listing* rather than from
			// the queue: the page refreshes the registry after every update, so
			// the batch always acts on what is actually updatable right now and
			// never re-runs an entry it just upgraded.
			//
			// A row is identified by its slot in the registry, not by its name:
			// one client config can contribute the same server name more than once
			// (that is a registry problem, not this panel's), and updating the row
			// somebody clicked must not act on its twin. `slot ?? name` keeps the
			// old name-keyed behaviour against a host that does not publish slots.
			const updatable = useMemo(
				() => (servers ?? [])
					.filter((s) => s.update?.updateAvailable)
					.map((s) => ({
						key: rowKey(s),
						name: s.name,
						slot: s.slot ?? null,
						from: s.update?.current ?? null,
					})),
				[servers],
			);

			// 已用时 only has to move once a second, and only while something is
			// running. `requestAnimationFrame` is the ticker because it is the
			// one timer a headless render host does not have: the guard means a
			// probe or SSR pass never starts a loop it cannot clean up.
			useEffect(() => {
				if (!updateJobs?.running) return undefined;
				if (typeof requestAnimationFrame !== "function") return undefined;
				// A new queue starts its own clock. `clockMs` still holds the tick of
				// the previous run until the first frame lands, and the bar's very
				// first paint read that number — 已用时 jumped to the last run's
				// total for one frame, or for the whole run where rAF is missing.
				setClockMs((prev) => (prev >= updateJobs.startedAt ? prev : updateJobs.startedAt));
				let id = 0;
				const step = () => {
					const now = Date.now();
					setClockMs((prev) => (
						Math.floor(now / 1000) === Math.floor((prev || updateJobs.startedAt) / 1000) ? prev : now
					));
					id = requestAnimationFrame(step);
				};
				id = requestAnimationFrame(step);
				return () => { if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(id); };
			}, [updateJobs]);

			async function refresh() {
				const body = await api("/servers");
				// Anything but an array here (an `{ error }` body answered with 200, a
				// route that changed shape) used to reach `.map()` on the next render
				// and blank the page. The list is the page's spine: keep it an array.
				setUsageSupported(body?.usageSupported === true);
                const rows = keepSessionHealth(Array.isArray(body?.servers) ? body.servers : []);
                setServers(rows);
                const installed = new Map(rows.filter(row => !row.orphan).map(row => [JSON.stringify([row.source, row.name]), row]));
                const sync = item => {
                    if (!item?.proposedName) return item;
                    const row = installed.get(JSON.stringify(["catalog:" + item.source, item.proposedName]));
                    const match = Boolean(row && (!row.catalogId || row.catalogId === item.id));
                    return match === item.installed ? item : { ...item, installed: match };
                };
                setMarket(previous => previous && ({ ...previous, items: previous.items.map(sync) }));
                setDetail(sync);
				setRegistryError(typeof body.registryError === "string" ? body.registryError : "");
				return body.servers;
			}

			/**
			 * The skill space's list.
			 *
			 * Read on demand: three directories and ~400 frontmatters take a
			 * quarter second on a warm disk — fine for a space the user just
			 * switched to, wrong for every page load. `refresh` also asks the
			 * host to skip its own one-minute cache.
			 */
            async function loadSkills({ refresh: force = false } = {}) {
                const id = ++skillsRequest.current;
                setSkillsBusy(true);
                try {
                    const body = await api(`/skills${force ? "?refresh=1" : ""}`, { method: "GET" });
                    if (id !== skillsRequest.current) return;
                    if (!Array.isArray(body?.skills)) throw new Error("技能列表响应缺少 skills 数组");
                    setSkills(body);
                    if (!body.copies?.length) setSkillRegistryView(previous => previous.copiesOnly ? { ...previous, copiesOnly: false, page: 0 } : previous);
                    setSkillsError("");
                } catch (err) {
                    if (id !== skillsRequest.current) return;
                    setSkillsError(String(err.message || err));
                    throw err;
                } finally {
                    if (id === skillsRequest.current) setSkillsBusy(false);
                }
            }

			/**
			 * Read the skill market.
			 *
			 * Four upstreams are asked at once and each answers for itself: a dead
			 * one comes back as that source's `error` while the others still list.
			 */
			async function loadSkillMarket({ refresh = false, background = false, ...over } = {}) {
				const state = skillMarketRequest.current;
				const id = ++state.id;
				const changed = Object.keys(over).some(key => state.filters[key] !== over[key]);
                if (changed) setSkillMarket(null);
                const filters = state.filters = { ...state.filters, ...over };
				setSkillMarketBusy(true);
				setSkillMarketError("");
                setSkillMetricNote(null);
				try {
					const initial = id === 1 && !refresh && !background && !filters.query && filters.source === "all"
                        && filters.category === "all" && filters.sort === "default" && filters.limit === 20 && !filters.offset;
					const body = await api(initial ? "/skills/market?preferCache=1" : "/skills/market", initial ? { method: "GET" } : {
						method: "POST", body: JSON.stringify({ ...filters, refresh, preferCache: !refresh && !background }),
					});
					if (id !== state.id) return;
					if (!Array.isArray(body?.items)) throw new Error("Skill 市场返回了无效的列表");
                    if (!acceptListing(body)) return;
					if (body.paging) {
						state.filters = { ...filters, offset: body.paging.offset };
						setSkillMarketPage(Math.floor(body.paging.offset / body.paging.limit));
					}
					setSkillMarket(body);
                    if (!body.revalidate) void enrichSkillMetrics(body.items, refresh, id);
					setSkillMarketAppliedQuery(filters.query);
                    if (body.revalidate && !background) return loadSkillMarket({ background: true });
					if (!skillFullTouched.current) {
						const recorded = body.index?.modes ?? {};
						setSkillFullSel(Object.keys(recorded).filter(id => recorded[id] === "full"));
					}
				} catch (err) {
					if (id === state.id) setSkillMarketError(String(err.message || err));
				} finally {
					if (id === state.id) setSkillMarketBusy(false);
				}
			}

			const pollingCensus = Boolean(hostStatus?.census?.walking);
            useEffect(() => {
                if (!pollingCensus || authBusy) return;
                let closed = false;
                let timer;
                const poll = async () => {
                    try {
                        const state = await api("/census", { method: "GET", timeoutMs: 15000 });
                        if (closed) return;
                        if (typeof state?.walking !== "boolean") throw new Error("普查进度响应无效");
                        setHostStatus(prev => ({ ...prev, census: state }));
                        if (!state.walking) {
                            setAuthNote(state.writeError || state.partial || (state.complete ? "普查已完成" : "普查已结束"));
                            return;
                        }
                    } catch (error) {
                        if (closed) return;
                        setAuthNote("读取普查进度失败：" + error.message);
                    }
                    timer = setTimeout(poll, 3000);
                };
                timer = setTimeout(poll, 3000);
                return () => { closed = true; clearTimeout(timer); };
            }, [pollingCensus, authBusy]);

            const walkActive = Boolean(skillMarket?.walk || hostStatus?.skillIndex?.walking);
			function showWalkState(state) {
				if (typeof state?.walking !== "boolean") throw new Error("收录进度响应无效");
				setHostStatus(prev => ({ ...prev, skillIndex: state }));
				setSkillMarket(prev => prev && ({ ...prev, walk: state.walking ? state.progress : null, walkWriteError: state.writeError }));
			}
			useEffect(() => {
				if (!walkActive || skillWalkBusy || tab !== "skillmarket") return;
				let closed = false;
				let timer;
				const poll = async () => {
					try {
						const state = await api("/skills/market/walk", { method: "GET", timeoutMs: 15000 });
						if (closed) return;
						showWalkState(state);
						if (!state.walking) {
							if (!state.writeError) await loadSkillMarket({});
							return;
						}
					} catch (err) {
						if (closed) return;
						setSkillMarketError("读取收录进度失败：" + err.message);
					}
					if (!closed) timer = setTimeout(poll, 3000);
				};
				timer = setTimeout(poll, 3000);
				return () => { closed = true; clearTimeout(timer); };
			}, [walkActive, skillWalkBusy, tab]);

			async function skillIndexAction(action, full) {
				setSkillWalkBusy(true);
				setSkillMarketError("");
				try {
					const state = await api("/skills/market/walk", {
						method: "POST",
						body: JSON.stringify({ action, full: Array.isArray(full) ? full : skillFullSel }),
						timeoutMs: 15000,
					});
					showWalkState(state);
					if (!state.walking && !state.writeError) await loadSkillMarket({});
				} catch (err) {
					setSkillMarketError(String(err.message || err));
				} finally {
					setSkillWalkBusy(false);
				}
			}

			/**
			 * Pick which sources a walk should take to the end.
			 *
			 * Per source, because the costs are not comparable: SkillHub in full
			 * is 210k rows and a 200 MB file, ClawHub paces at 3 s per 20 rows and
			 * has no total, GitHub without a star floor is 38,486 repositories.
			 */
			function toggleSkillFull(id) {
				// Once the user has expressed a preference, a refresh must not
				// overwrite it with what the file happened to record.
				skillFullTouched.current = true;
				setSkillFullSel((prev) => (prev.includes(id)
					? prev.filter((entry) => entry !== id)
					: [...prev, id]));
			}

			/**
			 * Install one row the market handed us.
			 *
			 * Only the id travels: the host looks the row up in its own index, so a
			 * crafted body cannot name a different download or a different target.
			 */
            function openSkillChanges(action, id) {
                const items = (updateChecks.skill?.result?.actions || []).filter(row=>!id||row.id===id).filter(row => action === "rollback" ? row.canRollback : row.canUpdate || row.reason);
                setSkillBatch({ action, items: items.map(row => action === "rollback" ? { ...row, reason: null } : row) });
            }

            async function openSkillTrash() {
                setTrashBusy(true);
                setSkillNote("");
                try {
                    const { items } = await api("/skills/trash", { timeoutMs: 120000 });
                    setSkillBatch({ action: "restore", items });
                } catch (error) {
                    setSkillNote("读取回收站失败：" + error.message);
                } finally {
                    setTrashBusy(false);
                }
            }

            async function applySkillItem(item, batch) {
                if (batch.action === "restore" || batch.action === "remove") {
                    const result = await api("/skills/" + batch.action, { method: "POST", timeoutMs: 120000,
                        body: JSON.stringify({ id: item.id, registrationId: item.registrationId, confirm: true }) });
                    const removing = batch.action === "remove";
                    const destination = removing ? result.trashedTo : result.dir;
                    if (!result.ok || !destination || (!removing && result.id !== item.id)) throw new Error(result.error || "技能操作结果无效");
                    return { ...result, message: (removing ? "已移到回收目录 " : "已恢复到 ") + destination + (result.warning ? "。" + result.warning : "") };
                }
                if (batch.action === "install") {
                    const result = await api("/skills/market/install", { method: "POST", timeoutMs: 300000,
                        body: JSON.stringify({ id: item.id, root: batch.root, commit: batch.commit ?? (/^[a-f0-9]{40}$/i.test(item.install?.ref) ? item.install.ref : undefined) }) });
                    if (!result.ok || !result.dir) throw new Error(result.error || "安装结果无效");
                    return { ...result, message: "已安装到 " + result.dir + " · " + result.files + " 个文件" };
                }
                const result = await api("/skills/change", { method: "POST", timeoutMs: 300000,
                    body: JSON.stringify({ id: item.id, action: batch.action, token: item.token, confirm: true }) });
                if (!result.ok || result.id !== item.id || !result.backup) throw new Error(result.error || "技能变更结果无效");
                return { ...result, message: (result.version ? "当前版本 " + result.version.slice(0, 12) + " · " : "") + "原目录备份在 " + result.backup };
            }

            async function finishSkillBatch(done, batch, summary) {
                setSkillNote(summary);
                setUpdateChecks(before => {
                    if (["install", "restore", "remove"].includes(batch.action) || !before.skill?.result) return { ...before, skill: null };
                    const report = before.skill.result;
                    const changed = new Map(done.map(({ item, result }) => [item.id, result]));
                    const actions = report.actions.flatMap(row => {
                        const result = changed.get(row.id);
                        if (!result) return [row];
                        if (!result.next) return [];
                        return [{ ...row, ...result.next, current: result.version?.slice(0, 12), latest: null, revision: null, reason: null }];
                    });
                    return { ...before, skill: actions.length ? { result: { ...report, actions, changed: summary } } : null };
                });
                await loadSkills({ refresh: true });
            }

            async function doInstallMarket(item) {
                if (!item || skillMarketInstalling) return;
                setSkillMarketInstalling(item.id);
                setSkillNote("");
                try {
                    const root = installRoot;
                    if (item.browseRepository) {
                        const data = await api("/skills/market/repository", {
                            method: "POST", body: JSON.stringify({ id: item.id }), timeoutMs: 65000,
                        });
                        if (!Array.isArray(data.items) || !/^[a-f0-9]{40}$/i.test(data.commit)) throw new Error("仓库目录响应无效");
                        setSkillBatch({ action: "install", repo: data.repo, commit: data.commit, root,
                            destination: skills?.roots?.find(entry => entry.id === root)?.dir || root,
                            items: data.items.map(row => ({ ...row, installed: skillMarketInstalled.includes(row.id) })) });
                        return;
                    }
                    const result = await applySkillItem(item, { action: "install", root });
                    setSkillNote(result.message + " · 重启 DSH 后可用");
                    setUpdateChecks(previous => ({ ...previous, skill: null }));
                    try { await loadSkills({ refresh: true }); }
                    catch (error) { setSkillNote("安装已完成，刷新技能列表失败：" + error.message); }
                } catch (error) {
                    setSkillNote((item.browseRepository ? "读取仓库失败：" : "安装失败：") + error.message);
                } finally {
                    setSkillMarketInstalling("");
                }
            }

			/** Arrow keys select a space while focus stays on the tab list. */
			function onSpacesKeyDown(event) {
				if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
				if (typeof event.preventDefault === "function") event.preventDefault();
				switchSpace(space === "mcp" ? "skill" : "mcp");
			}

			/** Switching spaces is also the moment the other side is first read. */
			function switchSpace(next) {
				setSpace(next);
				setSkillNote("");
				// A server id and a skill id are two different namespaces: the
				// filter from one space would match nothing in the other, so the
				// feed starts unfiltered rather than looking mysteriously empty.
				setCallFilter("");
				setCallQuery("");
                setCallView(CALL_VIEW_DEFAULT);
				// The resource and the view are independent choices on the same bar.
				if (tab !== "calls") {
					const inMarket = tab === "market" || tab === "skillmarket";
					setTab(next === "mcp" ? (inMarket ? "market" : "registry") : (inMarket ? "skillmarket" : "skillregistry"));
				}
				if (next === "skill" && !skills && !skillsBusy) loadSkills().catch(() => {});
			}

			/**
			 * Hand one scanned folder to the host's file manager.
			 *
			 * The id comes from the scan, never from the page: the host opens
			 * only paths it listed itself, so this cannot become a "launch
			 * anything on this machine" endpoint.
			 */
			async function doRevealSkill(skill) {
				setSkillNote("");
				try {
					const out = await api("/skills/reveal", {
						method: "POST",
						body: JSON.stringify({ id: skill.id ?? skill.name }),
					});
					setSkillNote(out?.ok
						? `已在文件管理器里打开：${out.dir ?? skill.dir ?? ""}`
						: `打开目录失败：${out?.error ?? "宿主没有给出原因"}`);
				} catch (err) {
					setSkillNote(`打开目录失败：${String(err.message || err)}`);
				}
			}

			/**
			 * Move the confirmed skill into the plugin's trash directory.
			 *
			 * `confirm: true` is part of the request, not a UI detail: the host
			 * refuses a bare id, so a stale page cannot move a skill the reader
			 * never saw. The answer names where it went — that path is the only
			 * way back, and it is shown, not just logged.
			 */
			async function confirmRemoveSkill() {
				const skill = skillRemove;
				if (!skill || skillRemoving) return;
				setSkillRemoving(true);
				setSkillNote("");
				try {
					const out = await api("/skills/remove", {
						method: "POST",
						body: JSON.stringify({ id: skill.id ?? skill.name, registrationId: skill.registrationId, confirm: true }),
					});
					if (out?.ok) {
						setSkillNote(`已移到回收目录：${out.trashedTo ?? ""}${out.warning ? `。${out.warning}` : ""}`);
						setSkillRemove(null);
                        setUpdateChecks(previous => ({ ...previous, skill: null }));
						setSkillTarget(null);
						await loadSkills({ refresh: true }).catch(err => {
                            setSkillNote(`技能已移入回收目录，但刷新列表失败：${String(err.message || err)}；请重新扫描确认状态`);
                        });
					} else {
						setSkillNote(`移除失败：${out?.error ?? "宿主没有给出原因"}`);
					}
				} catch (err) {
					setSkillNote(`移除失败：${String(err.message || err)}`);
				} finally {
					setSkillRemoving(false);
				}
			}

			useEffect(() => {
				refresh().catch((err) => setError(String(err.message || err)));
				loadSources();
				loadStatus();
				// The Skill pill shows how many skills the host found; that number
				// belongs on screen before the user ever clicks over to Skill, so
				// the list is read once up front instead of on first switch.
				loadSkills().catch(() => {});
			}, []);

			// 第一次拿到服务器列表后问一次翻译：一批最多 I18N_MAX_ITEMS 句，宿主机自己
			// 缓存，所以同一句话整台机器只翻一次。失败不弹错误——面板照常显示原文，
			// 「翻译不了」不该比「看清楚这台服务器干什么」更重要。
			useEffect(() => {
				if (!Array.isArray(servers) || servers.length === 0) return;
				const lang = pageLanguage();
				const items = [];
				for (const row of servers) {
					const about = row && row.about;
					if (!about || about.source !== "server" || typeof about.text !== "string") continue;
					if (about.text.trim() === "") continue;
					const key = aboutKey(lang, about.text);
					if (requestedAbout.has(key)) continue;
					requestedAbout.add(key);
					items.push({ name: row.name, text: about.text, source: about.source });
				}
				if (items.length === 0) return;
				api("/about-i18n", { method: "POST", body: JSON.stringify({ lang, items }), timeoutMs: 20000 })
					.then((reply) => {
						const translations = {};
						for (const [name, text] of Object.entries(reply?.translations ?? {})) {
							if (typeof text !== "string" || text === "") continue;
							const source = servers.find((row) => row && row.name === name)?.about?.text;
							if (typeof source === "string") translations[aboutKey(lang, source)] = text;
						}
						if (Object.keys(translations).length > 0) setAboutI18n((prev) => ({ ...prev, ...translations }));
					})
					.catch(() => { /* 保留原文 */ });
			}, [servers]);

			/**
			 * Which build is answering, and with which data files.
			 *
			 * One line of text, not a panel: the page has to stay readable, and
			 * the one fact worth interrupting for — the files on disk are newer
			 * than the running process — is called out on that same line.
			 */
			async function loadStatus() {
                const request = ++statusRequest.current;
				try {
					const status = await api("/status?view=panel");
                    if (request !== statusRequest.current) return;
                    syncMarketEpoch(status.marketEpoch);
                    setHostStatus(status);
					setStatusError("");
				} catch (err) {
					if (request !== statusRequest.current) return;
                    const text = String(err.message || err);
					// An older host has no such route. That is a version fact
					// about the host, not a failure of this page, so it is not
					// shown as one.
					setStatusError(text.includes("404") ? "" : text);
				}
			}

			/**
			 * The host's own record of what the plugin did.
			 *
			 * Read on demand rather than with the page: it is the second thing
			 * somebody looks at, not the first, and every other part of this
			 * panel works without it.
			 */
			async function loadEvents() {
				setLogBusy(true);
				try {
					const body = await api("/events");
					setEventLog({
						events: Array.isArray(body.events) ? body.events : [],
						damaged: Number(body.damaged) || 0,
						total: Number(body.total) || 0,
							note: body.persistence?.ok === false ? body.persistence.error : "",
							persistence: body.persistence,
					});
				} catch (err) {
					const text = String(err.message || err);
					// An older host has no such route. That is the same version
					// fact /status reports (and the page already knows how to
					// say it), so it is said inside the log box where the user
					// just looked, rather than as a failure of the whole page —
					// and never as "这次运行还没有记录", which would be a lie
					// about a log nobody could read.
					setEventLog({
						events: [], damaged: 0, total: 0,
						note: text.includes("404")
							? "宿主插件还是旧版本（没有 /api/overall-mcp/events）；重启 DSH 后再看运行日志"
							: `读取运行日志失败：${text}`,
					});
				} finally {
					setLogBusy(false);
				}
			}

			function toggleLog() {
				const next = !logOpen;
				setLogOpen(next);
				if (next) loadEvents();
			}

			/**
			 * Hand the host a GitHub token.
			 *
			 * This is the one place the panel sends a secret, so it sends it once
			 * and forgets it: the box is cleared whether or not GitHub accepted
			 * it, because a rejected token left in the field invites saving it
			 * again. What comes back is a mask, and that is what the panel shows
			 * from then on.
			 */
			async function saveGithubToken() {
				const token = authDraft.trim();
				if (!token || authBusy) return;
				setAuthBusy(true);
				setAuthNote("");
				try {
					const saved = await api("/auth", { method: "POST", body: JSON.stringify({ token }) });
					setAuthDraft("");
					const masked = saved?.masked ? `${saved.masked}` : "该凭据";
					setAuthNote(saved?.error
						? `GitHub 拒绝了它：${saved.error}`
						: `已启用 ${saved?.login ? `${saved.login} 的` : ""}凭据（${masked}）`);
					await loadStatus();
					if (logOpen) loadEvents();
				} catch (err) {
					setAuthNote(`保存失败：${String(err.message || err)}`);
				} finally {
					setAuthBusy(false);
				}
			}

			/**
			 * Ask the host to look for a local `gh` login.
			 *
			 * Spawning that process is a discovery, not a page load, which is why
			 * it is a button and why the route has to be told to do it (`?gh=1`).
			 */
			async function discoverGithubLogin() {
				if (authBusy) return;
				setAuthBusy(true);
				setAuthNote("");
				try {
					const found = await api("/auth?gh=1");
					setAuthNote(found?.inUse
						? `已用本机 gh 登录：${found.login ?? found.masked ?? "已认证"}`
						: found?.note || "本机没有可用的 gh 登录（未安装 gh，或它还没登录）");
					// An empty-handed detection is not a dead end: it is the moment
					// the box should stop offering the verb that just failed and
					// offer the one that cannot fail for lack of a local tool.
					setWebLogin(!found?.inUse);
					await loadStatus();
					if (logOpen) loadEvents();
				} catch (err) {
					setAuthNote(`检测失败：${String(err.message || err)}`);
				} finally {
					setAuthBusy(false);
				}
			}

			/** Remove a stored credential and go back to 60 requests an hour. */
			async function clearGithubToken() {
				if (authBusy) return;
				setAuthBusy(true);
				setAuthNote("");
				try {
					const cleared = await api("/auth", { method: "DELETE" });
					setAuthNote(cleared?.removed ? "已移除本插件保存的 token" : "本插件没有保存过 token");
					await loadStatus();
					if (logOpen) loadEvents();
				} catch (err) {
					setAuthNote(`移除失败：${String(err.message || err)}`);
				} finally {
					setAuthBusy(false);
				}
			}

			/**
			 * Ask for a census now, or end the one running.
			 *
			 * Both verbs existed in the host as side effects and neither was
			 * reachable: a walk only ever started because someone happened to
			 * browse the GitHub source, and once started it paced itself at 6.5s
			 * per request for up to 48 requests with no way to say stop. The
			 * button is the whole feature — the host already knew how to end one
			 * (this file's `dispose` did it), it just had no caller.
			 */
			async function censusAction(action) {
				if (authBusy) return;
				setAuthBusy(true);
				try {
					const state = await api("/census", { method: "POST", body: JSON.stringify({ action }), timeoutMs: 15000 });
					if (action === "stop") {
						setAuthNote(state?.stopping ? "已请求停止普查" : "没有在跑的普查");
					} else if (state?.started) {
						setAuthNote("普查已开始，每次请求最多读取 100 个仓库");
					} else if (state?.skipped === "quota") {
						setAuthNote(`搜索额度还没恢复，约 ${Math.ceil((state.waitMs ?? 0) / 1000)} 秒后再试`);
					} else {
						setAuthNote("普查已经在跑了");
					}
					await loadStatus();
					if (logOpen) loadEvents();
				} catch (err) {
					setAuthNote(`普查操作失败：${String(err.message || err)}`);
				} finally {
					setAuthBusy(false);
				}
			}

			/**
			 * Ask the host to carry the install-command recovery on, or to end
			 * the pass running.
			 *
			 * The walk reads a repository's manifest files to turn a GitHub row
			 * into a row with a runnable command; it is the longest thing this
			 * plugin does (150ms between rows, up to 25 minutes and 6000 requests
			 * per pass), and until this function existed the only way to end one
			 * was to unload the plugin — the `dispose` path aborted it, no caller
			 * did.
			 */
			async function evidenceAction(action) {
				if (authBusy) return;
				setAuthBusy(true);
				try {
					const state = await api("/install-evidence", {
						method: "POST", body: JSON.stringify({ action }), timeoutMs: 15000,
					});
					if (action === "stop") {
						setAuthNote(state?.stopping ? "正在停止恢复安装命令…" : "没有在跑的恢复");
					} else if (state?.started) {
						setAuthNote("开始恢复安装命令，每个仓库 0.15 秒");
					} else if (state?.skipped === "no-census") {
						setAuthNote("还没有普查索引，先做一次普查");
					} else if (state?.skipped === "nothing-to-do") {
						setAuthNote("没有需要补的仓库了");
					} else {
						setAuthNote("恢复已经在跑了");
					}
					await loadStatus();
					if (logOpen) loadEvents();
				} catch (err) {
					setAuthNote(`恢复安装命令失败：${String(err.message || err)}`);
				} finally {
					setAuthBusy(false);
				}
			}

			/**
			 * One line per event, in the order a person reads it: when, what kind
			 * of thing, then only the fields that kind actually carries.
			 *
			 * A generic JSON dump was the alternative and it is worse here — the
			 * log is scanned for the one line that says why, and a wall of braces
			 * is how that line stays hidden. Every field is read defensively: an
			 * old line written by a newer plugin version must not break the list.
			 */
			function sourceHealth(events) {
                const latest = new Map();
                for (const event of events) {
                    if (event.kind !== "source" || !event.source || (event.cached && !event.error)) continue;
                    latest.set(event.source, event);
                }
                if (!latest.size) return null;
                const rows = [...latest.values()];
                const failures = rows.filter(row => row.error || row.index?.complete === false);
                return createElement("details", { key: "source-health", style: { marginBlock: 8, overflowWrap: "anywhere", fontSize: 13, maxHeight: 140, overflowY: "auto" } }, [
                    createElement("summary", { key: "summary", style: { cursor: "pointer" } },
                        `MCP 数据源最近记录 · ${rows.length} 个来源 · ${failures.length} 个异常或未完成`),
                    ...rows.map(row => createElement("div", { key: row.source },
                        [SOURCE_LABELS["catalog:" + row.source] ?? row.source, new Date(row.at).toLocaleString(),
                            row.error ? (row.stale ? "使用旧缓存 · " : "") + row.error
                                : row.index ? `本地索引 ${row.index.rows} 条 · ${row.index.complete ? "已完成" : row.index.partial || "未完成"}`
                                    : `${row.items} 条`].join(" · "))),
                ]);
            }

            function formatEvent(event) {
				if (!event || typeof event !== "object") return String(event ?? "");
				const at = typeof event.at === "string" ? new Date(event.at).toLocaleTimeString() : "";
				const parts = [at, event.kind];
				// Everything the fields below already say, so the tail does not
				// repeat it.
				const known = new Set(["at", "kind", "action", "source", "target", "query", "items",
					"ms", "waitMs", "cached", "notModified", "files", "rows", "error", "note",
					"masked", "login"]);
				if (event.action) parts.push(event.action);
				if (event.source) parts.push(event.source);
				if (event.target) parts.push(event.target);
				if (event.query) parts.push(`“${event.query}”`);
				if (typeof event.items === "number") parts.push(`${event.items} 条`);
				if (typeof event.ms === "number") parts.push(`${event.ms} ms`);
				if (typeof event.waitMs === "number") parts.push(`等待 ${Math.ceil(event.waitMs / 1000)} 秒`);
				if (event.cached) parts.push("缓存");
				if (event.notModified) parts.push(`304 ×${event.notModified}`);
				if (typeof event.files === "number") parts.push(`${event.files} 台`);
				if (typeof event.rows === "number") parts.push(`${event.rows} 行`);
				if (event.error) parts.push(`✗ ${event.error}`);
				if (event.note) parts.push(event.note);
				// A credential line names the mask and the account. The host has
				// no token to print even if this page asked for one.
				if (event.masked) parts.push(event.masked);
				if (event.login) parts.push(event.login);
				// Whatever this version of the panel does not know by name still
				// shows up: the log exists to explain a failure nobody planned
				// for, so a field added by a newer host must not become
				// invisible here. Falsy extras are left out (`cached: false`,
				// `skipped: 0`) so the line stays readable, and arrays keep
				// their element count rather than their contents.
				for (const [key, value] of Object.entries(event)) {
					if (known.has(key)) continue;
					if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
						if (value === "" || value === false || value === 0) continue;
						parts.push(`${key}=${value}`);
					} else if (Array.isArray(value) && value.length > 0) {
						parts.push(`${key}[${value.length}]`);
					}
					if (parts.length >= 14) { parts.push("…"); break; }
				}
				return parts.filter((part) => part !== undefined && part !== null && part !== "").join(" · ");
			}

			/**
			 * The user's own catalogue sources. Kept in its own request because it
			 * answers a different question from the listing ("what am I pointing
			 * at" vs "what is on the market") and the page needs it before it has
			 * any listing at all: the source filter and the per-source status line
			 * both name these rows.
			 */
			async function loadSources() {
				try {
					const body = await api("/sources");
					setCatalogSources({
						sources: Array.isArray(body.sources) ? body.sources : [],
						max: Number(body.max) > 0 ? Number(body.max) : 8,
						error: typeof body.error === "string" ? body.error : "",
					});
					setSourcesMissing(false);
				} catch (err) {
					const text = String(err.message || err);
					// An old host has no such route; that is a version fact, not a
					// failure of this page.
					const missing = text.includes("404");
					setSourcesMissing(missing);
					setCatalogSources({ sources: [], max: 8, error: missing ? "" : text });
				}
			}

			async function addCatalogSource() {
				const url = sourceDraft.trim();
				if (!url) { setSourceNote("先填一个 https 地址"); return; }
				setSourceBusy(true); setSourceNote("");
				try {
					const body = await api("/sources", { method: "POST", body: JSON.stringify({ url }) });
					setCatalogSources({ sources: body.sources ?? [], max: body.max ?? 8, error: "" });
					setSourceDraft("");
					setSourceNote(`已添加「${body.source?.label ?? url}」，正在重新拉取…`);
					setSourcesOpen(true);
					await loadMarket({ refresh: true });
					setSourceNote(`已添加「${body.source?.label ?? url}」`);
				} catch (err) {
					// The host refuses with a reason a user can act on (只接受 https、
					// 地址已添加过、上限 8 个); show it verbatim.
					setSourceNote(String(err.message || err));
				} finally {
					setSourceBusy(false);
				}
			}

			async function removeCatalogSource(id, label) {
				setSourceBusy(true); setSourceNote("");
				try {
					await api("/sources/remove", { method: "POST", body: JSON.stringify({ id }) });
                    setMarket(null);
                    setDetail(null);
                    if (marketRequest.current.filters.source === id) {
                        marketRequest.current.filters.source = "";
                        setMarketSource("");
                    }
					// Its rows must not come back from the listing this page already
					// holds, so the market is re-read rather than filtered here.
					setCatalogSources((prev) => ({ ...(prev ?? {}), sources: (prev?.sources ?? []).filter((s) => s.id !== id) }));
					setSourceNote(`已移除「${label}」`);
					await loadMarket({ refresh: true });
				} catch (err) {
					setSourceNote(String(err.message || err));
				} finally {
					setSourceBusy(false);
				}
			}

			/**
			 * Ask the host to look for install commands where the listing has none.
			 *
			 * The GitHub census knows thousands of repositories and none of them
			 * says how to run it, so the host walks the repositories themselves —
			 * a background job that costs thousands of requests and takes minutes.
			 * It starts when a reader actually opens the market (here) rather than
			 * on plugin load, and this page does not wait for it: the next visit
			 * finds the recovered commands on the rows. At most one ask per mount.
			 */
			// A ref, not an object in the render scope: this component re-renders on
			// every enrichment tick and every busy toggle, and a plain `{ done }` was
			// rebuilt with each of them — 「一次」 never held, so opening the market
			// re-POSTed the (expensive) walk on every repaint.
			const evidenceAskedRef = useRef(false);
			function askForInstallEvidence() {
				if (evidenceAskedRef.current) return;
				evidenceAskedRef.current = true;
				// Never fails the tab, never blocks it: the walk is the host's job
				// and a refusal there is reported next time the market is read.
				// The verb is explicit even though a bare POST still means "start"
				// (older panels send that, and the route keeps accepting it).
				api("/install-evidence", {
					method: "POST", body: JSON.stringify({ action: "start" }), timeoutMs: 15000,
				}).catch(() => {});
			}

			async function loadMarket(options = {}) {
                const state = marketRequest.current;
                const id = ++state.id;
                const initialStamp = state.censusStamp;
                if ((options.source ?? state.filters.source) !== state.filters.source ||
                    (options.query ?? state.filters.query) !== state.filters.query) setMarket(null);
                const filters = state.filters = {
                    query: options.query ?? state.filters.query,
                    source: options.source ?? state.filters.source,
                };
                if (options.keepPage !== true) setMarketPage(0);
				setMarketBusy(true); setMarketError("");
				try {
					const body = await api("/catalog", {
						method: "POST",
						timeoutMs: 120000,
						body: JSON.stringify({
							query: filters.query,
							source: filters.source,
							limit: 10000,
                            preferCache: !options.refresh && !options.background,
                            previewIds: !options.complete && !options.refresh && !options.background && !market && !filters.source && !filters.query
                                ? [...editorialById.keys()] : undefined,
                            refresh: options.refresh === true,
						}),
					});
                    if (id !== state.id) return;
                    if (!Array.isArray(body?.items)) throw new Error("连接器市场响应缺少 items 数组");
                    if (!acceptListing(body)) return;
                    if (state.censusStamp && state.censusStamp !== initialStamp && body.githubStamp !== state.censusStamp &&
                        ["", "github-mcp", "census"].includes(filters.source)) {
                        return loadMarket({ keepPage: true, complete: true });
                    }
                    const { servers: receivedServers, ...listing } = body;
                    setMarket({ ...listing, listingRevision: id, metricsRefresh: options.refresh === true });
                    if (body.census?.walking) setHostStatus(prev => ({ ...prev, census: body.census }));
                    setDetail(previous => previous ? body.items.find(item => itemKeyOf(item) === itemKeyOf(previous)) ?? previous : null);
                    setMarketAppliedQuery(filters.query);
					if (Array.isArray(receivedServers)) {
                        const received = keepSessionHealth(receivedServers);
						setServers(previous => previous ? previous.map(row => {
							const next = received[row.slot];
							if (!next || next.name !== row.name || next.source !== row.source) return row;
							return { ...row, artworkKey: next.artworkKey ?? row.artworkKey, icon: next.icon ?? row.icon, iconCandidates: next.iconCandidates ?? row.iconCandidates, config: row.config ?? next.config };
						}) : received);
					}
					setMarketAt(body.fetchedAt ? new Date(body.fetchedAt).toLocaleTimeString() : "");
					// A new listing invalidates the page you were on — unless the
					// reader stayed where they were: installing from page 7 of a
					// source keeps the context that made them install.
					if (options.keepPage !== true) setMarketPage(0);

                    if (body.firstScreen && !options.complete) return loadMarket({ complete: true, keepPage: true });
                    if (body.revalidate && !options.background) return loadMarket({ background: true, keepPage: true });
                    askForInstallEvidence();
				} catch (err) {
					if (id !== state.id) return;
					const text = String(err.message || err);
					// A bare 404 means the host bundle running in this window predates
					// the market route (the plugin was updated while the app was open).
					setMarketError(text.includes("404")
						? "宿主插件还是旧版本（缺少 /api/overall-mcp/catalog）。请完全退出 DSH 后重新打开，或在本页刷新一次再试。"
						: text);
				} finally {
					if (id === state.id) setMarketBusy(false);
				}
			}

            /** Measure the visible page in batches of 30. Cache successes for
             * five minutes; explicit refresh bypasses it once per listing.
             * Failed measurements retain old numbers with a visible warning. */
            async function enrichStars(items, refresh = false) {
                const repos = [...new Set(items.map(repoKeyOf).filter(Boolean))];
                const wanted = repos.filter(key => {
                    const hit = repoStats[key];
                    const force = refresh && metricRefreshStamp.current.get(key) !== market?.listingRevision;
                    if (force) metricRefreshStamp.current.set(key, market?.listingRevision);
                    return force || !hit || hit.stale || !hit.fetchedAt || Date.now() - Date.parse(hit.fetchedAt) >= 300_000;
                });
                if (!wanted.length) { setStarNote(""); return; }
                const batch = ++statsBatch.current;
                const revisions = new Map(wanted.map(key => {
                    const id = Symbol(key);
                    statsRequests.current.set(key, id); return [key, id];
                }));
                setStatsBusy(true);
                const failures = [];
                try {
                    for (let offset = 0; offset < wanted.length; offset += 30) {
                        const chunk = wanted.slice(offset, offset + 30);
                        const body = await api("/repo-stats", { method: "POST", timeoutMs: 120000, body: JSON.stringify({ repos: chunk, refresh }) });
                        if (!body?.stats || typeof body.stats !== "object") throw new Error("仓库统计响应格式无效");
                        const errors = body.errors ?? (body.rateLimited ? chunk.map(repo => ({ repo, message: "GitHub 访问限额已用完" })) : []);
                        for (const key of chunk) if (!body.stats[key] && !errors.some(row => row.repo === key)) errors.push({ repo: key, message: "来源未返回仓库统计" });
                        failures.push(...errors);
                        setRepoStats(previous => {
                            const next = { ...previous };
                            for (const key of chunk) {
                                if (statsRequests.current.get(key) !== revisions.get(key)) continue;
                                const error = errors.find(row => row.repo === key);
                                if (body.stats[key] || next[key] || error) next[key] = {
                                    ...next[key], ...body.stats[key], stale: Boolean(error), error: error?.message ?? null,
                                };
                            }
                            return next;
                        });
                        if (body.rateLimited) { failures.push(...wanted.slice(offset + 30).map(repo => ({ repo, message: "访问限额已用完，本次未更新" }))); break; }
                    }
                    if (batch === statsBatch.current) setStarNote(failures.length
                        ? `${failures.length} 个仓库的统计未能更新，保留已有数字。可稍后刷新，或检查 GitHub 登录与访问额度。`
                        : "");
                } catch (error) {
                    if (batch === statsBatch.current) setStarNote(`仓库统计更新失败，当前数字可能是旧数据：${String(error.message || error)}`);
                    setRepoStats(previous => {
                        const next = { ...previous };
                        for (const key of wanted) if (statsRequests.current.get(key) === revisions.get(key)) next[key] = { ...next[key], stale: true, error: String(error.message || error) };
                        return next;
                    });
                } finally { if (batch === statsBatch.current) setStatsBusy(false); }
            }

			/**
			 * Preview pictures for the cards, one bounded request per market load.
			 *
			 * READMEs are fetched by the host, not the page: they run to a
			 * megabyte on the big awesome lists and the raw host answers bursts
			 * with a rate limit. Only the ranked URLs come back, cached for
			 * hours, so paging through the market costs one request once.
			 *
			 * A failure is not fatal — a card without a picture is a complete
			 * card — but it is no longer silent: the host says which repos it
			 * could not ask about, and those are listed with a 重试 control
			 * instead of rendering as "this repo has no images".
			 */
            async function enrichMedia(items, refresh = false) {
                const repos = [...new Set(items.map(repoKeyOf).filter(Boolean))].filter(key => refresh || !repoMedia[key]);
                const revisions = new Map(repos.map(key => {
                    const id = Symbol(key);
                    mediaRequests.current.set(key, id); return [key, id];
                }));
                for (let offset = 0; offset < repos.length; offset += 24) {
                    const chunk = repos.slice(offset, offset + 24);
                    const current = key => revisions.has(key) && mediaRequests.current.get(key) === revisions.get(key);
                    try {
                        const body = await api("/repo-media", { method: "POST", timeoutMs: 120000, body: JSON.stringify({ repos: chunk, refresh }) });
                        if (!body?.media || typeof body.media !== "object") throw new Error("配图响应格式无效");
                        setRepoMedia(previous => ({ ...previous, ...Object.fromEntries(Object.entries(body.media).filter(([key]) => current(key))) }));
                        setMediaFailures(previous => [...previous.filter(row => !chunk.includes(row.repo) || !current(row.repo)), ...(body.errors ?? []).filter(row => current(row.repo))]);
                    } catch (error) {
                        setMediaFailures(previous => [...previous.filter(row => !chunk.includes(row.repo) || !current(row.repo)), ...chunk.filter(current).map(repo => ({ repo, error: String(error.message || error) }))]);
                    }
                }
            }

            function mergeSkillMetrics(result) {
                const update = rows => rows?.map(item => result[item.id] ? {...item,...result[item.id]} : item);
                setSkillMarket(previous => previous && ({...previous,items:update(previous.items),
                    recommendationCandidates:update(previous.recommendationCandidates)}));
            }

            async function loadRecommendationArtwork(picks) {
                const listingId = skillMarketRequest.current.id;
                const ids = picks.filter(item => item.source === "clawhub" && !item.lucide && !item.emoji &&
                    !avatarSource(item.icon) && !item.ownerAvatar && !skillMarket.items.some(row=>row.id===item.id)).map(item=>item.id);
                if (!ids.length) return;
                try {
                    const body = await api("/skills/market/metrics", {method:"POST", timeoutMs:25000, body:JSON.stringify({ids})});
                    if (listingId !== skillMarketRequest.current.id) return;
                    if (ids.some(id=>!body?.items?.[id])) throw new Error("推荐技能详情响应不完整");
                    mergeSkillMetrics(body.items);
                    if (body.errors?.length) console.warn("[overall-mcp] 推荐技能详情不完整",body.errors);
                } catch (error) {
                    if (listingId !== skillMarketRequest.current.id) return;
                    mergeSkillMetrics(Object.fromEntries(ids.map(id=>[id,{iconIssue:"推荐技能图标请求失败：" + error.message}])));
                    console.warn("[overall-mcp] 推荐技能图标请求失败",ids,error);
                }
            }

            async function enrichSkillMetrics(items, refresh, listingId) {
                if (listingId !== skillMarketRequest.current.id) return;
                const id = ++skillMetricRequest.current;
                const targets = items.filter(item => !item.collection && ['clawhub', 'skillhub', 'github'].includes(item.source));
                const ids = targets.map(item => item.id);
                const report = failures => setSkillMetricNote(failures.length ? {
                    listingId, failures, message:`本页 ${failures.length} 项统计更新失败，保留已有数字，查看原因`
                } : null);
                if (!ids.length) { setSkillMetricNote(null); return; }
                setSkillMetricNote({message:"正在更新本页下载量和 Star…"});
                try {
                    const body = await api("/skills/market/metrics", { method: "POST", timeoutMs: 25000, body: JSON.stringify({ ids, refresh }) });
                    if (id !== skillMetricRequest.current || listingId !== skillMarketRequest.current.id) return;
                    if (!Array.isArray(body?.errors) || ids.some(key=>typeof body.items?.[key]?.metrics?.stale !== "boolean")) {
                        throw new Error("技能统计响应不完整，请重新刷新市场");
                    }
                    mergeSkillMetrics(body.items);
                    report(targets.filter(item=>body.items[item.id].metrics.stale).map(item=>({
                        item, error:body.items[item.id].metrics.error || "来源未提供最新统计，请稍后重试"
                    })));
                } catch (error) {
                    if (id !== skillMetricRequest.current || listingId !== skillMarketRequest.current.id) return;
                    console.warn("[overall-mcp] 技能统计请求失败",ids,error);
                    report(targets.map(item=>({item,error:String(error.message || error)})));
                }
            }

			/**
			 * Read the feed for one space.
			 *
			 * Everything a reader can change (time window, one server or skill,
			 * the words in the box) is a query parameter: the host owns the
			 * filtering, so the page never filters a page of rows and calls it a
			 * total.
			 */
			async function loadCalls(options) {
				const asked = options ?? {};
				const spaceNow = asked.space ?? space;
				const rangeNow = asked.range ?? callRange;
				const params = new URLSearchParams({ space: spaceNow, range: rangeNow, scope: "retained" });
				const filterNow = asked.filter ?? callFilter;
				const qNow = asked.q ?? callQuery;
				// A reading rule, so the panel chooses it and the host folds on read.
				// Omitted until there is a choice: the host answers with the window it
				// used, so the default does not live in two places.
				const mergeNow = asked.merge ?? callMergeChoice;
				if (spaceNow === "skill" && mergeNow !== null && mergeNow !== undefined) {
					params.set("merge", String(mergeNow));
				}
				if (filterNow) params.set("filter", filterNow);
				if (qNow) params.set("q", qNow);
				const request = (callsRequest.current ?? 0) + 1;
                callsRequest.current = request;
                setCalls(null);
                setCallsBusy(true);
				setCallsError("");
				setCallsNote("");
				try {
					const body = await api("/calls?" + params.toString(), { method: "GET" });
					if (callsRequest.current !== request) return;
                    // A resource selected in another window must not remain as
                    // a hidden zero-count filter after its events age out.
                    if (filterNow && Array.isArray(body?.rail) && !body.rail.some(item => item.id === filterNow)) setCallFilter("");
                    setCalls(body && typeof body === "object" ? body : null);
					const today = body?.stats?.today;
					if (Number.isFinite(today)) setCallBadges((prev) => ({ ...prev, [spaceNow]: today }));
				} catch (err) {
					if (callsRequest.current === request) setCallsError(String(err.message || err));
				} finally {
					if (callsRequest.current === request) setCallsBusy(false);
				}
			}

			/**
			 * The two badges, read once at mount.
			 *
			 * 「今日」 has a fixed meaning per space (MCP counts tool calls, Skill
			 * counts loads plus triggers), so it cannot be a single number that
			 * follows the tab; and a badge that appears only after the tab opens
			 * would be no badge at all.
			 */
			async function refreshCallBadges() {
				const read = async (asked) => {
					try {
						const body = await api("/calls?space=" + asked + "&range=1h", { method: "GET" });
						const today = body?.stats?.today;
						if (Number.isFinite(today)) setCallBadges((prev) => ({ ...prev, [asked]: today }));
					} catch {
						// A badge is not worth an error line: the tab reports its own failures.
					}
				};
				await Promise.all([read("mcp"), read("skill")]);
			}

			/** What is on screen, as JSON — the same rows, with the filters that produced them. */
			async function exportCalls(view = {}) {
				const rows = Array.isArray(view.rows) ? view.rows : [];
				const text = JSON.stringify({ space, range: callRange, filter: callFilter, q: callQuery, eventFilter: view.eventFilter ?? "all", rows }, null, 2);
				try {
					await navigator.clipboard.writeText(text);
					setCallsNote("已复制 " + rows.length + " 条 JSON");
				} catch {
					setCallsNote("复制失败：这个窗口不允许写剪贴板。可以逐条点「展开」看请求与响应。");
				}
			}

			// The badge counts before either tab is opened.
			useEffect(() => {
				void refreshCallBadges();
			}, []);

			// The feed re-asks when a control changes. The words in the box do not:
			// they filter the rows already on screen, so typing never costs a request.
			useEffect(() => {
				if (tab !== "calls") return;
				void loadCalls({ range: callRange, filter: callFilter, space, q: "" });
			}, [tab, space, callRange, callFilter, callMergeChoice]);

			// The fold window is remembered by the host (the page cannot persist it:
			// the GUI's port changes between restarts, so storage is per run).
			useEffect(() => {
				api("/prefs").then((body) => {
					if (Number.isFinite(body?.merge)) setCallMergeChoice(body.merge);
				}).catch(() => {});
			}, []);

			// Deep link: `?space=skill&tab=calls` should land here. Read once at
			// mount; a shell that gives this panel no query string simply has
			// nothing to parse.
			useEffect(() => {
				let search = "";
				try {
					search = window.location?.search ?? "";
				} catch {
					search = "";
				}
				if (!search) return;
				const params = new URLSearchParams(search);
				const askedSpace = params.get("space");
				const askedTab = params.get("tab");
				if (askedSpace === "mcp" || askedSpace === "skill") setSpace(askedSpace);
				if (askedTab === "calls" || askedTab === "market" || askedTab === "registry" || askedTab === "skillmarket") setTab(askedTab);
			}, []);

			function syncMarketEpoch(epoch) {
                if (epoch != null && sessionEpoch.current != null && sessionEpoch.current !== epoch) {
                    resetMarketViews();
                    marketRequest.current.filters = { query: "", source: "" };
                    skillMarketRequest.current.filters = { query: "", source: "all", category: "all", sort: "default", limit: 20, offset: 0 };
                    setMarketQuery("");
                    setMarketAppliedQuery("");
                    setMarketSource("");
                    setMarketPage(0);
                    setMarketAt("");
                    setSkillMarketQuery("");
                    setSkillMarketAppliedQuery("");
                    setSkillMarketSource("all");
                    setSkillMarketCategory("all");
                    setSkillMarketSort("default");
                    setSkillMarketPage(0);
                    setSkillMarketPageSize(20);
                    mcpControls.change({ history: [] });
                    skillControls.change({ history: [] });
                    setRepoStats({});
                    setRepoMedia({});
                    setMediaFailures([]);
                    setUpdateChecks(previous => ({ ...previous, skill: null }));
                    setStatsBusy(false);
                    setStarNote("");
                    statsBatch.current++;
                    statsRequests.current.clear();
                    mediaRequests.current.clear();
                    metricRefreshStamp.current.clear();
                }
                verifiedEpoch.current = epoch;
                sessionEpoch.current = epoch;
            }

            function acceptListing(body) {
                if (body.marketEpoch == null) return true;
                const changed = sessionEpoch.current != null && sessionEpoch.current !== body.marketEpoch;
                syncMarketEpoch(body.marketEpoch);
                if (changed) {
                    setHostStatus(prev => ({ ...prev, marketEpoch: body.marketEpoch }));
                    void loadStatus();
                }
                return !changed;
            }

            useEffect(() => {
                if (tab !== "market" && tab !== "skillmarket") {
                    setVerifiedTab(null);
                    return;
                }
                let closed = false;
                let latest = 0;
                const verifySession = async () => {
                    const request = ++latest;
                    const epoch = sessionEpoch.current;
                    if (epoch == null) return;
                    setVerifiedTab(null);
                    try {
                        const state = await api("/status?view=market");
                        if (closed || latest !== request) return;
                        if (epoch !== sessionEpoch.current) { setVerifiedTab(tab); return; }
                        if (!state.marketEpoch) throw new Error("宿主未返回市场会话标识");
                        if (acceptListing(state)) {
                            const catalog = session.current?.market;
                            const skills = session.current?.skillMarket;
                            if (catalog && catalog.cacheRevision !== state.catalogRevision) resetCatalogView();
                            if (skills && (skills.cacheRevision !== state.skillRevision || skills.skillStamp !== state.skillStamp)) {
                                resetSkillMarketView();
                            }
                        }
                        setVerifiedTab(tab);
                    } catch (error) {
                        if (closed || latest !== request) return;
                        setVerifiedTab(tab);
                        if (epoch !== sessionEpoch.current) return;
                        resetMarketViews();
                        console.error("[overall-mcp] 市场会话检查失败",error);
                        const report = tab === "market" ? setMarketError : setSkillMarketError;
                        report("市场会话检查失败：" + error.message);
                    }
                };
                const held = tab === "market" ? marketData : skillMarketData;
                if (held?.marketEpoch != null) void verifySession();
                else setVerifiedTab(tab);
                if (typeof window === "undefined" || !window.addEventListener) return () => { closed = true; };
                window.addEventListener("focus", verifySession);
                return () => {
                    closed = true;
                    window.removeEventListener("focus", verifySession);
                };
            }, [tab, space]);

            function resetMarketViews() {
                marketSession = {};
                session.current = null;
                resetCatalogView();
                resetSkillMarketView();
                scrollPositions.current.clear();
            }

            function resetCatalogView() {
                marketRequest.current.id++;
                setMarketBusy(false);
                setMarketError("");
                setMarket(null);
                setDetail(null);
            }

            function resetSkillMarketView() {
                skillMarketRequest.current.id++;
                setSkillMarketBusy(false);
                setSkillMarketError("");
                setSkillMarket(null);
                setSkillMetricNote(null);
                setSkillBatch(null);
            }

            const censusStamp = hostStatus?.census?.stamp;
            const directoryChanged = Boolean(market && market.githubStamp && censusStamp && market.githubStamp !== censusStamp &&
                ["", "github-mcp", "census"].includes(marketSource));
            useEffect(() => {
                marketRequest.current.censusStamp = censusStamp;
                if (verifiedTab !== tab) return;
                if (tab === "market" && !marketBusy && (!market || directoryChanged || market.firstScreen || market.revalidate || market.expiresAt <= Date.now())) {
                    void loadMarket({ keepPage: true, background: Boolean(market) });
                }
                if (tab === "skillmarket" && space === "skill" && !skillMarketBusy && (!skillMarket || skillMarket.revalidate || skillMarket.expiresAt <= Date.now())) {
                    void loadSkillMarket({ background: Boolean(skillMarket) });
                }
            }, [tab, space, hostStatus?.marketEpoch, censusStamp, verifiedTab]);

            async function run(fn, okMessage) {
				if (actionRef.current) return;
				actionRef.current = true;
				setBusy(true); setError(""); setMessage("");
				try {
					const value = await fn();
					await refresh();
					if (okMessage) setMessage(okMessage(value));
				} catch (err) {
					setError(String(err.message || err));
				} finally {
					actionRef.current = false;
					setBusy(false);
				}
			}

			const doScan = () => run(
				() => api("/scan", { method: "POST", timeoutMs: 120000 }),
				(r) => `扫描完成：新增 ${r.added.length} 台，跳过 ${r.skipped.length} 台（${r.scannedFiles} 个配置文件）`,
			);
			// `note` wins when the host has one: it is the honest wording for an
			// entry another mcp-client mount provides, where「已停用」/「已移除」
			// would claim an effect this plugin cannot have.
			const doToggle = (server, enabled) => run(
				() => api("/set-enabled", { method: "POST", body: JSON.stringify({ ...rowRef(server), enabled }) }),
				(r) => r.note ?? `${r.name} ${r.enabled ? "已启用并连接" : "已停用"}`,
			);
			const doToggleSource = (source, enabled) => run(
				() => api("/set-source-enabled", { method: "POST", body: JSON.stringify({ source, enabled }) }),
				(r) => r.note ?? `${sourceLabel(r.source)}：${r.changed} 台已${r.enabled ? "启用" : "停用"}`,
			);
			const doRemove = (server) => run(
				() => api("/remove", { method: "POST", body: JSON.stringify(rowRef(server)) }),
				(r) => r.note ?? `${r.removed} 已移除`,
			);
			// 「测一下这台服务器能不能用」. `retry: true` lets the host attempt one
			// mount when the row is enabled but nothing is mounted — that turns a
			// dead row into either a working one or a real error text, which is
			// more useful than reporting「未挂载」back at the user who clicked 检查.
			//
			// Two things this click owns beyond the request:
			//   - the row says 检查中… for the whole window (a first-run mount can
			//     spend tens of seconds in `npx` before its handshake), and
			//   - a handshake that is *still* starting is not a verdict about the
			//     row: the check follows the same mount up to HEALTH_ATTEMPTS
			//     times instead of calling a download a failure.
			const doHealth = async (server) => {
				const key = rowKey(server);
				// Two guards: the list says which rows are being checked (and keeps
				// saying it across renders), the ref closes the frame between a
				// double click and the paint that would have disabled the button.
				if (checkingKeys.includes(key) || checkRef.current) return;
				checkRef.current = true;
				setCheckingKeys((prev) => [...prev, key]);
				setError(""); setMessage("");
				try {
					let reply = null;
					for (let attempt = 1; attempt <= HEALTH_ATTEMPTS; attempt += 1) {
						reply = await api("/health", {
							method: "POST",
							body: JSON.stringify({ ...rowRef(server), retry: true }),
							timeoutMs: API_TIMEOUT_MS,
						});
						const handshake = (reply?.health?.checks ?? []).find((check) => check?.id === "handshake");
						if (handshake?.ok !== false || attempt === HEALTH_ATTEMPTS) break;
						setMessage(`${reply?.server?.name ?? server.name} 还在握手（首次运行要先下载 CLI），${HEALTH_RETRY_GAP_MS / 1000}s 后再看一次…`);
						await new Promise((resolve) => setTimeout(resolve, HEALTH_RETRY_GAP_MS));
					}
					// 只有本次亲手问出来的结论才允许显示（refresh() 会按这个集合过滤）。
					checkedThisSession.add(reply?.server?.name ?? server.name);
					await refresh();
					const bad = (reply?.health?.checks ?? []).find((check) => check?.ok === false);
					setMessage(`${reply?.server?.name ?? server.name}：${reply?.ok ? "健康" : "不健康"}${bad?.detail ? `（${bad.detail}）` : ""}`);
				} catch (err) {
					setError(String(err.message || err));
				} finally {
					checkRef.current = false;
					setCheckingKeys((prev) => prev.filter((k) => k !== key));
				}
			};
			// Opening the sheet is the whole click; the save is the sheet's own
			// POST, because only it holds the values (and only it knows which of
			// them was actually touched).
			//
			// One detour first: a row knows it takes configuration without knowing
			// what it takes (a Smithery entry installed before its schema was
			// fetched). Opening an empty form there is the 「装了却没有配置界面」
			// complaint — the server does declare a key, nobody asked. So ask, once,
			// on the click, and open whatever the row says afterwards.
			const doConfigure = async (server) => {
				const key = rowKey(server);
				if (!server.config && server.channel === "cli-json") {
					// Asking the source takes up to 8 s on a slow one. The row says
					// so while it waits (「确认中…」), and a second click is a second
					// request nobody wanted.
					if (configHintKey === key) return;
					setConfigHintKey(key);
					try {
						const reply = await api("/config-hints", {
							method: "POST",
							body: JSON.stringify(rowRef(server)),
							timeoutMs: 8000,
						});
						if (reply?.server) {
							setConfigTarget(reply.server);
							return;
						}
						// The source had nothing to declare: that is an answer, say it
						// rather than letting the sheet appear to have ignored the ask.
						setMessage(`${server.name} 的来源没有声明配置项；下面的表单可以直接手填。`);
					} catch (err) {
						// Ask-a-source is best-effort: an unreachable registry must not
						// stop the sheet from opening, it only means it has nothing to
						// declare yet.
						setMessage(`${server.name} 的来源这次没有回应（${String(err?.message ?? err)}）；表单仍可手填。`);
					} finally {
						setConfigHintKey(null);
					}
				}
				setConfigTarget(server);
			};
			const afterConfigure = async () => {
				// The reply already carries the fresh row list; refetch anyway so
				// badges and counts on the page agree with the registry file.
				const freshServers = await refresh();
				if (configTarget) {
					const all = Array.isArray(freshServers) ? freshServers : [];
					const fresh = (Number.isInteger(configTarget.slot) ? all.find((s) => s.slot === configTarget.slot) : null)
						?? all.find((s) => s.name === configTarget.name);
					if (fresh) {
						setConfigTarget(fresh);
					}
				}
			};
			// One action for the whole set of rows the last scan proved are gone:
			// they are all the same kind of leftover, and removing them one by one
			// is exactly what a name-keyed 移除 got wrong.
			const doCleanOrphans = () => run(
				() => api("/forget-orphans", { method: "POST" }),
				(r) => (r.count
					? `已清理 ${r.count} 条来源已删除的记录（${[...new Set(r.removed.map((x) => x.name))].join("、")}）`
					: "没有需要清理的记录"),
			);
            async function checkUpdateScope(scope) {
                if (checkingUpdates.current.has(scope)
                    || (scope === "mcp" && (actionRef.current || updateRunRef.current))
                    || (scope === "plugin" && updateChecks.plugin?.restartRequired)) return;
                if (scope === "plugin") { ++pollRevision.current; setReminder(null); }
                checkingUpdates.current.add(scope);
                if (scope === "skill") setSkillNote("");
                if (scope === "mcp") { actionRef.current = true; setBusy(true); }
                const settle = state => setUpdateChecks(previous => ({ ...previous, [scope]: state }));
                settle({ pending: true, ...(scope === "plugin" ? {result:pluginState?.result} : {}) });
                try {
                    const endpoint = { mcp: "/mcp/updates", skill: "/skills/updates", plugin: "/self?refresh=1" }[scope];
                    const result = await api(endpoint, { method: scope === "plugin" ? "GET" : "POST", timeoutMs: scope === "mcp" ? 300000 : scope === "plugin" ? 60000 : 45000 });
                    if (scope === "plugin") {
                        if (typeof result?.reason !== "string") throw new Error("插件更新响应格式无效");
                    } else {
                        if (!Array.isArray(result?.entries) || !["checked", "failed", "updatable"].every(key => Number.isInteger(result[key]))
                            || (scope === "skill" && (!result.skipped || !Array.isArray(result.rootErrors)))) throw new Error("更新检查响应格式无效");
                        if (scope === "mcp") await refresh();
                    }
                    settle({ result, restartRequired:scope === "plugin" && result.restartRequired === true });
                } catch (err) {
                    settle({ error:String(err.message || err), ...(scope === "plugin" ? {result:pluginState?.result} : {}) });
                } finally {
                    if (scope === "plugin") ++pollRevision.current;
                    checkingUpdates.current.delete(scope);
                    if (scope === "mcp") { actionRef.current = false; setBusy(false); }
                }
            }

            async function doSelfUpdate() {
                if (actionRef.current || updateRunRef.current || checkingUpdates.current.has("plugin") || updateChecks.plugin?.restartRequired) return;
                actionRef.current = true;
                setBusy(true); setError(""); setMessage("");
                ++pollRevision.current;
                checkingUpdates.current.add("plugin");
                setUpdateChecks(previous => ({ ...previous, plugin: { ...previous.plugin, installing: true } }));
                try {
                    const body = await api("/self-update", { method: "POST", timeoutMs: 600000,
                        body: JSON.stringify({ version: selfUpdate?.latest }) });
                    if (body.ok) {
                        setUpdateChecks(previous => ({ ...previous, plugin: body.restartRequired === true
                            ? { restartRequired: true, result: { hint: `已将 dsh-overall-mcp 更新到 v${body.to}（重启 DSH 后生效）` } } : null }));
                        if (!body.restartRequired) setMessage(`已将 dsh-overall-mcp 更新到 v${body.to}`);
                    } else {
                        setError([body.hint, body.command].filter(Boolean).join("：") || "插件更新失败");
                    }
                } catch (err) {
                    setError(String(err.message || err));
                } finally {
                    actionRef.current = false;
                    setBusy(false);
                    ++pollRevision.current;
                    checkingUpdates.current.delete("plugin");
                    setUpdateChecks(previous => previous.plugin?.installing
                        ? { ...previous, plugin: { ...previous.plugin, installing: false } } : previous);
                }
            }

			/**
			 * Write everything this page knows to a file the user owns.
			 *
			 * Built client-side from state the page already holds rather than
			 * from a new host route: the host's own logs are not this plugin's
			 * to export, and a bug report needs exactly this — which catalogs
			 * answered, with how many entries, and what the page did with them.
			 */
			async function doExportLog() {
				try {
					// The host's own account of this run, fetched now rather than
					// reused from the panel's state: the export has to be true at
					// the moment it is written, and 运行日志 may never have been
					// opened at all.
					const [status, events] = await Promise.all([
						api("/status").catch(() => null),
						api("/events").catch(() => null),
					]);
					const payload = {
						exportedAt: new Date().toISOString(),
						plugin: {
							id: "dsh-overall-mcp", version: CLIENT_VERSION,
							// What the process serving this page actually is. The
							// bundle's own constant cannot answer that question —
							// it is compiled into the page.
							host: status?.plugin ?? null,
						},
						host: status
							? {
								process: status.host ?? null, data: status.data ?? null,
								census: status.census ?? null, evidence: status.evidence ?? null,
								quota: status.quota ?? null,
							}
							: null,
						// The reasons that outlive the panel's own memory: why a
						// source was unavailable, when a census started, what an
						// install did.
						events: events
							? { total: events.total ?? 0, damaged: events.damaged ?? 0, lines: events.events ?? [] }
							: null,
						registry: {
							total: stats.total, enabled: stats.enabled, disabled: stats.disabled,
							connected: stats.connected, failed: stats.failed, servers,
						},
						market: market
							? {
								total: market.total, counts: market.counts ?? null,
								cached: market.cached === true, fetchedAt: market.fetchedAt ?? null,
								// Per-source facts: a missing count or a stale row is
								// otherwise invisible in a screenshot.
								sources: market.sources ?? null,
								notModified: market.notModified ?? 0,
								returned: marketItems?.length ?? 0,
							}
							: null,
						// The view's own state, because "it looked wrong" is
						// almost always a filter or a page nobody wrote down.
						view: {
							tab, marketQuery, marketSource, marketSort,
							marketGroup, pageSize, page: marketPage + 1,
						},
						errors: { registry: error || marketError || null, market: marketError || null },
					};
					const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
					const url = URL.createObjectURL(blob);
					const a = document.createElement("a");
					a.href = url;
					a.download = `overall-mcp-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.json`;
					document.body.appendChild(a);
					a.click();
					a.remove();
					setTimeout(() => URL.revokeObjectURL(url), 1000);
					setMessage(`已导出日志：${stats.total} 台服务器、${marketItems?.length ?? 0} 条市场条目${events?.events?.length ? `、${events.events.length} 条运行日志` : ""}`);
				} catch (err) {
					setError(`导出失败：${String(err.message || err)}`);
				}
			}

			// Return-to-top: this page is its own scroller (the centre column
			// does not scroll), so the listener goes on the tab's own scrolling
			// box — the registry tab body, or the market's card region.
			// Re-runs on a tab change AND when the content that creates the box
			// changes: the market's card region only exists once a listing has
			// arrived, so a `[tab]`-only effect latched onto the window on the
			// first open and then never re-bound to the box the user drags.
			useEffect(() => {
				if (typeof document === "undefined" || typeof getComputedStyle !== "function") return undefined;
				const node = pageRef.current;
				if (!node) return undefined;
				setShowTop(false);
				let target = typeof node.querySelector === "function"
					? node.querySelector('[data-omkt="scroller"]')
					: null;
				let el = node;
				while (!target && el && el !== document.body) {
					const overflowY = getComputedStyle(el).overflowY;
					if (overflowY === "auto" || overflowY === "scroll") { target = el; break; }
					el = el.parentElement;
				}
				scrollerRef.current = target;
				const read = () => (target ? target.scrollTop
					: (typeof window === "undefined" ? 0 : window.scrollY));
				const context = tab === "market"
                    ? [marketPage, marketAppliedQuery, marketSource, marketSort, marketGroup, favOnly, selectedPageSize, mcpControls.layout, mcpControls.status]
                    : tab === "skillmarket" ? [skillMarketPage, skillMarketAppliedQuery, skillMarketSource, skillMarketSort, skillMarketCategory,
                        skillMarketPageSize, skillControls.layout, skillControls.status] : [];
                const location = JSON.stringify([space, tab, ...context]);
                if (target && target.scrollHeight > target.clientHeight) target.scrollTop = scrollPositions.current.get(location) ?? 0;
                const onScroll = () => {
                    const y = read();
                    if (target && target.scrollHeight > target.clientHeight) {
                        const positions = scrollPositions.current;
                        positions.delete(location);
                        positions.set(location, y);
                        if (positions.size > 100) positions.delete(positions.keys().next().value);
                    }
                    setShowTop(y > 400);
                };
				const host = target ?? (typeof window === "undefined" ? null : window);
				if (!host) return undefined;
				host.addEventListener("scroll", onScroll, { passive: true });
				onScroll();
				return () => host.removeEventListener("scroll", onScroll);
				// `market` (the listing that creates the card region) and `servers`
				// (the rows that make the registry body tall) both arrive after the
				// first render, so they belong in the deps. Only state declared above
				// this effect may appear here — the memoized page slice is declared
				// further down and would be in its temporal dead zone.
			}, [space, tab, market, servers, skills, skillMarket, marketPage, skillMarketPage, marketAppliedQuery, marketSource,
                marketSort, marketGroup, favOnly, selectedPageSize, mcpControls.layout, mcpControls.status, skillMarketAppliedQuery,
                skillMarketSource, skillMarketSort, skillMarketCategory, skillMarketPageSize, skillControls.layout, skillControls.status]);

			function backToTop() {
				const target = scrollerRef.current;
				if (target && typeof target.scrollTo === "function") target.scrollTo({ top: 0, behavior: "smooth" });
				else if (typeof window !== "undefined" && typeof window.scrollTo === "function") {
					window.scrollTo({ top: 0, behavior: "smooth" });
				}
			}
			/**
			 * Put the progress panel away. This dismisses the *panel*, not the
			 * answers the run gave: those live in `updateAnswers`, so the entries
			 * a finished run settled do not come straight back as a batch to run
			 * again off a listing that has not caught up yet.
			 */
			function closeJobs() {
				setUpdateJobs(null);
				setJobsOpen(false);
			}
			/**
			 * Run one or more updates through one sequential queue.
			 *
			 * Sequential, not parallel: every update rewrites the registry file
			 * and re-mounts an mcp-client fiber, and N concurrent rewrites of one
			 * file is how a registry gets truncated. The queue is also the only
			 * reason this page can show progress at all — it knows how many items
			 * it handed over and how many answers came back.
			 *
			 * A failure does not stop the queue. Each item records its own
			 * outcome and the summary separates updated / already-current /
			 * failed, because those three ask for different reactions.
			 */
			const runUpdates = async (rows) => {
				// Rows arrive two ways: the batched `updatable` list, already
				// flattened, or straight from a row's 更新 button, which hands over
				// the server. Both carry a slot; the version a row was showing only
				// exists on the server, so read it from either place.
				const list = rows.map((row) => ({
					key: rowKey(row),
					name: row.name,
					slot: row.slot ?? null,
					from: row.from ?? row.update?.current ?? null,
				}));
				if (list.length === 0) return;
				if (updateRunRef.current || actionRef.current) return;
				updateRunRef.current = true;
                setUpdateChecks(previous => ({ ...previous, mcp: null }));
				const items = list.map((row) => ({ ...row, status: "pending", message: "" }));
				setBusy(true); setError(""); setMessage("");
				setUpdateJobs({
					total: list.length, done: 0, running: true,
					startedAt: Date.now(), current: list[0].name, items,
				});
				setJobsOpen(list.length > 1);
				let updated = 0; let skipped = 0; let failed = 0; let reconnectFailed = 0; let connecting = 0;
				for (let i = 0; i < list.length; i += 1) {
					const row = list[i];
					setUpdateJobs((prev) => (prev ? {
						...prev,
						current: row.name,
						items: prev.items.map((it, j) => (j === i ? { ...it, status: "running" } : it)),
					} : prev));
					let settled;
					try {
						// `slot` names the exact row, `from` the version it was
						// showing: the host needs one of them to act on the entry
						// that was clicked when two rows share a name.
						const result = await api("/update", {
							method: "POST",
							timeoutMs: 300000,
							body: JSON.stringify({ name: row.name, from: row.from, slot: row.slot }),
						});
						if (result.updated && result.connect?.ok === false) {
							reconnectFailed += 1;
							settled = { status: "failed", message: "版本已更新到 " + result.to + "，连接失败：" + result.connect.error };
						} else if (result.updated) {
							if (result.connect?.starting) connecting += 1;
							updated += 1;
							settled = {
								status: "updated",
								// The version this answer covers. A row hides its 更新
								// button only while the listing still offers exactly
								// that version, so a newer release supersedes the
								// answer instead of being hidden by it.
								answer: result.to,
								message: `${result.from} → ${result.to}${result.connect?.starting ? "（连接中）" : result.connect?.deferred ? "（暂未挂载）" : result.connect?.skipped ? "（由其他挂载提供）" : result.reconnected ? "（已重连）" : ""}`,
							};
						} else {
							skipped += 1;
							settled = { status: "skipped", answer: result.version, message: result.reason ?? "无需更新" };
						}
					} catch (err) {
						failed += 1;
						settled = { status: "failed", message: String(err?.message || err) };
					}
					const patch = settled;
					setUpdateJobs((prev) => (prev ? {
						...prev,
						done: i + 1,
						items: prev.items.map((it, j) => (j === i ? { ...it, ...patch } : it)),
					} : prev));
					// Record what the host said about this entry, separately from
					// the panel that shows it. A failure records nothing: that
					// entry is still outstanding, so it has to keep the badge and
					// the button that reach it again.
					setUpdateAnswers((prev) => {
						const next = { ...prev };
						if (patch.status === "failed") delete next[row.key];
						else next[row.key] = { status: patch.status, answer: patch.answer };
						return next;
					});
				}
				setUpdateJobs((prev) => (prev
					? { ...prev, running: false, current: null, finishedAt: Date.now() }
					: prev));
				try { await refresh(); } catch (err) { setError(String(err.message || err)); }
				const parts = [`${updated} 台已更新`];
				if (connecting) parts.push(connecting + " 台仍在连接");
				if (reconnectFailed) parts.push(reconnectFailed + " 台版本已更新但连接失败，请检查连接配置");
				if (skipped) parts.push(`${skipped} 台无需更新`);
				if (failed) parts.push(`${failed} 台失败`);
				const who = list.length === 1 ? list[0].name : `${list.length} 台服务器`;
				const summary = `${who}：${parts.join("，")}`;
				// One failure in a batch is still an error even when the rest
				// worked: the reader has to act on that one, and a success toast
				// would bury it.
				if (failed || reconnectFailed) setError(summary); else setMessage(summary);
				updateRunRef.current = false;
				setBusy(false);
			};
			/** A row's own 「更新」 — the same queue with one item in it, so a
			 * single update reports through the same bar a batch does. */
			const doUpdate = (row) => runUpdates([row]);
			/** 「全部更新」 — whatever is still outstanding: the rows the host last marked
			 * updatable, minus the entries this queue has already settled. */
			const doUpdateAll = () => runUpdates(pending);
			/**
			 * Toggle a market entry's bookmark.
			 *
			 * The host is the source of truth (it persists with the registry),
			 * but the page patches its own copy of the listing too: re-fetching
			 * the whole catalogue to move one star would push ~2 MB through the
			 * connection carrier for a decoration. The next browse, install or
			 * page open reconciles the two.
			 */
			const doToggleFavorite = async (item) => {
				const key = itemKeyOf(item);
				const next = !item.favorite;
				// Matched by key, never by object identity. The optimistic flip
				// below replaces the item with a copy, so the object in this
				// handler is no longer the one in the list — a rollback that
				// compared identities rolled nothing back and left the star
				// lying about a save that had failed.
				const setFavorite = (favorite) => {
					setMarket((prev) => (prev?.items
						? { ...prev, items: prev.items.map((i) => (itemKeyOf(i) === key ? { ...i, favorite } : i)) }
						: prev));
					setDetail((prev) => (prev && itemKeyOf(prev) === key ? { ...prev, favorite } : prev));
				};
				setFavorite(next);
				try {
					// `on` states the wanted end state instead of asking the host to
					// flip whatever it has: the star is already flipped here, and the
					// two would drift apart if the host's copy had moved on.
					await api("/favorite", { method: "POST", body: JSON.stringify({ key, on: next }) });
					setFavTotal((prev) => (prev === null ? prev : Math.max(0, prev + (next ? 1 : -1))));
				} catch (err) {
					// Roll the optimistic flip back — a bookmark that lies about
					// being saved is worse than one that never moved.
					setFavorite(!next);
					setError(String(err.message || err));
				}
			};

			const doInstall = async (item) => {
				// One install at a time from this panel. The host serialises the work
				// anyway; a second click while the first was in flight only landed a
				// second POST whose spinner overwrote the first one's.
				if (installingRef.current) return;
				installingRef.current = itemKeyOf(item);
				setError(""); setMessage(""); setInstallFailure("");
				setInstallingKey(itemKeyOf(item));
				try {
					const result = await api("/install", { method: "POST", timeoutMs: 300000, body: JSON.stringify({ item }) });
					await refresh();
					setMarket(previous => previous && ({ ...previous, items: previous.items.map(row =>
                        itemKeyOf(row) === itemKeyOf(item) ? { ...row, localInstalls: (row.localInstalls ?? 0) + 1 } : row) }));
                    // A 200 with `connect.ok === false` means the row was written and
					// nothing mounted. Reporting 「已安装并连接」 for it was the one
					// lie this panel told about its own work.
					// A row that installed but declared a required setting opens its
					// config sheet straight away: it mounted nothing usable, and the
					// next thing the user needs is the form, not a toast.
					if (result?.needConfig === true || result?.channel === "cli-json") {
						// Prefer the row that is itself pending: two rows can share a
						// name (a client config plus a registry entry), and opening the
						// form on the one that does not need it would show no fields.
						const same = (result.servers ?? []).filter((s) => s.name === result.server);
						const row = same.find((s) => s.needConfig === true) ?? same.find((s) => s.channel === "cli-json") ?? same[0];
						if (row) setConfigTarget(row);
						setMessage(result?.needConfig === true
							? `${result.server ?? "这个条目"} 已安装，还需要填写配置才能使用。`
							: `${result.server ?? "这个条目"} 已安装；这类服务器通常要填一个密钥才能用，配置在这里填写。`);
					} else if (result?.connect?.ok === false) setInstallFailure(installFailureText(result, item));
					else setMessage(`${result.server ?? "这个条目"} 已安装并连接`);
				} catch (err) {
					setError(String(err.message || err));
				} finally {
					installingRef.current = null;
					setInstallingKey(null);
				}
			};

			const all = servers || [];
			// 每行那句「这台服务器是干什么的」是服务器自己写的一句话（见
			// lib/about.js），语言由它的作者决定。这里是它被换成本页语言的地方：
			// 译文按「语言 + 原句」缓存，原文留在 about.original 里当 tooltip，
			// 所以翻译只是把同一句话换成读者看得懂的说法，不是改写事实。
			const localized = localizeRows(all, aboutI18n, pageLanguage()).map(row=>({...row, recent:mcpUsage.usage?.get(row.serverName || row.name), usageReady:Boolean(mcpUsage.usage)}));
            const isConnected = row => connectionState(row) === "on";
            const hasFailure = row => ["error","unhealthy"].includes(connectionState(row));
            const pendingCounts = pendingStates.map(([id,label]) => [id,label,all.filter(row=>connectionState(row)===id).length]);
            const needsConfig = s => s.needConfig === true && s.enabled !== false;
			const stats = {
				total: all.length,
				enabled: all.filter((s) => s.enabled !== false).length,
				disabled: all.filter((s) => s.enabled === false).length,
				connected: all.filter(isConnected).length,
				failed: all.filter(hasFailure).length,
			};
			// Mounted and enabled, but a required setting is empty — the rows whose
			// tool calls will fail. A stopped row is not 「还差配置」, it is stopped.
			const needConfigCount = all.filter(needsConfig).length;
            const firstFailedServer = all.find(hasFailure);

			// ---- the update queue, derived for render ----
			// The bar reports two facts and no more: how many items the host has
			// already answered for, and how long the queue has been going. A
			// "download percentage" would be a number nobody measured — /update
			// answers once, when the whole rewrite-and-reconnect is done.
			const updateRunning = updateJobs?.running === true;
			const updateProgress = updateJobs ? Math.round((updateJobs.done / updateJobs.total) * 100) : 0;
			const updateElapsed = updateJobs
				? Math.max(0, Math.round((((updateRunning && clockMs) || updateJobs.finishedAt || Date.now()) - updateJobs.startedAt) / 1000))
				: 0;
			// ---- what 「全部更新」 may still act on ----
			// The listing is not the last word. An entry this queue already
			// answered must not be re-advertised off a listing that still carries
			// the badge it was clicked from — that is the page arguing with its own
			// result, and it is why a dismissed bar used to come straight back as
			// 「全部更新（1）」. The answer is matched against the version that same
			// row offers now, so a NEWER release no longer matches and is offered
			// again. A failure answers nothing, because retrying it is the next
			// thing a reader wants. (The host rewrites the entry's check too; this
			// keeps the count honest until that refresh lands — and keeps it honest
			// for good when the host has not been restarted into the new code yet.)
			const answered = (row) => {
				const info = updateAnswers[row.key];
				if (!info || info.answer == null) return false;
				const latest = (servers ?? []).find((s) => rowKey(s) === row.key)?.update?.latest;
				return latest != null && String(latest) === String(info.answer);
			};
			const pending = updatable.filter((row) => !answered(row));
			// Rows the last scan proved their own source no longer defines. They
			// are one kind of leftover, so they get one action rather than a
			// per-row 移除 that a name-keyed host call used to aim at the wrong row.
			const orphans = (servers ?? []).filter((s) => s.orphan === true);
			const jobsFinished = updateJobs !== null && !updateRunning;
			const jobsFailed = (updateJobs?.items ?? []).filter((it) => it.status === "failed").length;
			const jobsUpdated = (updateJobs?.items ?? []).filter((it) => it.status === "updated").length;
			// Finished, nothing failed, and nothing left outstanding: the bar stops
			// asking a question. `pending.length` matters — a row's own 更新 settles
			// that row while other updatable servers are still waiting, and hiding
			// the batch button then would take away the only control that reaches
			// them.
			const queueSettled = jobsFinished && jobsFailed === 0 && pending.length === 0;
			// A row's own slice of the queue: is it in this run, is it the one
			// being rewritten right now, and has the run already answered it. The
			// answer travels with the item so the row can stop offering work that
			// is done without waiting for the listing to catch up.
			const jobOf = (server) => {
				const key = rowKey(server);
				const item = (updateJobs?.items ?? []).find((it) => it.key === key);
				if (!item) return null;
				return { ...item, answered: answered({ key, name: server.name }), outcome: updateAnswers[key]?.answer };
			};
			const JOB_ICON = { pending: "○", running: "◌", updated: "✓", skipped: "·", failed: "✗" };
			const JOB_TEXT = { pending: "等待中", running: "更新中…" };
			// One status colour per outcome; the icon is where a reader looks
			// first in a list of ten, so the colour has to agree with it.
			const jobIconStyle = (status) => (
				status === "failed" ? { ...styles.jobIcon, ...styles.jobFailed }
					: status === "updated" ? { ...styles.jobIcon, ...styles.jobUpdated }
						: styles.jobIcon
			);

			const sourceOptions = useMemo(() => {
				const set = new Set(all.map((s) => s.source || "manual"));
				return [...set].sort();
			}, [servers]);

            const canUpgrade = row => row?.update?.updateAvailable && !answered({key:rowKey(row), name:row.name});
			const groups = useMemo(() => {
				const needle = nameFilter.trim().toLowerCase();
				// The field advertises 「名称、来源或命令」, so all three (plus the URL
				// a streamable-http entry has instead of a command) are searched —
				// otherwise the box silently refuses to find what its own title
				// says it can.
				const matches = (server) => {
					if (!needle) return true;
					const hay = [server.name, server.source, server.command, server.url, server.about?.text]
						.filter((v) => typeof v === "string" && v)
						.join(" ")
						.toLowerCase();
					return hay.includes(needle);
				};
				const bySource = new Map();
				// `localized`, not `all`: the rows the user reads carry the sentence
				// in their own language, and everything downstream (grouping, the
				// counts per group) is about those same rows.
				for (const server of localized) {
					const source = server.source || "manual";
					if (sourceFilter && source !== sourceFilter) continue;
					if (stateFilter === "enabled" && server.enabled === false) continue;
					if (stateFilter === "disabled" && server.enabled !== false) continue;
                    if (stateFilter === "connected" && !isConnected(server)) continue;
					if (pendingStates.some(([id])=>id===stateFilter) && connectionState(server)!==stateFilter) continue;
                if (stateFilter === "failed" && !hasFailure(server)) continue;
                    if (stateFilter === "config" && !needsConfig(server)) continue;
                    if (stateFilter === "update" && (server.orphan || !canUpgrade(server))) continue;
					if (!matches(server)) continue;
					if (!bySource.has(source)) bySource.set(source, []);
					bySource.get(source).push(server);
				}
				return [...bySource.entries()]
					.map(([source, list]) => [source, list.sort((a, b) => a.name.localeCompare(b.name))])
					.sort((a, b) => a[0].localeCompare(b[0]));
			}, [servers, mcpUsage.usage, aboutI18n, sourceFilter, stateFilter, nameFilter, updateAnswers]);
            // Filter the complete registry first, then page the exact row
            // objects so row slots and source-wide operations keep their identity.
            const registryRows = groups.flatMap(([, rows]) => rows);
            const registryPageCount = Math.max(1, Math.ceil(registryRows.length / registryView.pageSize));
            const registryPage = Math.min(registryView.page, registryPageCount - 1);
            const registryStart = registryPage * registryView.pageSize;
            const registryPageRows = registryRows.slice(registryStart, registryStart + registryView.pageSize);
            const registryPageRowsSet = new Set(registryPageRows);
            const registryPageGroups = groups.map(([source, rows]) => [source, rows.filter(row => registryPageRowsSet.has(row))])
                .filter(([, rows]) => rows.length);
            const changeRegistryView = update => {
                setRegistryView(previous => ({ ...previous, ...update }));
                registryScroll.current?.scrollTo({ top: 0 });
            };


			const toggleCollapsed = (source) => setCollapsed((prev) => {
				const next = new Set(prev);
				if (next.has(source)) next.delete(source); else next.add(source);
				return next;
			});

			const marketItems = market?.items ?? null;
			const installedCount = marketItems ? marketItems.filter((i) => i.installed).length : 0;
			// The user's own sources, as rows the page can filter and label by.
			// Their ids come from the host, so a listing filtered by one of them
			// is the same request the built-in five use.
			const customSourceRows = catalogSources?.sources ?? [];
			const marketSourceOptions = [
				// The census view sits next to the source it reads, so the two read as
				// one choice with two scopes rather than as two catalogues that happen
				// to hold the same repositories.
				...MARKET_SOURCES.flatMap((row) => (row[0] === "github-mcp" ? [row, CENSUS_OPTION] : [row])),
				...customSourceRows.map((s) => [s.id, s.label]),
			];
			// Custom ids are long and machine-made (`custom:raw-github…`); the
			// per-source counters line uses the label the user chose instead.
			const shortSourceName = (id) => SOURCE_SHORT[id]
				?? customSourceRows.find((s) => s.id === id)?.label
				?? (id.startsWith("custom:") ? id.slice(7, 21) : id);
			// Entries the listing marks as favourites (the host annotates every
			// item it returns). Only the loaded listing can be counted here; the
			// set's own size comes from `/favorites`.
			const favoriteCount = marketItems ? marketItems.filter((i) => i.favorite).length : 0;

			/**
			 * Read the favourite set itself, for its size.
			 *
			 * Failure is not an error state for the page: the filter still works
			 * off the listing's own marks, it just cannot say how many favourites
			 * the current view is hiding. So a failure leaves `favTotal` null and
			 * nothing is reported to the user.
			 */
			const loadFavorites = async () => {
				try {
					const body = await api("/favorites");
					setFavTotal(typeof body.count === "number" ? body.count : null);
				} catch {
					setFavTotal(null);
				}
			};

			// Functional groups present in the CURRENT listing, with counts,
			// sorted by size — the chip row offers exactly what the filter can
			// deliver. `group` is the host-side consolidation of the two community
			// lists' ~75 headings into 19 functional groups (Finance and Finance
			// & Fintech become 金融支付); the three registries publish no category,
			// so their entries sit under 未分类 rather than being hidden.
            const managementFor = useMemo(() => {
                const byName = new Map();
                for (const row of servers ?? []) {
                    if (row.orphan) continue;
                    const key = JSON.stringify([row.source,row.name]);
                    byName.set(key, byName.has(key) ? null : row);
                }
                return item => item.installed && item.proposedName
                    ? byName.get(JSON.stringify(["catalog:" + item.source,item.proposedName])) : null;
            }, [servers]);

            function managementOf(item) {
                const row = managementFor(item);
                if (!row) return null;
                const checking = checkingKeys.includes(rowKey(row));
                if (row.needConfig && (row.config || row.channel === "cli-json"))
                    return {label:"去配置",warning:true,busy:checking||configHintKey===rowKey(row),run:()=>doConfigure(row)};
                if (canUpgrade(row)) return { label:"更新",busy:checking,run:()=>doUpdate(row) };
                if (hasFailure(row)) return {label:"查看异常",warning:true,run:()=>{
                    setSourceFilter(row.source); setStateFilter("failed"); setNameFilter(row.name); changeRegistryView({page:0}); setTab("registry");
                }};
                return null;
            }
            const scopedItems = useMemo(() => marketItems?.filter(item =>
                (!favOnly || item.favorite) && includesState(mcpControls.status, item.installed, mcpControls.status==="update" && canUpgrade(managementFor(item)))),
                [marketItems, favOnly, mcpControls.status, managementFor, updateAnswers]);
			const groupOptions = useMemo(() => {
				if (!scopedItems) return [];
				const counts = new Map();
				let uncategorized = 0;
				for (const item of scopedItems) {
					if (!item.group) { uncategorized += 1; continue; }
					counts.set(item.group, (counts.get(item.group) ?? 0) + 1);
				}
				const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
				return uncategorized > 0 ? [...sorted, ["__none__", uncategorized]] : sorted;
			}, [scopedItems]);

			// The host sends the whole merged listing (~5.4k items — upstream cost
			// is identical for a capped slice); ordering and paging are a view
			// concern, so they are applied here and never re-fetched. Memoized:
			// sorting five thousand entries on every render (page flip, star
			// enrichment, busy toggles) is tens of milliseconds of jank for nothing.
            const recommend = marketSort==="default" && !marketAppliedQuery.trim() && !marketSource && !marketGroup && !favOnly && mcpControls.status==="all";
            const sortStats = marketSort === "default" ? null : repoStats;
            const sortedItems = useMemo(() => {
                if (!scopedItems) return null;
                const rows = scopedItems.filter(item => !marketGroup ||
                    (marketGroup === "__none__" ? !item.group : item.group === marketGroup));
                if (marketSort === "default" && marketAppliedQuery.trim()) return rows;
                if (marketSort === "default") return rankWithinSources(rows);
                return rows.sort((a,b) => compareMarket(a,b,marketSort,sortStats));
            }, [scopedItems,marketGroup,marketSort,marketAppliedQuery,sortStats]);
            const picks = useMemo(()=>recommend && marketItems
                ? rankRecommendations("mcp",marketItems,mcpPrefs.profile,servers ?? [],[],Date.now()) : [],
                [recommend,marketItems,mcpPrefs.profile,servers]);
            const pageSize = selectedPageSize ?? (recommend && mcpControls.layout==="grid" ? 6 : 20);
            const pageCount = sortedItems ? Math.max(1,Math.ceil(sortedItems.length/pageSize)) : 0;
			const safePage = Math.min(marketPage, pageCount - 1);
			const pageItems = sortedItems
                ? sortedItems.slice(safePage * pageSize, (safePage+1)*pageSize)
				: null;
            const visibleMetricsKey = (pageItems ?? []).map(repoKeyOf).filter(Boolean).join('|');
            useEffect(() => {
                if (space !== "mcp" || tab !== "market" || marketBusy || !market) return;
                const items = detail ? [...(pageItems ?? []), detail] : pageItems ?? [];
                void enrichStars(items, market.metricsRefresh === true);
                void enrichMedia(items, market.metricsRefresh === true);
            }, [space, tab, market?.listingRevision, marketBusy, visibleMetricsKey, safePage, pageSize, marketGroup, marketSort, favOnly, detail?.id]);


			// The sub-line answers "what am I looking at" — see subLineText.
			const running = subLineText(hostStatus);
			const staleSource = hostStatus?.plugin?.source?.stale === true;

			// The credential line for the GitHub box. `source` is the host's
			// answer to "where did this come from" — a token the panel stored, an
			// environment variable, a local gh login, or nothing at all.
			const auth = hostStatus?.auth ?? null;
			const authLine = !auth
				? "宿主插件还是旧版本，读不到凭据状态"
				: auth.source === "anonymous"
					? "匿名访问 · 60 次/小时"
					: [
						`已认证${auth.login ? `：${auth.login}` : ""}`,
						auth.masked,
						auth.rateLimit
							? `剩余 ${compactCount(auth.rateLimit.remaining)}/${compactCount(auth.rateLimit.limit)}`
							: null,
						auth.source === "env"
							? "来自环境变量"
							: auth.source === "gh"
								? auth.cached
									// The login was found and validated once; this
									// startup reads that answer instead of making
									// gh log in again. Saying so is the difference
									// between "remembered" and "re-checked".
									? "本机 gh（沿用上次检测）"
									: "来自本机 gh"
								: null,
					].filter(Boolean).join(" · ");
			// Two different ways of asking the same question — "who is calling
			// GitHub?" — and which one the box offers depends on whether the
			// local one can answer. `needsLogin` means a token was tried and
			// refused, which is the same dead end as finding nothing.
			const showWebLogin = webLogin || auth?.needsLogin === true;
			// The two background walks this plugin runs, described separately.
			// One builds the local GitHub census (search API, one request every
			// 6.5s, at most 48); the other turns census rows into rows that carry
			// a runnable command (raw.githubusercontent, one request every 150ms,
			// up to 25 minutes and 6000 requests). They share no budget and no
			// clock — calling both "普查" is how a reader came to press the wrong
			// button and then wonder why the other one kept going.
			const census = hostStatus?.census ?? null;
			const censusWalk = census?.progress ?? null;
            const position = census?.walking ? censusWalk?.retry ?? censusWalk?.next : census?.next;
            const positionText = position ? `查询 ${position.base + 1} · 窗口 ${position.window} · 第 ${position.page} 页` : null;
			const censusStatus = !census
				? "宿主插件还是旧版本，读不到普查状态"
				: census.walking
					? [
						`正在普查：已收 ${compactCount(censusWalk?.rows ?? census.rows ?? 0)} 行`,
						censusWalk?.requests ? `${censusWalk.requests} 次请求` : null,
						"每 6.5 秒一次请求，可以随时停止",
					].filter(Boolean).join(" · ")
					: [
						census.rows ? `普查索引 ${compactCount(census.rows)} 行` : "还没有普查索引",
						census.at ? `${census.complete ? "读完于" : "上次读到"} ${sourceClock(census.at)}` : null,
						census.paused || census.ended?.reason === "user" ? "上次是手动停止的" : null,
						typeof census.partial === "string" && census.partial ? `没读完：${clipReason(census.partial, 40)}` : null,
						census.damaged ? `文件损坏：${census.damaged}` : null,
					].filter(Boolean).join(" · ");
			const censusLine = [censusStatus, positionText && (census?.walking ? positionText : "下次继续 " + positionText),
                censusWalk?.retry && `第 ${censusWalk.retry.attempt} 次重试 · ${censusWalk.retry.error}`,
                census?.writeError].filter(Boolean).join(" · ");

			// The recovery walk, in the same shape: what is on disk, whether a
			// pass is running, how far through its own plan it is, and — the file
			// cannot say this — whether it was a reader or the host unload that
			// ended the last one.
			const evidence = hostStatus?.evidence ?? null;
			const evidenceWalk = evidence?.progress ?? null;
			const evidencePlan = evidence?.plan ?? null;
			const evidencePartial = typeof evidence?.partial === "string" ? evidence.partial : "";
			const evidenceLine = !evidence
				? "宿主插件还是旧版本，读不到恢复安装命令的状态"
				: evidence.walking
					? [
						`正在恢复安装命令：已试 ${compactCount(evidenceWalk?.attempted ?? evidencePlan?.attempted ?? 0)} / ${compactCount(evidenceWalk?.planned ?? evidencePlan?.planned ?? 0)} 个仓库`,
						evidenceWalk?.id ? `正在读 ${String(evidenceWalk.id).replace(/^github:/, "")}` : null,
						evidenceWalk?.requests ? `${compactCount(evidenceWalk.requests)} 次请求` : null,
						"可以随时停止",
					].filter(Boolean).join(" · ")
					: [
						evidence.rows ? `查过 ${compactCount(evidencePlan?.attempted ?? evidence.rows)} 个仓库` : "还没有查过仓库",
						evidence.withCommand ? `恢复出 ${compactCount(evidence.withCommand)} 条安装命令` : null,
						evidence.at ? `${evidence.complete ? "读完于" : "上次读到"} ${sourceClock(evidence.at)}` : null,
						evidence.ended?.reason === "user" ? "上次是手动停止的" : null,
						evidencePartial ? `没读完：${evidencePartial}` : null,
						evidence.damaged ? `文件损坏：${evidence.damaged}` : null,
					].filter(Boolean).join(" · ");
			// What the button says: the two other labels are the same verb
			// ("start") because the walk itself skips rows that already have
			// evidence — "接着恢复" is only honest when there is something left.
			const evidenceButton = evidence?.walking
				? "停止恢复"
				: (evidencePartial || (evidencePlan?.remaining ?? 0) > 0 ? "接着恢复" : "开始恢复");

			// The GitHub access box is folded by default: it is four rows of
			// settings above a list the reader came for. It opens on request, and
			// it stays open while a census or a recovery walk is running — a
			// collapsed box while work is in flight would hide the progress and
			// the stop button exactly when they matter.
			const ghAccessOpen = ghAccessPinned || Boolean(census?.walking || evidence?.walking);

			// The one outlined control that belongs beside the sub-line rather
			// than in the run of text buttons on the first row.
            const catalogIssues = (market?.errors?.length || 0) + Number(Boolean(starNote)) + mediaFailures.length;

            const marketCard = (item, i, featured = false, reason) => createElement(MarketCard, {
                key: `${item.source}:${item.id ?? item.title}`, item, stats: repoStats, busy,
                entry:editorialFor(item), query:marketAppliedQuery, management:managementOf(item), warm:i===1,
                installing: installingKey === itemKeyOf(item), featured, reason,
                rank: marketSort === "default" ? null : safePage * pageSize + i + 1,
                usageSort: marketSort === "installs", onInstall: doInstall, onOpen: row=>{setDetail(row); mcpPrefs.record("view",row);}, onToggleFavorite: doToggleFavorite,
            });
			const logButton = createElement("button", {
				key: "hd-log", type: "button", className: "omkt-btn omkt-btn-outline",
				style: styles.outlineBtn, onClick: doExportLog,
			}, "⤓ 导出日志");
			return createElement("div", { className: "omkt-page", style: styles.page, ref: pageRef }, [

                createElement("div", { key: "head", className: "omkt-header", style: styles.headWrap }, [
                    createElement("div", { key: "hd-panel", className: spaceClasses("omkt-pagehead", space), style: styles.pageHead }, [
                        createElement("div", { key: "title", style: styles.titleRow }, [
                            createElement("svg",{key:"mark",width:35,height:35,viewBox:"0 0 36 36",fill:"none",role:"img","aria-label":"Overall MCP"},
                                createElement("rect",{width:36,height:36,rx:10,fill:"#4665f6"}),
                                createElement("path",{stroke:"white",strokeWidth:1.8,d:"m9 9 9 9 9-9m-19 14 10-5 10 5M18 18v10"}),
                                ...[[9,9],[27,9],[8,23],[28,23],[18,28],[18,18]].map(([cx,cy])=>createElement("circle",{key:cx+"-"+cy,cx,cy,r:cy===18?3.7:2.2,fill:"#fff"}))),
                            createElement("strong", { key: "name", style: styles.pageTitle }, "全局 MCP & Skill"),
                            createElement("span", { key: "version", style: styles.versionChip, title: "插件版本" }, `v${CLIENT_VERSION}`),
                            selfUpdate?.updateAvailable && !selfUpdate.blocked
                                ? selfUpdate.manual
                                    ? (releasePage ? createElement("a", { key: "hd-self-manual", href: releasePage, target: "_blank",
                                        rel: "noopener noreferrer", style: { ...styles.button, ...styles.primary, textDecoration: "none" },
                                        onClick: event => openExternal(event, releasePage) }, `获取 v${selfUpdate.latest}`) : null)
                                    : createElement("button", {
                                        key: "hd-self", type: "button", style: { ...styles.button, ...styles.primary }, title: `更新到 v${selfUpdate.latest}`, disabled: busy || pluginState?.pending || pluginState?.installing, onClick: doSelfUpdate,
                                    }, `更新到 v${selfUpdate.latest}`)
                                : null,
                        ]),
                        createElement("div", { key: "actions", style: styles.headCol }, [
                            createElement("span", { key: "status", style: { ...styles.hint, display: "inline-flex", gap: 9, alignItems: "center", fontSize: 14, color: T.text } }, [
                                createElement("span", { key: "dot", style: { width: 7, height: 7, borderRadius: "50%", background: statusError ? T.red : hostStatus ? T.green : T.text4 } }),
                                statusError ? "连接异常" : hostStatus ? "宿主已连接" : "连接中…",
                            ]),
                            updateJobs && (updateRunning || jobsFailed > 0) && tab !== "registry" &&
                                createElement("button", {key:"queue",type:"button",style:styles.textBtn,onClick:()=>{
                                    switchSpace("mcp");
                                    setTab("registry");
                                    setJobsOpen(true);
                                }}, updateRunning ? `MCP 更新 ${updateJobs.done}/${updateJobs.total}` : `MCP 更新失败 ${jobsFailed} 项`),
                            createElement("button", { key: "hd-events", type: "button", className: "omkt-btn", style: { ...styles.outlineBtn, fontSize: 14, display: "inline-flex", gap: 8, alignItems: "center" }, title: running, onClick: toggleLog, "aria-expanded": logOpen }, [createElement(UiIcon, { key: "icon", name: "diagnostics", size: 17 }), logOpen ? "收起诊断" : "运行诊断"]),
                            createElement(ActionMenu, { key: "more", label: "插件操作" }, [
                                createElement("button", { key: "scan", type: "button", style: styles.textBtn, disabled: busy, onClick: doScan }, "重新扫描宿主机"),
                                createElement("button", { key: "github", type: "button", style: styles.textBtn, onClick: () => { switchSpace("mcp"); setTab("registry"); setGhAccessPinned(value => !value); } }, "GitHub 访问设置"),
                                createElement("button", { key: "storage", type: "button", style: styles.textBtn, onClick: () => setStorageOpen(true) }, "存储与缓存"),
                                createElement("button", { key: "hd-updates", type: "button", style: styles.textBtn,
                                    disabled: Boolean(updateChecks.plugin?.pending || updateChecks.plugin?.installing || updateChecks.plugin?.restartRequired || selfUpdate?.restartRequired),
                                    title: updateChecks.plugin?.restartRequired || selfUpdate?.restartRequired ? "重启 DSH 后可再次检查插件更新" : undefined,
                                    onClick: () => checkUpdateScope("plugin") }, "检查插件更新"),
                                logButton,
                                starPill(),
                                close ? createElement("button", { key: "close", type: "button", style: styles.textBtn, onClick: close }, "关闭") : null,
                            ]),
                        ]),
                    ]),
                    staleSource ? createElement("div", { key: "stale", role: "status", style: styles.error }, "代码已更新，重启 DSH 后生效") : null,
                    statusError ? createElement("div", { key: "error", role: "alert", style: styles.error }, statusError) : null,
                    pluginPollError && createElement("div",{key:"poll-error",role:"status",className:"omkt-issues"},"读取插件更新状态失败 · "+pluginPollError),
                    createElement(UpdateCheckStatus, { key: "plugin-check", scope: "plugin", state: snoozed ? null : pluginState,
                        onRetry:()=>checkUpdateScope("plugin"),
                        onLater:()=>setReminder({version:selfUpdate.latest,until:Date.now()+3600000}),
                        onCancel:async()=>{try{await api("/self-update/cancel",{method:"POST",body:"{}"});}catch(error){setError(error.message);}} }),
                ]),
				// 运行日志 — the host's own account of what this plugin did, which
				// outlives the request that produced it and the process that knew
				// the reason. Folded away until asked for.
				logOpen
					? createElement("div", { key: "log", style: styles.logBox }, [
                        createElement("div", { key: "build", style: styles.identText, title: running }, subLineText(hostStatus)),
						createElement("div", { key: "log-hd", style: styles.logHead }, [
							createElement("span", { key: "log-t", style: styles.logTitle },
								eventLog === null
									? "运行日志"
									: `运行日志 · 显示 ${eventLog.events.length} 条`
										+ (eventLog.total > eventLog.events.length ? `（共 ${eventLog.total} 条）` : "")
										+ (eventLog.damaged ? ` · ${eventLog.damaged} 行损坏` : "")),
							createElement("button", {
								key: "log-r", type: "button", className: "omkt-btn omkt-btn-text",
									style: styles.textBtn, disabled: logBusy, onClick: async () => {
                                        if (eventLog?.persistence?.ok !== false) return loadEvents();
                                        setLogBusy(true);
                                        try { await api("/events/retry", { method: "POST" }); await loadEvents(); }
                                        catch (err) { setEventLog(previous => ({ ...previous, note: String(err.message || err) })); }
                                        finally { setLogBusy(false); }
                                    },
								}, logBusy ? "读取中…" : eventLog?.persistence?.ok === false ? "重试保存日志" : "刷新"),
						]),
                            eventLog && sourceHealth(eventLog.events),
                            eventLog?.note ? createElement("div", { key: "log-note", role: "alert", style: styles.error }, eventLog.note) : null,
						createElement("div", { key: "log-body", style: styles.logBody },
							eventLog === null
								? "读取中…"
								: eventLog.events.length === 0
										? eventLog.note ? "暂无可读取的日志，请查看上方错误。" : "这次运行还没有记录。"
										: eventLog.events.slice().reverse().map((event, index) => createElement("div", {
											key: `ev-${index}`,
										}, formatEvent(event)))),
					])
					: null,

				createElement("div", { key: "navigation", className: "omkt-navigation", style: { borderBottom: `1px solid ${T.line}`, marginBottom: 6 } }, [
					createElement("div", {
						key: "spaces", className: "omkt-spaceswitch", style: styles.spaceSwitch, role: "tablist", "aria-label": "资源",
						tabIndex: 0, onKeyDown: onSpacesKeyDown,
					}, [
						...[["mcp", "MCP"], ["skill", "Skill"]].map(([id, label]) => createElement("button", {
							key: id, type: "button", role: "tab", tabIndex: -1, className: "omkt-spacep",
							"aria-selected": space === id ? "true" : "false",
							style: { ...styles.spacePill, ...(space === id ? styles.spacePillOn : {}) },
							onClick: () => { if (space !== id) switchSpace(id); },
						}, createElement(UiIcon, { name: id === "mcp" ? "plug" : "layers", size: 16 }), label)),
						createElement("span", { key: "divider", "aria-hidden": true, style: { marginInlineStart: 2, width: 1, height: 17, background: T.line } }),
					]),
				createElement("div", { key: "tabs", className: spaceClasses("omkt-tabbar", space), role: "tablist", "aria-label": "页面", style: { ...styles.tabBar, gap: 12, marginBottom: 0 } },
					space === "mcp"
						? [
							createElement("button", {
								key: "registry", type: "button", className: "omkt-tab",
								role: "tab", "aria-selected": tab === "registry" ? "true" : "false",
								style: { ...styles.tab, ...(tab === "registry" ? styles.tabActive : {}) },
								onClick: () => setTab("registry"),
                            }, "已注册", servers ? createElement("small",null, createElement("span",{className:"omkt-visually-hidden"}," ("),stats.total,createElement("span",{className:"omkt-visually-hidden"},")")) : null),
							createElement("button", {
								key: "market", type: "button", className: "omkt-tab",
								role: "tab", "aria-selected": tab === "market" ? "true" : "false",
								style: { ...styles.tab, ...(tab === "market" ? styles.tabActive : {}) },
								onClick: () => setTab("market"),
							}, "市场"),
							createElement("button", {
								key: "calls", type: "button", className: "omkt-tab",
								role: "tab", "aria-selected": tab === "calls" ? "true" : "false",
								style: { ...styles.tab, ...(tab === "calls" ? styles.tabActive : {}) },
								onClick: () => setTab("calls"),
							}, "调用记录" + (callBadges.mcp ? " (" + callBadges.mcp + ")" : "")),
						]
						: [
							createElement("button", {
								key: "skills", type: "button", className: "omkt-tab",
								role: "tab",
								// Only 市场 and 调用 take the highlight away: everything else
								// in this space is the 已注册 list, so comparing against
								// "skillmarket" alone lit this tab up while 调用 was open.
								"aria-selected": tab === "skillmarket" || tab === "calls" ? "false" : "true",
								style: { ...styles.tab, ...(tab === "skillmarket" || tab === "calls" ? {} : styles.tabActive) },
								onClick: () => setTab("skillregistry"),
                            }, "已注册", skills ? createElement("small",null, createElement("span",{className:"omkt-visually-hidden"}," ("),skills.totals?.count ?? skills.skills?.length ?? 0,createElement("span",{className:"omkt-visually-hidden"},")")) : null),
							createElement("button", {
								key: "skillmarket", type: "button", className: "omkt-tab",
								role: "tab", "aria-selected": tab === "skillmarket" ? "true" : "false",
								style: { ...styles.tab, ...(tab === "skillmarket" ? styles.tabActive : {}) },
								onClick: () => setTab("skillmarket"),
							}, "市场"),
							createElement("button", {
								key: "calls", type: "button", className: "omkt-tab",
								role: "tab", "aria-selected": tab === "calls" ? "true" : "false",
								style: { ...styles.tab, ...(tab === "calls" ? styles.tabActive : {}) },
								onClick: () => setTab("calls"),
							}, "调用记录" + (callBadges.skill ? " (" + callBadges.skill + ")" : "")),
						]),
                    createElement("button", { key: "resource-updates", type: "button", className: "omkt-resource-update", "aria-label": space === "skill" ? "检查 Skill 更新" : "检查 MCP 更新",
                        title: space === "skill" ? "检查 Skill 更新" : "检查 MCP 更新",
                        style: { ...styles.textBtn, display: "inline-flex", gap: 6, alignItems: "center", minHeight: 34, flexShrink: 0, whiteSpace: "nowrap" },
                        disabled: Boolean(updateChecks[space]?.pending || (space === "mcp" && busy)), onClick: () => checkUpdateScope(space),
                    }, [createElement(UiIcon, { key: "icon", name: "refresh", size: 16 }),
                        createElement("span", { key: "label" }, space === "skill" ? "检查 Skill 更新" : "检查 MCP 更新")]),
                    space === "skill" && createElement("button", { key:"skill-sources","aria-label":"管理来源",title:"管理来源", type:"button", style:{...styles.textBtn,display:"inline-flex",alignItems:"center",gap:6,whiteSpace:"nowrap"},
                    disabled:walkActive && tab==="skillmarket", "aria-expanded":tab==="skillmarket" && (indexDetailsOpen || walkActive),
                    onClick:()=>{setIndexDetailsOpen(tab!=="skillmarket" || !indexDetailsOpen);setTab("skillmarket");}},
                    createElement(UiIcon,{name:"database"}),createElement("span",{className:"omkt-directory-label"},"管理来源"),skillMarket?.index?.truncations?.length ? createElement("span",{className:"omkt-issues",title:"来源未收全"},skillMarket.index.truncations.length+" 个范围未收全") : skillMarket?.index?.stale ? createElement("span",{className:"omkt-issues",title:"索引已过期"},"已过期") : null),
                space === "mcp" && createElement("button", { key: "directory", type: "button", "aria-label": "管理目录源", title: "管理目录源", style: { ...styles.textBtn, display: "inline-flex", gap: 8, alignItems: "center", fontSize: 14, minHeight: 34, flexShrink: 0, whiteSpace: "nowrap" }, onClick: () => { if(tab!=="market")setTab("market"); setCatalogDetailsOpen(!catalogDetailsOpen || tab!=="market"); setSourcesOpen(!catalogDetailsOpen || tab!=="market"); } }, [createElement(UiIcon, { key: "icon", name: "database", size: 17 }), createElement("span", { key: "label", className: "omkt-directory-label" }, "管理来源"), tab==="market" && catalogIssues>0 ? createElement("span",{key:"warn-count",role:"status",className:"omkt-issues",title:"查看来源和统计异常"},catalogIssues+" 项异常") : null]),
                ]),
                createElement(UpdateCheckStatus, { key: "resource-check-"+space, onRetry:()=>checkUpdateScope(space), scope: space, state: updateChecks[space], onChange: openSkillChanges }),
                storageOpen ? createElement(StorageDialog, { key: "storage", onClose: () => setStorageOpen(false), onClearMarkets: () => {
                    resetMarketViews();
                    if (tab === "market" || tab === "skillmarket") setTab(space === "mcp" ? "registry" : "skillregistry");
                } }) : null,
                skillBatch ? createElement(SkillBatchDialog, { key: "skill-batch", batch: skillBatch, onClose: () => setSkillBatch(null),
                    onApply: applySkillItem, onFinish: finishSkillBatch }) : null,

				// ---------------- calls tab ----------------
				// Read-only: every control on it filters what the host already
				// recorded, so this tab can never change a configuration.
				space && tab === "calls" ? createElement("div", {
					// Its own header stays put and the timeline scrolls: the panel
					// owns the one scroller (see CallPanel).
					key: "callsbody", className: "omkt-tabbody", style: styles.market,
				}, [
					createElement(CallsPanel, {
						key: "panel",
						space,
						data: calls,
						error: callsError,
						busy: callsBusy,
						range: callRange,
						onRange: setCallRange,
						merge: callMerge,
						onMerge: (next) => {
							setCallMergeChoice(next);
							// Remembered on the host: the page cannot persist it (the GUI's
							// port changes between restarts, so browser storage is per run).
							api("/prefs", { method: "POST", body: JSON.stringify({ merge: next }) }).catch((err) => setCallsNote(`合并设置保存失败：${err.message || err}`));
						},
						query: callQuery,
						onQuery: setCallQuery,
						onSearch: () => loadCalls({}),
						filter: callFilter,
						onFilter: setCallFilter,
						onExport: exportCalls,
						note: callsNote,
                        view: callView,
                        onView: patch => setCallView(previous => ({ ...previous, ...patch })),
                        onDiagnostics: () => { if (!logOpen) toggleLog(); },
                        onRetryStorage: async () => {
                            try { await api("/calls/retry", { method: "POST" }); await loadCalls({ q: "" }); }
                            catch (err) { setCallsError(String(err.message || err)); }
                        },
					}),
				]) : null,
				// ---------------- skill market tab ----------------
				// Its own body, because the upstreams answer separately and the
				// per-source chips are the answer to "which one is empty".
				space === "skill" && tab === "skillmarket" ? createElement("div", {
					key: "skillmarketbody", className: "omkt-tabbody", style: styles.market,
				}, [
                    skillsError ? createElement("div", { key: "scan-error", role: "alert", style: styles.error }, `技能列表读取失败，已安装状态可能尚未同步：${skillsError}`) : null,
                    skillMarket?.walkWriteError ? createElement("div", { key: "walk-write-error", role: "alert", style: styles.error }, skillMarket.walkWriteError) : null,
					createElement(SkillMarket, {
                        indexDetailsOpen,setIndexDetailsOpen, controls:{...skillControls,loadArtwork:loadRecommendationArtwork}, recommendations:skillPicks, updateActions:skillMarketActions, onChange:openSkillChanges, feedback:skillNote, metricNote:skillMetricNote, onRetryMetrics:(items,id)=>enrichSkillMetrics(items,true,id),
                        roots: skills?.roots, installRoot, onInstallRoot: setInstallRoot,
                        onBatch: items => setSkillBatch({ action: "install", root: installRoot, items,
                            destination: skills?.roots?.find(entry => entry.id === installRoot)?.dir || installRoot }),
						key: "market", sort: skillMarketSort, onSort: (next) => {
							setSkillMarketSort(next);
							return loadSkillMarket({ sort: next, offset: 0 });
						},
						data: skillMarket,
						error: skillMarketError,
						busy: skillMarketBusy,
						query: skillMarketQuery,
						appliedQuery: skillMarketAppliedQuery,
						onQuery: setSkillMarketQuery,
						source: skillMarketSource,
						onSource: (next) => {
							setSkillMarketSource(next);
							return loadSkillMarket({ source: next, offset: 0 });
						},
						category: skillMarketCategory,
						onCategory: (next) => {
							setSkillMarketCategory(next);
							return loadSkillMarket({ category: next, offset: 0 });
						},
						page: skillMarketPage,
						pageSize: skillMarketPageSize,
						onPage: (next) => skillMarket?.paging
							? loadSkillMarket({ offset: next * skillMarketPageSize }) : setSkillMarketPage(next),
						onPageSize: (size) => {
							setSkillMarketPageSize(size);
							setSkillMarketPage(0);
							return loadSkillMarket({ limit: size, offset: 0 });
						},
						onSearch: () => {
							setSkillMarketPage(0);
							return loadSkillMarket({ query: skillMarketQuery, offset: 0 });
						},
						onRefresh: () => {
							setSkillMarketQuery(skillMarketRequest.current.filters.query);
							return loadSkillMarket({ refresh: true });
						},
						installing: skillMarketInstalling,
						installed: skillMarketInstalled,
						onInstall: doInstallMarket,
						// Three separate facts, kept separate on purpose: what the
						// index holds (`index`), whether a walk is in flight (`walk`),
						// and the verb that changes either one.
						index: skillMarket && skillMarket.index ? skillMarket.index : null,
						walk: skillMarket && skillMarket.walk
							? skillMarket.walk
							: (hostStatus && hostStatus.skillIndex && hostStatus.skillIndex.walking
								? (hostStatus.skillIndex.progress ?? { requests: 0, rows: 0 })
								: null),
						walkBusy: skillWalkBusy,
						fullSel: skillFullSel,
						onFullSel: toggleSkillFull,
						onWalk: skillIndexAction,
					}),
				]) : null,

				error ? createElement("div", { key: "error", style: styles.error }, error) : null,
				installFailure ? createElement("div", { key: "installfail", style: styles.installFailure }, installFailure) : null,
				message ? createElement("div", { key: "message", style: styles.message }, message) : null,
				registryError ? createElement("div", { key: "regwarn", style: styles.registryWarn }, `⚠ ${registryError}`) : null,

				// ---------------- registry tab ----------------
				// Both 已注册 bodies are chrome + one scrolling box: the filter row
				// sits outside it so the scrollbar belongs to the list and starts
				// below the header. The `scroller` hook lives on that inner box — it
				// is a *descendant* of the page rather than an ancestor, so the
				// return-to-top effect could never find it by walking up (the button
				// stayed hidden on this tab no matter how far the list was scrolled).
				// ---------------- skill space ----------------
				// The MCP bodies below are skipped wholesale while this space is on
				// screen: they fetch nothing on their own, but rendering them would
				// still show the other space's numbers.
				space === "skill" && tab !== "skillmarket" && tab !== "calls" ? createElement("div", {
					// Not the scroller any more: the filter row is chrome above it and
					// the list has its own box, so the scrollbar spans only the list
					// (same shape as the market tab). `data-omkt="scroller"` moved to
					// that inner box or the return-to-top button would bind to a box
					// that never scrolls.
					key: "skillbody", className: "omkt-tabbody", style: styles.market,
				}, [
					skillNote ? createElement("div", { key: "note", style: styles.message }, skillNote) : null,
					createElement(SkillPanel, {
						key: "panel",
						data: skills,
						error: skillsError,
						busy: skillsBusy,
						query: skillQuery,
						onQuery: setSkillQuery,
						root: skillRoot,
                        view: skillRegistryView,
                        onView: patch => setSkillRegistryView(previous => ({ ...previous, ...patch })),
						onRoot: setSkillRoot,
						onOpen: setSkillTarget,
						onReveal: doRevealSkill,
						onRemove: setSkillRemove,
                        onRemoveBatch: rows => setSkillBatch({ action: "remove", items: rows.map(row => ({ ...row, rootLabel: rootLabelOf(skills, row.root) })) }),
                        onTrash: openSkillTrash, trashBusy,
						onRefresh: () => { void loadSkills({ refresh: true }).catch(() => { /* loadSkills renders the scan error */ }); },
					}),
				]) : null,

				space === "mcp" && tab === "registry" ? createElement("div", {
					// The registry body is chrome + one scrolling box, not one big
					// scroller: the filter row stays fixed above the server list, so
					// the scrollbar starts under it instead of running up beside it.
					key: "reg", className: "omkt-tabbody", style: styles.market,
				}, [
					createElement("div", { key: "reghead", style: styles.regHeader }, [
                    createElement(PageHeading, { key: "heading", title: "已注册 MCP", hint: "管理连接器与连接状态", actions: [
                        createElement("button", { key: "scan", type: "button", className: "omkt-btn", style: styles.button, disabled: busy, onClick: () => { mcpUsage.refresh(); return doScan(); } }, "重新扫描"),
                        createElement("button", { key: "market", type: "button", className: "omkt-btn", style: { ...styles.button, ...styles.primary }, onClick: () => setTab("market") }, "添加连接器"),
                    ] }),
                mcpUsage.error && createElement("div",{key:"usage-error",role:"alert",style:styles.error},"读取 MCP 调用记录失败："+mcpUsage.error),
                createElement("div",{key:"stats",className:"omkt-facets"},[
                    ["",stats.total+" 台服务器"],["enabled",stats.enabled+" 已启用"],["disabled",stats.disabled+" 已停用"],
                    ["connected",stats.connected+" 已连接"],...pendingCounts.filter(([, ,count])=>count).map(([id,label,count])=>[id,count+" "+label]),["failed",stats.failed+" 连接异常"],
                    ["config",needConfigCount+" 待配置"],
                    ["update",(servers??[]).filter(row=>!row.orphan && canUpgrade(row)).length+" 可更新"]
                ].map(([id,text])=>createElement("button",{key:"filter-"+id,type:"button","aria-pressed":stateFilter===id,
                    onClick:()=>{setStateFilter(id);setSourceFilter("");setNameFilter("");changeRegistryView({page:0})}},text))),
                    firstFailedServer ? createElement("div", { key: "connection-warning", role: "alert", style: { display: "flex", gap: 12, alignItems: "center", padding: "3px 16px", minHeight: 40, border: "1px solid rgba(255,125,0,.3)", background: "rgba(255,125,0,.07)", borderRadius: 9, fontSize: 14 } }, [
                        createElement("span", { key: "icon", style: { color: T.amber } }, "ⓘ"),
                        createElement("span", { key: "reason", style: { flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }, title: firstFailedServer.error || healthLine(firstFailedServer.health) }, `${firstFailedServer.name} · ${firstFailedServer.error || healthLine(firstFailedServer.health)}`),
                        createElement("button", { key: "diagnosis", type: "button", style: { ...styles.textBtn, color: T.brand }, disabled: busy || checkingKeys.includes(rowKey(firstFailedServer)), onClick: () => { setSourceFilter(""); setStateFilter(""); changeRegistryView({page:0}); setNameFilter(firstFailedServer.name); doHealth(firstFailedServer); } }, "查看诊断"),
                    ]) : null,
					!error && servers === null ? createElement("div", { key: "loading", style: styles.message }, "加载中…") : null,
					// 来源已删除 — records the last scan proved no config file on
					// this machine still defines. They are one kind of leftover (the
					// old `name-<source>` rename left four of them), so they get one
					// action for the whole set. The bar says why they are listed at
					// all rather than quietly dropping them: a record nobody wrote
					// deserves an explanation, not a silent edit of the registry.
					orphans.length > 0
						? createElement("div", { key: "orphanbar", style: styles.updateBar }, [
							createElement("span", { key: "msg", style: styles.jobMsg, title: orphans.map((s) => `${s.name}（${sourceLabel(s.source)}）`).join("\n") },
								`${orphans.length} 条记录的来源配置里已经没有它们了（${[...new Set(orphans.map((s) => sourceLabel(s.source)))].join("、")}）`),
							createElement("span", { key: "spacer", style: styles.spacer }),
							createElement("button", {
								key: "clean", type: "button", className: "omkt-btn",
								style: styles.button, disabled: busy,
								title: "从本插件的注册表里删掉这些记录；它们已经没有配置文件定义，也不会提供任何工具",
								onClick: doCleanOrphans,
							}, `清理 ${orphans.length} 条`),
						])
						: null,
					// 更新队列 — under 已注册, because those are the rows it
					// updates. It appears only while there is something to
					// update or something to report, so an idle page keeps no
					// furniture: a listing whose updates were all answered is
					// not 「something to update」 any more.
					pending.length > 0 || updateJobs
						? createElement("div", { key: "updatebar", style: styles.updateBar }, [
							createElement("button", {
								key: "all", type: "button",
								className: queueSettled ? "omkt-btn omkt-btn-done" : "omkt-btn omkt-btn-primary",
								style: { ...styles.button, ...styles.primary },
								// No updatable server is not an error state: the
								// button stays in place and disabled, because it is
								// the affordance 「检查更新」 fills in — and once this
								// queue settles it turns into the outcome itself.
								disabled: busy || pending.length === 0 || queueSettled,
								title: pending.length
									? `依次更新这 ${pending.length} 台有可用更新的服务器`
									: "当前没有检测到可更新的服务器（先点「检查更新」）",
								onClick: doUpdateAll,
							}, updateRunning && updateJobs.total > 1
								? "更新中…"
								: queueSettled
									// The queue answered its own question: this slot
									// reports the outcome instead of offering the
									// same batch again off a stale count.
									? `✓ 已完成${jobsUpdated > 0 ? `（${jobsUpdated} 台已更新）` : "（无需更新）"}`
									: `全部更新${pending.length ? `（${pending.length}）` : ""}`),
							updateJobs
								? [
									createElement("div", {
										key: "track", className: `omkt-progress${updateRunning ? " omkt-progress-live" : ""}`,
										// A finished queue has no progress left to
										// report: the outcome above says the rest,
										// and a full black track next to 「已完成」
										// still reads as work in flight.
										style: queueSettled ? { ...styles.progressTrack, display: "none" } : styles.progressTrack, role: "progressbar",
										"aria-valuemin": 0, "aria-valuemax": updateJobs.total,
										"aria-valuenow": updateJobs.done,
										"aria-label": `MCP 更新进度：已完成 ${updateJobs.done}/${updateJobs.total}`,
									}, createElement("div", {
										key: "fill",
										style: { ...styles.progressFill, width: `${updateProgress}%` },
									})),
									createElement("span", { key: "text", style: styles.progressText },
										updateRunning
											? `${updateJobs.done}/${updateJobs.total} · 正在更新 ${updateJobs.current} · 已用时 ${updateElapsed}s`
											: `已用时 ${updateElapsed}s`),
									updateJobs.items.length > 1
										? createElement("button", {
											key: "togglejobs", type: "button", className: "omkt-btn omkt-btn-text",
											style: styles.textBtn, "aria-expanded": jobsOpen ? "true" : "false",
											onClick: () => setJobsOpen((v) => !v),
										}, jobsOpen ? "收起明细" : "展开明细")
										: null,
									// A finished bar is dismissible; a running one is
									// not, because hiding it would hide the only
									// sign that a long rewrite is still in flight.
									updateRunning ? null : createElement("button", {
										key: "clearjobs", type: "button", className: "omkt-btn omkt-btn-text",
										style: styles.textBtn,
										onClick: closeJobs,
									}, "关闭进度"),
									updateJobs.items.length > 1 && jobsOpen
										? createElement("div", { key: "jobs", className: "omkt-jobs", style: styles.jobList },
											updateJobs.items.map((it) => createElement("div", {
												key: it.key ?? it.name, style: styles.jobRow,
											}, [
												createElement("span", { key: "icon", style: jobIconStyle(it.status) },
													JOB_ICON[it.status] ?? "·"),
												createElement("span", { key: "n", style: styles.jobName }, it.name),
												createElement("span", { key: "m", style: styles.jobMsg },
													it.message || JOB_TEXT[it.status] || ""),
											])))
										: null,
								]
								: null,
						])
						: null,
					// GitHub 访问 — the census and the market's GitHub sources both
					// read github.com, and anonymously that is 60 requests an hour
					// for the whole machine. It sits in 已注册 because that is
					// where its effect shows (普查 rows still missing an install
					// command). Folded by default: the header line keeps the state
					// visible (已认证 / 匿名 · 剩余次数), so a credential nobody can
					// find is still one click away without four rows of chrome
					// standing between the reader and the server list.
					createElement("div", { key: "authbox", hidden: !ghAccessOpen && !auth?.error && !authNote, style: styles.sourceBox }, [
						createElement("div", { key: "head", style: styles.sourceHead }, [
							createElement("button", {
								key: "t", type: "button",
								style: {
									...styles.textBtn, fontWeight: 600, color: T.text,
									padding: 0, background: "transparent", border: "none", cursor: "pointer",
								},
								"aria-expanded": ghAccessOpen ? "true" : "false",
								title: ghAccessOpen
									? "收起 GitHub 访问设置（token、普查、恢复安装命令）"
									: "展开 GitHub 访问设置：token、普查、恢复安装命令",
								// Pin the opposite of what is *shown*, not of what is
								// pinned: while a walk forces the box open, flipping
								// `pinned` would leave it stuck open after the walk ends.
								onClick: () => setGhAccessPinned(!ghAccessOpen),
							}, (ghAccessOpen ? "▾ " : "▸ ") + "GitHub 访问"),
							createElement("span", {
								key: "s", style: styles.hint,
								title: auth?.checkedAt ? `上次校验：${auth.checkedAt}` : undefined,
							}, authLine),
							createElement("span", { key: "spacer", style: styles.spacer }),
							// One slot, two verbs, chosen by whether the local
							// answer exists. Repeating 「检测本机登录」 after it
							// just reported nothing is the definition of a dead
							// button; the web path is offered instead, and the
							// detection stays one small step away for the case
							// where `gh` was logged in meanwhile.
							showWebLogin
								? createElement("a", {
									key: "ghweb", className: "omkt-btn omkt-btn-outline",
									style: styles.sourceMiniBtn,
									href: GH_TOKEN_URL, target: "_blank", rel: "noreferrer",
									title: "在 github.com 创建一个只读 token（read:user），粘贴到左边的输入框再点保存",
									onClick: (e) => openExternal(e, GH_TOKEN_URL),
								}, "去网页登录")
								: createElement("button", {
									key: "gh", type: "button", className: "omkt-btn omkt-btn-outline",
									style: styles.sourceMiniBtn, disabled: authBusy,
									title: "让宿主机执行 `gh auth token`，用你本机已经登录的账号；凭据由宿主进程持有，本页面只看到掩码",
									onClick: discoverGithubLogin,
								}, authBusy ? "处理中…" : "检测本机登录"),
							showWebLogin
								? createElement("button", {
									key: "ghretry", type: "button", className: "omkt-btn omkt-btn-text",
									style: styles.textBtn, disabled: authBusy,
									title: "如果你刚在终端里 `gh auth login` 过，再试一次本机检测",
									onClick: discoverGithubLogin,
								}, authBusy ? "处理中…" : "再检测一次")
								: null,
							auth && auth.source !== "anonymous"
								? createElement("button", {
									key: "del", type: "button", className: "omkt-btn omkt-btn-outline",
									style: { ...styles.sourceMiniBtn, ...styles.sourceMiniBtnDanger },
									disabled: authBusy,
									title: auth.source === "env"
										? "这份来自你启动 DSH 时的环境变量，本插件只能移除自己保存的那份"
										: "删掉 github-auth.json，回到每小时 60 次请求",
									onClick: clearGithubToken,
								}, "移除")
								: null,
						]),
						// Everything but the header: the token field, the explanation,
						// the census verb and the recovery verb. Hidden by display
						// rather than unmounted so the walk's progress line and the
						// stop button keep their state while folded away.
						createElement("div", { key: "authbody", style: { display: ghAccessOpen ? "block" : "none" } }, [
						createElement("div", { key: "row", style: styles.sourceRow }, [
							createElement("input", {
								key: "in", className: "omkt-input", style: styles.sourceInput,
								type: "password", value: authDraft, spellCheck: false, autoComplete: "off",
								placeholder: "粘贴 GitHub token（ghp_… 或 github_pat_…）",
								onChange: (e) => setAuthDraft(e.target.value),
								onKeyDown: (e) => { if (e.key === "Enter") saveGithubToken(); },
							}),
							createElement("button", {
								key: "save", type: "button", className: "omkt-btn omkt-btn-outline",
								style: styles.sourceMiniBtn,
								disabled: authBusy || !authDraft.trim(),
								onClick: () => saveGithubToken(),
							}, authBusy ? "处理中…" : "保存"),
						]),
						createElement("div", { key: "tip", style: { ...styles.hint, paddingTop: 2 } },
							"不填也能跑：匿名每小时 60 次请求，填一个只读 token 后 5000 次/小时。token 存在本机数据目录的 github-auth.json（只有本插件读它），只发给 api.github.com 与 raw.githubusercontent.com；页面拿到的永远只是掩码。"),
						// Only in the empty-handed state: the steps in the order a
						// reader performs them, since the box otherwise assumes
						// they already have a token to paste.
						showWebLogin
							? createElement("div", { key: "weblogin", style: styles.hint },
								"本机没有可用的 gh 登录。点「去网页登录」在 github.com 创建只读 token（read:user），粘贴到上面的输入框点保存；之后每次启动都直接用它，不会再检测本机。")
							: null,
						auth?.error
							? createElement("div", { key: "autherr", style: styles.error }, `⚠ ${auth.error}`)
							: null,
						authNote ? createElement("div", { key: "note", style: styles.hint }, authNote) : null,
						// The census, with the two verbs a reader owns. It used to
						// be reachable only as a side effect of browsing the GitHub
						// source and stoppable only by restarting DSH; the line is
						// always here because "is one running?" is a question the
						// answer to which changes what the buttons do.
						census
							? createElement("div", { key: "censusline", style: styles.sourceRow }, [
								createElement("span", {
									key: "m", style: { ...styles.jobMsg, whiteSpace: "normal", overflowWrap: "anywhere" },
									title: census.walking
										? "普查按 6.5 秒一个请求走，最长 48 个请求；索引每收一批就落盘，停止不会丢掉已收到的"
										: "普查结果存在本机数据目录的 github-index.json，读它不花网络请求",
								}, censusLine),
								createElement("span", { key: "spacer", style: styles.spacer }),
								census.walking
									? createElement("button", {
										key: "stop", type: "button", className: "omkt-btn omkt-btn-outline",
										style: { ...styles.sourceMiniBtn, ...styles.sourceMiniBtnDanger },
										disabled: authBusy,
										title: "停止后保留已有数据，点击开始普查可从有效断点继续",
										onClick: () => censusAction("stop"),
									}, "停止普查")
									: createElement("button", {
										key: "start", type: "button", className: "omkt-btn omkt-btn-outline",
										style: styles.sourceMiniBtn, disabled: authBusy,
										title: "24 小时内从有效断点继续，断点过期后重新普查",
										onClick: () => censusAction("start"),
									}, "开始普查"),
							])
							: null,
						// The recovery walk, with its own verbs. Same reasoning as
						// the census line, and one more: this is the walk that reads
						// two thousand repositories at 150ms each, so the reader who
						// started it is the one who most needs to be able to end it.
						// The partial text ("上次没读完：…") rides in this line rather
						// than in a row of its own, because it is the same subject.
						evidence
							? createElement("div", { key: "evidenceline", style: styles.sourceRow }, [
								createElement("span", {
									key: "m", style: styles.jobMsg,
									title: evidence.walking
										? "恢复安装命令按 0.15 秒一个请求走，一轮最多 25 分钟 / 6000 个请求；每读到一个仓库就落盘，停止不会丢掉已恢复的"
										: "恢复出的命令存在本机数据目录的 install-evidence.json；每条都带出处，且都去 npm / PyPI 确认过包存在",
								}, evidenceLine),
								createElement("span", { key: "spacer", style: styles.spacer }),
								evidence.walking
									? createElement("button", {
										key: "stop", type: "button", className: "omkt-btn omkt-btn-outline",
										style: { ...styles.sourceMiniBtn, ...styles.sourceMiniBtnDanger },
										disabled: authBusy,
										title: "停止恢复；已读到的仓库会保留，下次接着读剩下的",
										onClick: () => evidenceAction("stop"),
									}, "停止恢复")
									: createElement("button", {
										key: "start", type: "button", className: "omkt-btn omkt-btn-outline",
										style: styles.sourceMiniBtn, disabled: authBusy,
										title: evidencePartial
											? "从上次停下的地方接着读剩下的仓库，不会从头再来"
											: "把还没有安装命令的行补上（已恢复的仓库不重读）",
										onClick: () => evidenceAction("start"),
									}, evidenceButton),
							])
							: null,
						]),
					]),
					// 「N 台还差配置」: the one line that turns a per-row badge into
					// something a reader notices without scanning the list. It sits
					// above the filters because it is about the whole page, not a
					// filtered view of it.
					needConfigCount > 0
						? createElement("div", {
							key: "needconfig", style: styles.configBanner,
						}, [
							createElement("span", { key: "t" },
								`有 ${needConfigCount} 台服务器装好了但还差配置：工具调用在填好之前不会通。`),
							createElement("span", { key: "sp", style: styles.spacer }),
							createElement("button", {
								key: "go", type: "button", className: "omkt-btn omkt-btn-primary",
								style: { ...styles.button, ...styles.primary, padding: "4px 12px", fontSize: 12.5 },
								onClick: () => {
									const first = all.find((s) => s.needConfig === true && s.enabled !== false);
									if (first) setConfigTarget(first);
								},
							}, "去配置"),
						])
						: null,
                    servers ? createElement("div", { key: "filters", className: "omkt-reg-filters", style: styles.filters }, [
                        createElement(SearchField, { key: "name", value: nameFilter, onChange: value => { setNameFilter(value); changeRegistryView({ page: 0 }); }, label: "搜索 MCP", placeholder: "搜索名称或用途…", style: { flex: "1 1 240px" } }),
						createElement("select", {
							key: "source", className: `omkt-select${sourceFilter ? " omkt-select-on" : ""}`,
							style: sourceFilter ? { ...styles.select, ...styles.filterSelectOn } : styles.select,
							value: sourceFilter,
							title: sourceFilter ? `来源：${sourceLabel(sourceFilter)}` : "按来源筛选",
							onChange: (e) => { setSourceFilter(e.target.value); changeRegistryView({ page: 0 }); },
						}, [
							createElement("option", { key: "", value: "" }, "全部来源"),
							...sourceOptions.map((s) => createElement("option", { key: s, value: s }, sourceLabel(s))),
						]),
						createElement("select", {
							key: "state", className: `omkt-select${stateFilter ? " omkt-select-on" : ""}`,
							style: stateFilter ? { ...styles.select, ...styles.filterSelectOn } : styles.select,
							value: stateFilter,
							title: stateFilter ? "按连接状态筛选" : "全部状态",
							onChange: (e) => { setStateFilter(e.target.value); changeRegistryView({ page: 0 }); },
						}, [
							createElement("option", { key: "", value: "" }, "全部状态"),
							createElement("option", { key: "enabled", value: "enabled" }, "已启用"),
							createElement("option", { key: "disabled", value: "disabled" }, "已停用"),
							createElement("option", { key: "connected", value: "connected" }, "已连接"),
							...pendingCounts.map(([id,label])=>createElement("option",{key:id,value:id},label)),
                        createElement("option", { key: "failed", value: "failed" }, "连接异常"),
                            createElement("option",{key:"filter-config",value:"config"},"待配置"),
                            createElement("option",{key:"filter-update",value:"update"},"可更新"),
						]),
                        createElement("button", { key: "grouping", type: "button", style: { ...styles.button, ...(groupBySource ? { color: T.brand, background: MCP_SOFT } : {}) }, "aria-pressed": groupBySource, onClick: () => { setGroupBySource((value) => !value); changeRegistryView({ page: 0 }); } }, [createElement(UiIcon, { key: "icon", name: "layers", size: 17 }), "按来源分组"]),
					]) : null,
					]),
					// The list is the only thing that scrolls; the return-to-top button
					// binds to this box (`data-omkt="scroller"`).
					createElement("div", { key: "regscroll", ref: registryScroll, "data-omkt": "scroller", style: styles.regScroll }, [
					servers && servers.length === 0
						? createElement("div", { key: "empty", style: styles.message },
							"注册表为空，点击「重新扫描宿主机」导入已有 MCP 配置。")
						: null,
					servers && servers.length > 0 && groups.length === 0
						? createElement("div", { key: "nomatch", style: styles.message }, "没有符合筛选条件的服务器。")
						: null,
					...(groupBySource ? registryPageGroups.map(([source, list]) => createElement(SourceGroup, {
						key: source, source, servers: list, allServers: all.filter(row => (row.source || "manual") === source), busy, checkingKeys, hintingKey: configHintKey, jobOf,
						collapsed: collapsed.has(source),
						onToggleCollapsed: () => toggleCollapsed(source),
						onToggleSource: doToggleSource,
						onToggleServer: doToggle,
						onRemove: doRemove,
						onUpdate: doUpdate,
						onConfigure: doConfigure,
						onHealth: doHealth,
					})) : [createElement("div", { key: "flat", className: "omkt-reg-table" }, [createElement(RegistryColumns, { key: "columns" }), ...registryPageRows.map((server) => createElement(ServerRow, {
                        key: rowKey(server), server, busy, checking: checkingKeys.includes(rowKey(server)), hinting: configHintKey === rowKey(server), job: jobOf(server),
                        onToggle: doToggle, onRemove: doRemove, onUpdate: doUpdate, onConfigure: doConfigure, onHealth: doHealth,
                    }))]) ]),
					]),
                    servers ? createElement(PageFooter, { key: "registry-pager", page: registryPage, pageCount: registryPageCount,
                        pageSize: registryView.pageSize, onPage: page => changeRegistryView({ page }),
                        onPageSize: pageSize => changeRegistryView({ pageSize, page: 0 }),
                        note: registryPageRows.length ? `显示 ${registryStart + 1}–${registryStart + registryPageRows.length} 项，共 ${registryRows.length} 项` : "显示 0 项",
                    }) : null,
				]) : null,

				// ---------------- market tab ----------------
				space === "mcp" && tab === "market" ? createElement("div", {
					key: "mkt", className: "omkt-tabbody", "data-omkt": "market", style: styles.market,
				}, [
                    (catalogDetailsOpen || sourcesOpen) &&
                    createElement(PageHeading, { key: "heading", compact:true, title: "发现 MCP 连接器", hint: market ? `${compactCount(market.total ?? marketItems.length)} 个可用连接器` : "浏览各个目录源的连接器", actions: [
                        statsBusy && createElement("span", {key:"progress",role:"status",style:styles.hint}, "正在更新本页仓库统计…"),
                        createElement("span", { key: "coverage", style: { fontSize: 13, color: T.text3 } }, market?.counts ? `聚合 ${Object.keys(market.counts).length} 个目录源${market.deduped ? " · 已去重" : ""}` : ""),
                        createElement("button", { key: "sources", type: "button", style: { ...styles.textBtn, color: T.brand }, "aria-expanded": catalogDetailsOpen, onClick: () => {setCatalogDetailsOpen(false);setSourcesOpen(false)} }, "收起来源详情"),
                    ] }),
                    createElement(MarketToolbar, {
                        key: "toolbar", controls:{...mcpControls,change:patch=>{if(patch.status) setMarketGroup("");if(patch.layout) setMarketPage(0);mcpControls.change(patch)}}, counts:new Map([["", market?.firstScreen ? market.total : scopedItems?.length ?? 0], ...(market?.firstScreen ? [] : groupOptions)]), suggestions:marketItems?.slice(0,3).map(row=>row.title).filter(Boolean), query: marketQuery, onQuery: setMarketQuery, onSearch: () => loadMarket({ query: marketQuery }), busy: marketBusy,
                        source: marketSource, sources: marketSourceOptions.map(([value, label]) => [value, value ? label : "全部来源"]),
                        onSource: value => { setMarketSource(value); setMarketGroup(""); loadMarket({ source: value }); },
                        category: marketGroup, onCategory: value => { setMarketGroup(value); setMarketPage(0); },
                        categories: [["", "全部分类"], ...groupOptions.map(([name]) => [name, name === "__none__" ? "未分类" : name])],
                        sort: marketSort, sorts: SORT_OPTIONS.map(([value, label]) => [value, value === "default" ? (marketAppliedQuery.trim() ? "相关度排序" : "综合排序") : label]), onSort: value => { setMarketSort(value); setMarketPage(0); },
                        favOnly, onFavorite: async () => { const next = !favOnly; setFavOnly(next); setMarketGroup(""); setMarketPage(0); if (next && favTotal === null) await loadFavorites(); },
                        onRefresh: () => { setMarketQuery(marketRequest.current.filters.query); return loadMarket({ refresh: true, keepPage: true }); },
                    }),
					// 「使用量最多」 sums three counters that do not share a unit:
					// Smithery's invocation count, Docker's pull count and this
					// panel's own install count (`usageOf`). The cards state each
					// number with its own label, so the sorted order needs the same
					// caveat — otherwise the label reads as one comparable metric.
					marketSort === "installs"
						? createElement("div", { key: "installnote", style: styles.hint },
							"使用量最多：Smithery 的调用次数 + Docker 的拉取次数 + 本面板的安装次数；三者单位不同，仅作热度参考。")
						: null,
					// The filter is a view over the loaded listing, so a favourite
					// kept under another source (or hidden by the search box) is not
					// on screen. The host's own count is what tells "没有收藏" apart
					// from "这个筛选下没有" — and it is asked for only when needed.
					favOnly && favTotal !== null && favTotal > favoriteCount
						? createElement("div", { key: "favnote", style: styles.hint },
							`共 ${favTotal} 条收藏；当前来源与搜索下能看到 ${favoriteCount} 条。`)
						: null,
                    createElement("details", { key: "catalog-details", open: true, hidden: !catalogDetailsOpen && !sourcesOpen && !sourceNote && !catalogSources?.error, style: { fontSize: 13, color: T.text3 } }, [
                        createElement("summary", { key: "summary", style: { cursor: "pointer", padding: "2px 0" } }, `目录源与数据详情${market?.counts ? ` · ${Object.keys(market.counts).length} 个来源` : ""}${marketAt ? ` · 读取于 ${marketAt}` : ""}`),
                        createElement("div", { key: "details", style: { display: "grid", gap: 8, paddingTop: 8, maxHeight: 240, overflow: "auto" } }, [
                    market && createElement("span",{key:"count"},`${compactCount(market.total ?? marketItems.length)} 个可用连接器`),
					// Row 3 — v4's meta line: the three numbers a reader checks
					// before paging, with the freshness note pushed to the end.
					sortedItems
						? createElement("div", { key: "meta", style: styles.metaLine }, [
							createElement("span", { key: "t" }, [
								createElement("b", { key: "b", style: styles.metaB },
									compactCount(market?.total ?? marketItems.length)),
								" 个可用 MCP",
							]),
							createElement("span", { key: "p" }, [
								"第 ",
								createElement("b", { key: "b", style: styles.metaB }, String(safePage + 1)),
								` / ${pageCount} 页`,
							]),
							createElement("span", { key: "n" }, `每页 ${pageSize} 条`),
							// The order in force, in words, next to the rank chips
							// on the cards themselves (the wall is a row-major
							// grid, so #1 is the top-left card and the numbers
							// run left to right).
							marketSort !== "default"
								? createElement("span", { key: "sort", style: styles.metaSort,
									title: "名次从左到右、再下一行；没有该项数据的条目排在后面" },
									`按${(SORT_OPTIONS.find(([v]) => v === marketSort) ?? [, marketSort])[1]}排序`)
								: null,
							marketAt
								? createElement("span", { key: "at", style: styles.metaTail,
									// Three clocks meet on this tab and used to all read
									// 「更新于」: when a repository was pushed upstream
									// (the cards), when a source's data was walked (the
									// source line), and when *we* read the catalogs.
									// This one is the third, and now says so.
									title: "本地读取时间：这些目录数据是什么时候取到的，不是条目在上游的发布时间" },
									`列表读取于 ${marketAt}${market && market.cached ? "（缓存）" : ""}`
									+ (market && market.notModified > 0
										// Conditional requests mean a re-walk can cost
										// nothing; say so, or "refreshed" and "not
										// refetched" look identical from here.
										? ` · ${market.notModified} 源未变`
										: ""))
								: null,
						].filter(Boolean))
						: createElement("div", { key: "meta", style: styles.metaLine }, "正在发现…"),
					// Provenance counts are facts about the catalogue, not
					// controls, so they get a quiet line of their own instead of
					// competing with the chip row. Each source carries its own age
					// and state because they now age independently: one can answer
					// from a TTL entry while another re-validates upstream.
					market && market.counts
						? createElement("details", { key: "srcline", style: styles.hint }, [
                            createElement("summary", { key: "summary", style: { cursor: "pointer" } }, "来源详情 · " + Object.keys(market.counts).length + " 个目录源"),
                            createElement("div", { key: "data", style: { paddingTop: 6 },
							title: "各来源的数字是去重后计入本页的条数；括号里是来源自己的状态与本地时间（读取/普查），不是上游发布时间" },
							[
								Object.entries(market.counts)
									.map(([s, n]) => {
										const st = market.sources?.[s];
										const state = st?.error ? "不可用" : st?.stale ? "旧" : st?.cached ? "缓存" : "";
										const at = sourceClock(st?.at);
										// "部分" flags a source whose own note says the list is
										// cut short (see the 内置 line below for the reason).
										const marks = [state, st?.note ? "部分" : "", at].filter(Boolean);
										// The number beside a source is what it contributes to
										// *this merged listing*, not the raw rows it walked:
										// one repository reached through two sources is one
										// card here, so the raw counts could sum to more than
										// 「共 N 条」 and made the panel's own arithmetic look
										// broken. The overlap is stated once, just below.
										const shown = typeof st?.merged === "number" ? st.merged : n;
										// The reader may have asked for a *view* of this source
										// (`?source=census`): the number is still the upstream's
										// — one upstream, one number, so 「共 N 条」 keeps adding
										// up — but the name on it is the one they chose. The
										// option's own label is used, so the filter and this line
										// cannot drift apart.
										const name = market.aliasOf === s && marketSource
											? (marketSourceOptions.find(([value]) => value === marketSource)?.[1] ?? shortSourceName(s))
											: shortSourceName(s);
										return `${name} ${compactCount(shown)}${marks.length ? `（${marks.join(" ")}）` : ""}`;
									}).join(" · "),
								`其中 ${installedCount} 个已安装`,
								market.deduped
									? `去重合并 ${compactCount(market.deduped)} 条（同一仓库被多个来源收录）`
									: null,
								marketGroup && sortedItems
									? `「${marketGroup === "__none__" ? "未分类" : marketGroup}」筛选后 ${sortedItems.length} 条`
									: null,
							].filter(Boolean).join(" · "))])
						: null,
					// The user's own sources, in one collapsible box: the market's
					// filter row is not the place to add or remove one, but the
					// listing's own numbers are what tell a user whether a source
					// they added actually answered.
					sourcesMissing
						? createElement("div", { key: "srcold", style: styles.hint },
							"自定义目录源需要新版宿主插件：请完全退出 DSH（桌面版注意托盘图标）后重新打开。")
						: createElement("div", { key: "srcedit", style: styles.sourceBox }, [
							createElement("div", { key: "head", style: styles.sourceHead }, [
								createElement("span", { key: "t", style: styles.sourceLabel }, "目录源"),
								createElement("span", { key: "n", style: styles.hint },
									`自定义 ${customSourceRows.length} / ${catalogSources?.max ?? 8}`),
								createElement("button", {
									key: "toggle", type: "button", className: "omkt-btn omkt-btn-outline",
									style: { ...styles.sourceMiniBtn, marginLeft: "auto" },
									onClick: () => setSourcesOpen((v) => !v),
								}, sourcesOpen ? "收起" : "管理"),
							]),
							sourcesOpen
								? createElement("div", { key: "body" }, [
									// What each one last did, read off the listing the page
									// already holds — no extra request.
									createElement("div", { key: "builtin", style: { ...styles.hint, paddingTop: 8 } },
										`内置：${MARKET_SOURCES.slice(1).map(([id, label]) => {
											const st = market?.sources?.[id];
											if (market?.sources && !st) return `${label} 未参与`;
											// A source that answered nothing shows why, in the
											// same words the custom rows use — a bare `0` would
											// read as "this catalog is empty".
											if (st?.error) return `${label} 不可用：${st.error}`;
											const at = sourceClock(st?.at);
											// `st.note` is the source saying its list is only
											// part of what exists (Docker Hub's anonymous page
											// cap). The row count alone would overstate it.
											const note = st?.note ? `（${st.note}）` : "";
											// The census count and the recovered-command
											// count are different facts: the first is how
											// many repositories exist, the second is how
											// many came back with a way to run them.
											const recovered = st?.install?.withCommand
												? `（已从仓库恢复 ${st.install.withCommand} 条安装命令${st.install.walking ? "，还在继续" : ""}）`
												: "";
											return `${label} ${market?.counts?.[id] ?? 0}${st?.stale ? "（旧）" : ""}${at ? `（${at}）` : ""}${note}${recovered}`;
										}).join(" · ")}`),
									...customSourceRows.map((s) => {
										const st = market?.sources?.[s.id];
										const at = sourceClock(st?.at);
										return createElement("div", { key: s.id, style: styles.sourceRow }, [
											createElement("span", { key: "l", style: styles.sourceLabel }, s.label),
											createElement("span", { key: "u", style: styles.sourceUrl, title: s.url }, s.url),
											createElement("span", { key: "c", style: styles.hint },
												st?.error
													? `不可用：${st.error}`
													: `${market?.counts?.[s.id] ?? 0} 条${at ? ` · ${at}` : ""}${st?.stale ? " · 本次未更新" : ""}`),
											// Only lists that live in a GitHub repository can take a
											// submission, and only they carry this target; every other
											// source renders no link at all.
											s.submission?.url
												? createElement(LinkChip, {
													key: "sub", href: s.submission.url,
													label: "投稿 ↗",
													title: `在 ${s.submission.repo} 开一条已预填的收录 issue`,
												})
												: null,
											createElement("button", {
												key: "del", type: "button", className: "omkt-btn omkt-btn-outline",
												style: { ...styles.sourceMiniBtn, ...styles.sourceMiniBtnDanger },
												disabled: sourceBusy,
												onClick: () => removeCatalogSource(s.id, s.label),
											}, "移除"),
										]);
									}),
									!customSourceRows.length
										? createElement("div", { key: "none", style: { ...styles.hint, paddingTop: 8 } },
											"还没有自定义源。加一个你自己的 registry.json 地址，它和内置五个来源一起出现在市场里。")
										: null,
									createElement("div", { key: "add", style: styles.sourceRow }, [
										createElement("input", {
											key: "in", className: "omkt-input", style: styles.sourceInput,
											type: "url", value: sourceDraft, spellCheck: false,
											placeholder: "https://raw.githubusercontent.com/<owner>/<repo>/<branch>/registry.json",
											onChange: (e) => setSourceDraft(e.target.value),
											onKeyDown: (e) => { if (e.key === "Enter") addCatalogSource(); },
										}),
										createElement("button", {
											key: "addbtn", type: "button", className: "omkt-btn omkt-btn-outline",
											style: styles.sourceMiniBtn,
											disabled: sourceBusy || !sourceDraft.trim(),
											onClick: () => addCatalogSource(),
										}, sourceBusy ? "处理中…" : "添加"),
									]),
									createElement("div", { key: "tip", style: { ...styles.hint, paddingTop: 2 } },
										"只接受 https（地址里的安装命令会被本机执行）；最多 8 个；私有源请用本机文件或带鉴权的宿主，不要把口令写进地址。"),
									catalogSources?.error
										? createElement("div", { key: "err", style: styles.error }, `sources.json：${catalogSources.error}`)
										: null,
									sourceNote
										? createElement("div", { key: "note", style: styles.hint }, sourceNote)
										: null,
								])
								: null,
						]),
                        ]),
                    ]),
					// Old host, new page: every item lacks `group`, so the chip row
					// would degrade to 全部/未分类 and look broken. Name the cause.
					!marketBusy && marketItems && marketItems.length > 0
						&& !marketItems.some((i) => i.group)
						? createElement("div", { key: "oldhost", style: styles.hint },
							"分类功能需要新版宿主插件：请完全退出 DSH（桌面版注意托盘图标）后重新打开。")
						: null,
					market?.cacheError ? createElement("div", { key: "cache-error", role:"alert", style: styles.error }, market.cacheError) : null,
                    marketBusy ? createElement("div", { key: "loading", style: styles.message }, market?.firstScreen ? "正在读取完整目录…" : market ? "正在后台更新市场…" : "正在从市场拉取…") : null,
					marketError ? createElement("div", { key: "err", style: styles.error }, marketError) : null,
					market && market.errors && market.errors.length
						? createElement("div", { key: "warn", hidden:!catalogDetailsOpen, role:"status", style: styles.hint,
							title: market.errors
								.map((e) => `${shortSourceName(e.source)}：${String(e.message ?? "")}`)
								.join("\n") },
							`部分来源不可用：${market.errors.map((e) => {
								const label = shortSourceName(e.source);
								const reason = clipReason(e.message);
								// A source that failed but still answered from its last
								// walk is behind; one that answered nothing is missing.
								// Those are different facts and the words say which.
								const kind = e.stale ? "旧数据" : "不可用";
								return reason ? `${label}（${kind}：${reason}）` : `${label}（${kind}）`;
							}).join("、")}`)
						: null,
                    starNote && !statsBusy ? createElement("div", { key:"star", hidden:!catalogDetailsOpen, role:"status", style:styles.hint }, starNote) : null,
					// The host reports which repo lookups failed; those repos have an
					// empty media entry, so without this line "加载失败" would read as
					// "这个仓库没有配图". The retry asks the host again regardless of
					// its TTLs.
					mediaFailures.length
						? createElement("div", { key: "mediafail", hidden:!catalogDetailsOpen, style: styles.hint }, [
							`${mediaFailures.length} 个仓库的配图加载失败（${mediaFailures.map((e) => e.repo).join("、")}）。`,
							createElement("button", {
								key: "retry", type: "button", className: "omkt-btn omkt-btn-outline",
								style: { ...styles.outlineBtn, marginLeft: 8, padding: "2px 8px", fontSize: 12 },
								disabled: marketBusy,
								onClick: () => enrichMedia(mediaFailures.map(row => ({ repository: `https://github.com/${row.repo}` })), true),
							}, "重试"),
						])
						: null,
					pageItems && pageItems.length === 0 && !marketBusy
						? createElement("div", { key: "none", style: styles.message },
							favOnly ? "当前筛选下没有收藏的条目。" : "没有匹配的 MCP。")
						: null,
					pageItems && pageItems.length
						// Everything above this box is pinned chrome; from here
						// down the cards scroll on their own, so dragging the
						// wall never moves the search box or the 分类 row.
						? createElement("div", { key: "scroll", "data-omkt": "scroller", style: styles.marketScroll },
							// The column count belongs to THIS box, not to the window:
							// the settings pane is a slice of a browser window, so a
							// viewport media query would ask for three columns in a
							// 700px pane on a 1600px screen. The wrapper is the
							// container the sheet's @container rules measure.
							createElement("div", { key: "gridwrap", style: styles.gridHost },
                        [safePage===0 && picks.length>0 && mcpControls.layout==="grid"
                            ? createElement(Recommendations,{key:"highlights",rows:picks,render:(item,i,reason)=>marketCard(item,i,true,reason)}) : null,
                            createElement("div", { key:"grid", className:"omkt-grid", "data-layout":mcpControls.layout, style:styles.cardColumns },
                                pageItems.map((item,i)=>marketCard(item,i))) ]))

						: null,

                    sortedItems && !market.firstScreen ? createElement(PageFooter, { key: "pager", page: safePage, pageCount, pageSize, marketplace:true,
                        onPage: setMarketPage, onPageSize: value => { setPageSize(value); setMarketPage(0); }, note: "共 "+compactCount(sortedItems.length)+" 项",info: (marketAt ? `列表读取于 ${marketAt}${market?.cached ? "（缓存）" : ""}${market?.notModified > 0 ? ` · ${market.notModified} 源未变` : ""}` : "目录结果"),
                    }) : null,

				]) : null,

				// The detail overlay is a sibling of the page content, not a child
				// of the market tab, so it survives a tab switch and closes cleanly.
				detail
					? createElement(MarketDetail, {
							// Keyed by the entry, not by "the detail panel": the panel
							// holds per-entry state (the copy button's verdict), and a
							// second entry opened in the same slot must not inherit it.
							key: `detail:${detail.source}:${detail.id ?? detail.title}`,
							item: marketItems?.find(item => itemKeyOf(item) === itemKeyOf(detail)) ?? detail, stats: repoStats, media: repoMedia, busy,
                    server:managementFor(detail), management:managementOf(detail),
                    configure:managementFor(detail)?.config || managementFor(detail)?.channel==="cli-json" ? ()=>doConfigure(managementFor(detail)) : null,
							installing: installingKey === itemKeyOf(detail),
							mediaFailed: mediaFailures.some((e) => e.repo === repoKeyOf(detail)),
							onRetryMedia: () => enrichMedia([detail], true),
							onClose: () => setDetail(null),
							onInstall: doInstall,
							onToggleFavorite: doToggleFavorite,
						})
					: null,

				// The confirmation sits beside the drawer, not inside it: a removal
				createElement(SkillRemoveDialog, {
					key: `remove:` + String(skillRemove?.id ?? skillRemove?.name ?? ''),
					skill: skillRemove,
					rootLabel: skillRemove ? rootLabelOf(skills, skillRemove.root) : '',
					busy: skillRemoving,
					onCancel: () => setSkillRemove(null),
					onConfirm: () => { confirmRemoveSkill().catch(() => {}); },
				}),

				// The config sheet is a sibling for the same reason the detail
				// panel is: it must outlive a tab switch and close on its own.
				configTarget
					? createElement(ConfigDialog, {
						key: `config:${rowKey(configTarget)}`,
						server: configTarget,
						onClose: () => setConfigTarget(null),
						onSaved: afterConfigure,
					})
					: null,




				// One skill, opened from its card. Keyed by the skill's id so two
				// cards opened in a row cannot inherit each other's state.
				skillTarget
					? createElement(SkillDrawer, {
						key: `skill:${skillTarget.id ?? skillTarget.name}`,
						skill: skillTarget,
						rootLabel: rootLabelOf(skills, skillTarget.root),
						onClose: () => setSkillTarget(null),
						onReveal: doRevealSkill,
						onRemove: setSkillRemove,
					})
					: null,




				// Fixed, and only while there is something to scroll back from.
				showTop
					? createElement("button", {
						key: "top", type: "button", className: "omkt-btn", style: styles.toTop,
						title: "回到顶部", "aria-label": "回到顶部", onClick: backToTop,
					}, "↑")
					: null,
			]);
		}

		/**
		 * Register this page as its own entry in the left rail.
		 *
		 * Two registrations make one arrival, and they share a single string:
		 * `sidebar.panellist` is a root-scope LIST whose `id` the sidebar turns
		 * into a labelled icon row, and the root-scope KEYED `main` slot is what
		 * the centre column renders once that row is selected — keyed, in this
		 * case, by the same id. Both slots are declared by packages this bundle
		 * lists in `dsh.client.inject` (`dsh-client-ui-sidebar` and
		 * `dsh-client-ui-layout`): a slot whose owner is not injected cannot be
		 * addressed, and `slots.inject` would then simply never fire.
		 */
		/**
		 * `react.Component` is always there in the shell, but this bundle is also
		 * loaded by the repo's headless probes (tools/*.mjs) through a shim that
		 * carries only the hooks. `class X extends undefined` throws while the
		 * factory is being evaluated — before any of this file runs — so a partial
		 * React must degrade to a base class here instead of taking the whole
		 * bundle down. The guard simply never fires in the app.
		 */
		const BoundaryBase = typeof react.Component === "function"
			? react.Component
			: class {
				constructor(props) { this.props = props; this.state = {}; }
				setState(next) {
					this.state = { ...this.state, ...(typeof next === "function" ? next(this.state) : next) };
				}
				render() { return null; }
			};

		/**
		 * The page has no error boundary of its own: one throw inside a row
		 * renderer unmounts the whole section, and what the user sees is a blank
		 * page — that is exactly what 「装完就白屏」 was. A single unexpected
		 * field (an install response whose shape differs from the list shape, a
		 * catalogue item missing an array) must degrade to an inline message, not
		 * to nothing at all.
		 */
		class Boundary extends BoundaryBase {
			constructor(props) {
				super(props);
				this.state = { error: null };
			}
			static getDerivedStateFromError(error) {
				return { error };
			}
			componentDidCatch(error, info) {
				try { console.error("[overall-mcp] panel crashed", error, info); } catch { /* ignore */ }
			}
			render() {
				if (!this.state.error) return this.props.children ?? null;
				const retry = () => this.setState({ error: null });
				const rescan = async () => {
					try { await api("/scan", { method: "POST" }); retry(); }
					catch (error) { this.setState({ error }); }
				};
				return createElement("div", { style: { padding: 20, display: "grid", gap: 10 } }, [
					createElement("strong", { key: "t" }, "全局 MCP & Skill 面板渲染失败"),
					createElement("div", { key: "e", style: { color: T.red, fontSize: 13 } },
						String(this.state.error?.message ?? this.state.error)),
					createElement("div", { key: "h", style: { fontSize: 12, opacity: 0.7 } },
						"后端仍然可用：对话里可以直接调用 overall_mcp_list / overall_mcp_scan。"),
					createElement("div", { key: "a", style: { display: "flex", gap: 8 } }, [
						createElement("button", { key: "retry", type: "button", onClick: retry }, "重试渲染"),
						createElement("button", { key: "scan", type: "button", onClick: rescan }, "重新扫描宿主机"),
					]),
				]);
			}
		}

		/** Registered page component: the guarded section. */
		function Container(props) {
			return createElement(Boundary, null, createElement(Section, props));
		}

		function apply(ctx) {
			// Kept for link handling only (see `openExternal`): the registration
			// below needs `ctx.slots`, and a link click much later needs the two
			// Sidebar services, read lazily so their absence is a fallback.
			hostCtx = ctx;
			ctx.slots.inject("sidebar.panellist", () => {
				const off = ctx.slots.register({
					name: "sidebar.panellist",
					id: PANEL_ID,
					// The plugin page is 0 and the task manager is 10, so 5 puts
					// this entry directly below 插件 — which is where a plugin's
					// own page belongs — instead of at the end of the rail.
					order: 5,
					// A plain string on purpose: this bundle ships no locale
					// namespace, and a label resolved through a namespace we do
					// not own would render as its key.
					// The same name as the page head — the rail used to say only "全局 MCP",
					// so the entry and the page it opens disagreed.
					label: "全局 MCP & Skill",
				}, PanelGlyph);
				return typeof off === "function" ? off : () => {};
			});
			ctx.slots.inject("main", () => {
				const off = ctx.slots.register({ name: "main", key: PANEL_ID }, Container);
				return typeof off === "function" ? off : () => {};
			});
		}

		exports.apply = apply;
		exports.inject = ["slots"];
		// Exposed for the render probes under tools/ only: the detail panel once
		// shipped with labels and no values, the card once shipped its front-door
		// link inside a <button> (click raced the navigation), and the sub-line's
		// fallback for a host without /status is a branch no render can reach
		// once the route answers. No test that avoids real rendering could catch
		// the first two, and none that renders once can catch the third.
		exports.__test = {
			rankWithinSources, rankRecommendations, topicsFor, MarketDetail, MarketCard, DetailRow, LinkChip, PanelGlyph, subLineText, styles,
            SkillCard, SkillPanel, SkillMarket, skillSourceErrorMessage, CallsPanel, CallCard, callMetrics, callStatus, ensureStyles,
			// The config sheet leaves the page only through a click, so no probe
			// that renders the section can reach it; rendering it directly is the
			// only way to catch a throw that happens before the first paint.
			ConfigDialog,
			// The three-bag routing, so a probe can prove a declared `config` key is
			// not silently written to `env`.
			splitValues,
			// What the save button refuses to submit, and what the CLI will receive:
			// both are pure functions over (fields, values, custom).
			requiredStillMissing, previewCliConfig,
			// A row's 检查 button and its verdict line exist only on a row, so
			// tools/render-server-health.mjs renders ServerRow directly with the
			// three shapes the host sends (never checked / healthy / no tools).
			ServerRow,
			// A verdict belongs to the page session that asked for it, not to the
			// row: the filter that enforces that is worth a probe of its own.
			keepSessionHealth, checkedThisSession, healthLine,
			// 用途说明换语言是纯映射，探针能直接喂它三行（服务器散文 / 本插件生成的
			// 工具行 / 命令）来证明只有该动的那一行动了。
			localizeRows, aboutKey, pageLanguage,
			version: CLIENT_VERSION, bundleName: BUNDLE_NAME, panelId: PANEL_ID,
		};
		// Section is exported for tools/render-market-tab.mjs: the market tab's
		// chrome (stat line, filters, masonry wrapper, favourite wiring) exists
		// nowhere else, and a wrong state name or prop only throws at render.
		exports.Section = Section;
		return module.exports;
	},
});
