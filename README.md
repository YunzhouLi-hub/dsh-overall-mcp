<p align="center">
 <img src="https://raw.githubusercontent.com/YunzhouLi-hub/dsh-overall-mcp/main/docs/images/icon.png" width="112" height="112" alt="Overall MCP & Skill icon">
</p>

<h1 align="center">全局 MCP &amp; Skill</h1>

<p align="center"><a href="README.zh-CN.md">中文</a> | English</p>

<p align="center">
 <a href="CHANGELOG.md"><img src="https://img.shields.io/badge/version-1.7.1-4d6bfe" alt="version 1.7.1"></a>
 <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-4d6bfe" alt="license MIT"></a>
 <img src="https://img.shields.io/badge/node-%5E22.19%20%7C%7C%20%3E%3D24-4d6bfe" alt="node ^22.19 || >=24">
</p>

**Manage MCP servers and Skills in DeepSeek Harness: discover local capabilities, install from several marketplaces, and inspect actual usage.** Open **全局 MCP & Skill** below Plugins in the sidebar.


Validated compatibility target: **DSH 0.2.2-rc.5 / 0.3.0-rc.4 / 0.3.0-rc.5 / 0.4.0-rc.1**. Call and action-log persistence failures are reported separately from tool outcomes; unsaved entries can be retried. Malformed API responses are shown as errors instead of empty lists.

## Features

| View | What it provides |
|---|---|
| **MCP · Registered** | Scan host MCP configurations, inspect connections, enable, disable, configure, check, or remove servers. Filter and group by source, with source-wide bulk actions. |
| **MCP · Market** | Search, categorize, bookmark, and install deduplicated entries from the official Registry, Docker MCP, GitHub MCP, Awesome Remote, and Awesome List. |
| **Skill · Registered** | Read `$DSH_HOME/skills`, `~/.agents/skills`, `~/.claude/skills`, and `~/.codex/skills`. Inspect descriptions, origins, files, and directories, with search, sorting, and an alphabet index. |
| **Skill · Market** | Browse ClawHub, Anthropic official skills, SkillHub, and GitHub. Use a local index, categories, source filters, popularity ranking, and installation. |
| **MCP · Calls** | Inspect tool requests, responses, outcomes, latency, and connection failures over the last hour, 24 hours, or 7 days. |
| **Skill · Calls** | Inspect tool loads and slash-command references, filter events, fold repeated references, and page through results. References count with their actual multiplicity; latency averages only measured tool loads. |

Both Registered lists default to 20 entries and offer **20 / 50 / 100** per page. MCP and Skill share one navigation row and preserve the selected view type when switching.

Registered Skills can be sorted by use count or last used. Both use retained local records from the past seven days, including successful loads and slash references. Skills with the same name share usage stats, and skills without records sort last.

In the Skill market and Registered list, click a skill name to open its source page when one is available. **查看** still opens the local skill details.

Both markets offer card and list views. Recommendations use local preferences and usage history. Cycling through recommendations keeps the results below in place. Skill cards and details show the skill's own icon when available and can use the publisher's GitHub avatar otherwise.

### Counters and ranking

- Smithery retired its API, CLI, and hosted endpoints. Open MCP → Market → 管理来源 → [Smithery](https://www.smithery.ai/) to look up the provider. Replace flagged connections with the provider’s own MCP URL or start command. Existing configurations are preserved.
- Both markets show the local catalog first and refresh expired entries in the background. If a source fails, you can inspect the error and refresh immediately to retry.
- Stars and download counts can refresh. Opening or paging measures supported counters for the visible items, with a five-minute cache for successful measurements. Manual refresh bypasses that cache.
- Rate limits, network failures, or missing fields retain earlier values with a visible error and measurement time. Old values are not presented as a successful refresh.
- Skills default to popularity order. SkillHub downloads and Stars receive a **30%** ranking weight, and displayed counters retain their original values. While browsing all sources without a search term, SkillHub entries start at rank **21**. If fewer than 20 other-source entries qualify, use the SkillHub source filter to see those items. Keyword searches include matching skills from every selected source.
- The GitHub source bundles Superpowers and published skills from OpenAI, Vercel, Notion, n8n, Expo, Chrome DevTools, Supabase, Stripe, Gemini, and Hugging Face. Search by repository or skill name, including with an existing index. Each entry links to its upstream skill directory and installs that directory. Refer to the upstream repository for collection setup.
- Global popularity uses the local index plus measured updates. It does not claim that every marketplace entry is refreshed simultaneously.
- The Calls rail includes only resources with actual events **inside the selected time window**. Names, counts, and scope labels agree. Export covers the current filtered results within the host's retained records.

## Screenshots

These images render the current `client/client.js` in the real React runtime using fixed example data. They do not contain personal sessions or live marketplace measurements.

### MCP · Registered

Connection state, source, and actions share a compact list; details open on demand, with page-size controls below.

![MCP Registered: shared navigation, connection state, source filters, server actions, and pagination](https://raw.githubusercontent.com/YunzhouLi-hub/dsh-overall-mcp/main/docs/images/registered.png)

### MCP · Market

![MCP Market: search, category and source filters, recommendations, and three columns of connector cards](https://raw.githubusercontent.com/YunzhouLi-hub/dsh-overall-mcp/main/docs/images/market.png)

### MCP · Detail

![Connector detail: purpose, configuration, installation command, and source information](https://raw.githubusercontent.com/YunzhouLi-hub/dsh-overall-mcp/main/docs/images/detail.png)

### Skill · Registered

![Skill Registered: names, descriptions, origins, file information, alphabet navigation, and paging](https://raw.githubusercontent.com/YunzhouLi-hub/dsh-overall-mcp/main/docs/images/skill.png)

### Skill · Market

![Skill Market: multiple sources, popularity sorting, recommendations, and installation](https://raw.githubusercontent.com/YunzhouLi-hub/dsh-overall-mcp/main/docs/images/skillmarket.png)

### MCP · Calls

![MCP Calls: time window, resources active in that window, failure state, and request-response details](https://raw.githubusercontent.com/YunzhouLi-hub/dsh-overall-mcp/main/docs/images/calls.png)

### Skill · Calls

![Skill Calls: tool loads and command references, actual trigger counts, folding controls, and pagination](https://raw.githubusercontent.com/YunzhouLi-hub/dsh-overall-mcp/main/docs/images/skill-calls.png)

## Install and update

Requires **Node.js `^22.19.0 || >=24.0.0`** and DeepSeek Harness.

```sh
dsh plugin --profile desktop add "github:YunzhouLi-hub/dsh-overall-mcp#main"
```

Install or upgrade the complete GitHub package with DSH (use the desired commit after `#` for a reproducible install), then fully quit and reopen DSH. Do not copy selected files into a managed profile’s `node_modules`; DSH can restore files from its lockfile during later updates. For local development, use a separate profile.

Quit DSH before running the command. Use your profile name in place of `desktop` if needed. The panel supports in-app updates for npm, official GitHub commits, and official release archives when the host supports them. DSH's plugin manager installs the official release archive and checks the target version. Release notes remain separately accessible.

Use the MCP and Skill pages to check their respective installed items. Skill checks inspect each market installation and explain missing receipts. GitHub Skill installs record the exact downloaded commit. Manual plugin checks skip the cache.

DSH checks stable releases every 30 minutes and retries after five minutes on failure. The updater retains verified notifications and checks the Ed25519 signature, size and SHA-256 digest before installation. GitHub Releases, npm and its mirror can carry the signed manifest. Set `DSH_OVERALL_MCP_UPDATE_CDN` to an HTTPS directory serving the same manifest and archive to add a CDN. Keep the local archive referenced by your DSH profile.

Installation requires confirmation by default. Set `DSH_OVERALL_MCP_AUTO_INSTALL=1` before starting DSH to install newly verified releases during scheduled checks. DSH may reload the plugin immediately or request a restart.

**The host loads Skills when a session starts.** After adding or removing a Skill, restart DSH and use a new session. Discovery does not mean a running session has loaded it; Skills have no enable switch.

Use 查看技能 on a GitHub repository to select a directory containing SKILL.md. Installation uses the commit shown in the picker. Interrupted refreshes retain indexed entries. The local backup is skills-index.json.bak.

### Batch installation, updates and rollback

The registered Skill list groups copies by marketplace identity or local name and description. Select a source to see every installation there. Use 查看重复项 to review copies, which can have different files. Use 批量移除 to move selected directories on the current page to the recovery folder. Other tools sharing these directories are affected.

Open 回收站 to filter removed installations, review their paths and restore one or more copies. Changed contents, occupied paths and duplicate marketplace identities block restoration. Review links, special files and directories over 10,000 files or 128 MiB manually. Restart DSH after changes.

Choose 插件操作 → 存储与缓存 → 清除市场缓存 to clear local MCP and Skill catalogs while keeping collected indexes and backups. Other windows reload the catalogs when they regain focus.

Open 插件操作 → 存储与缓存 to review index, backup, rollback and trash sizes. 释放内存缓存 releases cached listings and the in-memory Skill index while preserving files and rate limits. Index collection rotates one backup and keeps it when resuming. For legacy timestamped Skill index backups older than 30 days, select files and review 清理所选 before confirming permanent deletion within five minutes. The newest copy stays protected.

Choose a destination in the Skill market. Use 批量安装 to select items from the current page or 查看技能 to select multiple directories from a GitHub repository. Check the destination and sources before confirming. Stopping a batch finishes the current item and skips remaining work.

Use 检查 Skill 更新 to review installed copies, skipped items and their reasons. GitHub and Anthropic updates verify the selected directory revision. ClawHub updates pin the publisher and version. SkillHub downloads are slug-only, so review those changes at the source.

Updates replace the entire directory including local edits. Changes made after inspection require a new check. Each replacement retains the displaced directory in a sibling `.overall-mcp-backup-<id>` folder. The result shows the backup path. Use 回滚 Skill to restore the previous installation. Run the check again after a restart or after 30 minutes.

## Local index and network access

Once collected, a Skill index supports local search, categories, sorting, and paging. **Installation still downloads files, and counter refresh still contacts providers.** Refreshing a page does not crawl the entire market. Use source management to collect the full index again when needed.

The index records received rows, source cursors, sample/full modes, and incomplete coverage. It is a cache, not a live mirror. An October 2026 collection measured 214,747 rows, including 205,037 from SkillHub; those are historical measurements, not today's marketplace totals.

GitHub authentication is optional. Detect an existing `gh` login or configure a Token in GitHub access settings for a larger allowance. GitHub's response determines the actual quota and reset time. Source failures show a Chinese explanation with expandable original diagnostics.

## Data and directories

Plugin data lives in `$DSH_HOME/overall-mcp/`, defaulting to `~/.dsh/overall-mcp/` when `DSH_HOME` is unset.

| File or directory | Contents |
|---|---|
| `registry.json` | Registered servers, origins, and configuration. |
| `market-mcp.json`, `market-skill.json` | Local snapshots of the MCP and Skill markets. |
| `catalog-cache.json` | Cached MCP catalogs. |
| `skills-index.json` | Skill index, source cursors, and coverage notes. |
| `github-auth.json` | Locally saved GitHub credentials, never returned to the panel in plain text. |
| `calls.jsonl` | Bounded call records; reference folding happens on read without rewriting event timestamps. |
| `ui-prefs.json` | View preferences such as the reference-folding window. |
| `events.ndjson` | Operation and source-request diagnostics. |
| `skills-trash/` | Recovery directory for removed Skills. |

The plugin reads existing host MCP configurations without rewriting those files. New Skills default to `$DSH_HOME/skills/<name>/`, with the exact path shown after installation. Removing a Skill moves it into the plugin's recovery directory.

## Development and verification

GitHub main contains the runtime, documentation, screenshots, and offline checks for the published build. Its workflow verifies package integrity and selected Skill, update, and UI flows. Run the full suite from the development checkout with `npm run verify:ci` and the live catalog probes separately with `npm run test:catalog-live`. See [CHANGELOG.md](CHANGELOG.md) for changes.

## License

[MIT](LICENSE). Marketplace entries and their contents retain their respective licenses.
