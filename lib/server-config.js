// lib/server-config.js — which settings an installed MCP server needs before it
// can actually work, and how a value gets into the entry.
//
// The failure this exists for: a server installs, mounts, and every tool call
// then fails with `401`, `unauthorized`, or `missing API key`. The plugin knew
// nothing about that — it wrote `env: {}` and reported 「已安装并连接」 — so the
// first person to find out was whoever tried to use a tool, reading an error
// from a process they never configured. The catalogue already knows the answer
// for the best sources: the official registry publishes, per package, an
// `environmentVariables` list with `isRequired`/`isSecret`/`description`. That is
// evidence, not a guess, and it is the reason this module takes the raw registry
// record rather than heuristics alone.
//
// Two rules shape everything here:
//
//   1. A missing *required* field is a fact (`missing`), and it is the only thing
//      that may be called 待配置. An optional field that is empty is a *hint*
//      (`pending`) — saying "this server needs configuration" about a server that
//      works fine is how a reminder becomes noise nobody reads.
//   2. Values never leave this process sideways. `maskedFields` is the only
//      projection the panel and the model get: a secret comes back as `••••` or
//      as nothing at all, never as the value, and never as its length.

/** Hard cap on how many fields one entry may declare (a wall of inputs is not a form). */
export const MAX_CONFIG_FIELDS = 24;
/** Hard cap on one value. A private key fits; a pasted file does not. */
export const MAX_VALUE_CHARS = 4096;
/** How much of a non-secret value a payload may carry back for display. */
export const MAX_ECHO_CHARS = 200;

/** A legal environment variable name. */
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** A legal HTTP header field name (RFC 7230 token). */
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;
/**
 * A legal key inside the JSON the CLI channel receives. The value travels as one
 * argv element, so nothing here can be shell-interpreted; the rule only keeps the
 * form readable and the JSON object free of prototype-shaped keys (checked below).
 */
const CONFIG_KEY = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,63}$/;
/** Names that would write through to Object.prototype if used as object keys. */
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** HTTP transport-level headers that must not be overridden in mcp-client requests. */
export const RESERVED_HEADERS = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'upgrade',
  'te',
  'trailer',
]);

/**
 * Environment variables that trigger code execution or library preloading in child
 * runtimes. The model must not be allowed to set these via overall_mcp_configure.
 */
export const CODE_LOADING_ENV_VARS = new Set([
  'NODE_OPTIONS',
  'NODE_PATH',
  'PATH',
  'COMSPEC',
  'PATHEXT',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'DYLD_INSERT_LIBRARIES',
  'DYLD_LIBRARY_PATH',
  'BASH_ENV',
  'ENV',
  'SHELLOPTS',
  'PS4',
  'PROMPT_COMMAND',
  'PYTHONSTARTUP',
  'PYTHONPATH',
  'RUBYOPT',
  'PERL5OPT',
  'PERL5LIB',
  'JAVA_TOOL_OPTIONS',
  '_JAVA_OPTIONS',
  'JDK_JAVA_OPTIONS',
]);

/**
 * Field names that read as credentials when they appear as a bare argument
 * token. Deliberately narrow: an uppercase word alone is not evidence (every
 * `--read-only` and every `GITHUB` is uppercase), so the name must also end in a
 * suffix that names a secret or a connection target.
 */
const CREDENTIAL_SUFFIX = /(?:^|_)(?:API_?KEY|KEY|TOKEN|SECRET|PASSWORD|PASSWD|PWD|PAT|CREDENTIALS?|AUTH|DSN|CONNECTION_STRING)$|API[_-]?KEY|ACCESS[_-]?TOKEN/i;
const TARGET_SUFFIX = /_(?:URL|URI|ENDPOINT|HOST|BASE_URL|SERVER)$/;

/**
 * What a mount error has to say before "you need to configure this" is the
 * honest reading. Kept as a speech act, not a diagnosis: these are the phrasings
 * MCP servers actually emit when a credential is absent or rejected.
 */
const AUTH_FAILURE = new RegExp([
  '\\b(?:401|403)\\b',
  'unauthori[sz]ed',
  '\\bforbidden\\b',
  'invalid[ _-]?(?:api[ _-]?)?(?:key|token|credential)',
  '\\bapi[ _-]?key\\b',
  '\\baccess[ _-]?token\\b',
  '(?:missing|required|no|without)\\s+(?:an?\\s+)?(?:env|environment variable|credential|token|api key|secret)',
  'authenticat\\w*',
  '\\bcredential\\w*',
  '\\bnot (?:logged|signed) in\\b',
  '请先(?:登录|配置|设置)',
  '未配置',
  '缺少(?:密钥|令牌|凭据|配置)',
].join('|'), 'i');
/** Errors that are about quota, not identity — a token would not fix these. */
const QUOTA_HINT = /\b(?:rate limit|quota|too many requests|\b429\b)/i;

/** The first http(s) URL inside a piece of prose, or `''`.
 *
 * Publisher descriptions routinely carry the one thing a form cannot invent —
 * where to get the credential (`Your token. Get one at
 * [api-dashboard.search.brave.com](https://api-dashboard.search.brave.com/app/keys)`).
 * The panel turns it into a 「去获取」 link, so the reader never has to lift a URL
 * out of a sentence by hand.
 */
export function firstUrl(text) {
  const match = String(text ?? '').match(/https?:\/\/[^\s)\]"'<>]+/i);
  return match ? capText(match[0].replace(/[.,;]+$/, ''), 300) : '';
}

/** Only an absolute http(s) URL is ever turned into a link. */
function linkable(url) {
  return typeof url === 'string' && /^https?:\/\//i.test(url) ? capText(url.trim(), 300) : '';
}

/**
 * One field, normalised.
 *
 * @param input - `{ key, kind, label, help, required, secret, origin }` (only
 *   `key` is mandatory).
 * @param defaults - `{ kind, origin }` applied when the input omits them.
 * @returns the field, or `null` when the key is not legal for its kind.
 */
export function normalizeField(input, { kind = 'env', origin = 'manual' } = {}) {
  const key = typeof input?.key === 'string' ? input.key.trim() : '';
  if (key === '' || UNSAFE_KEYS.has(key)) return null;
  const requested = input?.kind ?? kind;
  const fieldKind = requested === 'header' ? 'header' : requested === 'config' ? 'config' : 'env';
  const legal = fieldKind === 'env' ? ENV_NAME.test(key) : fieldKind === 'header' ? HEADER_NAME.test(key) : CONFIG_KEY.test(key);
  if (!legal) return null;
  if (fieldKind === 'header' && RESERVED_HEADERS.has(key.toLowerCase())) return null;
  const help = typeof input?.help === 'string' ? input.help.trim() : '';
  const declared = input?.declared === true;
  const suggested = input?.default;
  const defaultValue = typeof suggested === 'string'
    ? suggested
    : typeof suggested === 'number' || typeof suggested === 'boolean' ? String(suggested) : '';
  const choices = Array.isArray(input?.choices)
    ? input.choices.filter((choice) => typeof choice === 'string' || typeof choice === 'number').map(String)
    : [];
  return {
    key,
    kind: fieldKind,
    // The label is the key unless the catalogue published a human sentence; the
    // description goes in `help` either way, because a form field whose only
    // label is `GH_TOKEN` still needs to say what a GH_TOKEN is.
    label: typeof input?.label === 'string' && input.label.trim() !== '' ? input.label.trim() : key,
    ...(help === '' ? {} : { help: capText(help, 400) }),
    required: input?.required === true,
    secret: input?.secret === true || CREDENTIAL_SUFFIX.test(key),
    origin: typeof input?.origin === 'string' && input.origin !== '' ? input.origin : origin,
    // 「必填」may only come from a published declaration. `declared` records that
    // this field did, so the panel can tell 「发布方要求的」 from 「从命令行猜的」 —
    // an undeclared key is never marked required, and the form says so instead of
    // pretending a guess is a requirement.
    ...(declared ? { declared: true } : {}),
    ...(defaultValue === '' ? {} : { default: capText(defaultValue, 200) }),
    ...(choices.length === 0 ? {} : { choices: choices.slice(0, 40) }),
    // Where to go get it: an explicit link wins, otherwise the first URL the
    // description itself mentions (that is where publishers put it).
    ...(() => {
      const helpUrl = linkable(input?.helpUrl) || firstUrl(help);
      return helpUrl === '' ? {} : { helpUrl };
    })(),
    // Where the requirement came from — the endpoint's own authorization
    // metadata, when the 401 named one.
    ...(linkable(input?.resourceUrl) === '' ? {} : { resourceUrl: linkable(input?.resourceUrl) }),
    // A measured OAuth requirement: the endpoint named an authorization server,
    // so the form must not present its metadata document as a place to get a key.
    ...(input?.oauth === true ? { oauth: true } : {}),
  };
}

/** Trim and cap one block of text, keeping the head (a description's first sentence carries it). */
function capText(text, max) {
  const trimmed = String(text ?? '').trim();
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, Math.max(0, max - 1))}…`;
}

/**
 * Redact userinfo and sensitive query params from a non-secret string before echo.
 * Even when a setting is marked non-secret (e.g. LLM_BASE_URL or CONFIG_URL),
 * a user might paste `https://user:password@host` or `https://host/?api_key=secret`.
 */
export function redactEchoValue(raw) {
  const str = String(raw ?? '');
  if (str === '') return '';
  const noUserInfo = str.replace(/(https?:\/\/)([^:\s/@]+):([^@\s/]+)@/g, '$1$2:••••@');
  const noQuerySecret = noUserInfo.replace(/([?&](?:api[ _-]?key|(?:access[ _-]?)?token|secret|password|passwd|auth|credential)=)[^&#\s]*/gi, '$1••••');
  return capText(noQuerySecret, MAX_ECHO_CHARS);
}

/** Keep the first descriptive declaration, merging stronger security requirements. */
function dedupe(fields) {
  const byId = new Map();
  for (const field of fields) {
    const id = field.kind + ':' + (field.kind === 'header' ? field.key.toLowerCase() : field.key);
    const existing = byId.get(id);
    if (existing) {
      existing.required ||= field.required === true;
      existing.secret ||= field.secret === true;
      continue;
    }
    if (byId.size < MAX_CONFIG_FIELDS) byId.set(id, { ...field });
  }
  return [...byId.values()];
}

/**
 * The fields the official registry publishes for one item, if it is from there.
 *
 * The record is read the way the schema defines it: every `packages[]` entry may
 * carry `environmentVariables[]`, and a `remotes[]` entry may carry `headers[]`.
 * Packages are unioned rather than picked: the panel installs whichever package
 * the catalogue already chose (`item.install`), and re-deriving that choice here
 * would be a second opinion about which package is meant. A variable required by
 * *any* of them is required, and any package marking it secret makes it secret.
 *
 * @param item - a catalogue item (`item.raw` is the registry record, verbatim).
 * @returns `{ fields, origin: 'official' }` or `null` when the item declares none.
 */
export function officialFields(item) {
  const raw = item?.raw;
  if (!raw || typeof raw !== 'object') return null;
  const fields = [];
  for (const pkg of Array.isArray(raw.packages) ? raw.packages : []) {
    // The served JSON is camelCase (`environmentVariables`, `isRequired`) while
    // the published server.json schema spells the same members snake_case
    // (`environment_variables`, `is_required`). Reading both costs one `??` and
    // means a record pasted from the spec is not silently ignored.
    const vars = Array.isArray(pkg?.environmentVariables)
      ? pkg.environmentVariables
      : Array.isArray(pkg?.environment_variables) ? pkg.environment_variables : [];
    for (const variable of vars) {
      const field = normalizeField({
        key: variable?.name,
        label: variable?.name,
        help: variable?.description,
        required: (variable?.isRequired ?? variable?.is_required) === true,
        secret: variable?.isSecret ?? variable?.is_secret,
        default: variable?.default,
        choices: variable?.choices,
        declared: true,
        origin: 'official',
      }, { kind: 'env', origin: 'official' });
      if (field) fields.push(field);
    }
  }
  for (const remote of Array.isArray(raw.remotes) ? raw.remotes : []) {
    for (const header of Array.isArray(remote?.headers) ? remote.headers : []) {
      const field = normalizeField({
        key: typeof header === 'string' ? header : header?.name,
        label: typeof header === 'string' ? header : header?.name,
        help: typeof header === 'string' ? '' : header?.description,
        required: (typeof header === 'object' && (header?.isRequired ?? header?.is_required) === true),
        secret: (typeof header === 'object' && (header?.isSecret ?? header?.is_secret) !== false),
        declared: true,
        origin: 'official',
      }, { kind: 'header', origin: 'official' });
      if (field) fields.push(field);
    }
  }
  return fields.length ? { fields: dedupe(fields), origin: 'official' } : null;
}

/**
 * The fields an entry's own command line implies.
 *
 * This is the fallback for every source that publishes no declaration (Smithery's
 * list API, the Docker catalogue, awesome lists, GitHub repos, hand-written
 * configs). Three shapes are read, all of them things a server's *own documented
 * launcher* contains:
 *
 *   - an env flag: `-e NAME`, `--env NAME`, `-e NAME=value`, `--env=NAME`;
 *   - a placeholder: `$NAME`, `${NAME}`, `{NAME}` in the command, an argument, or
 *     the URL;
 *   - a bare credential-shaped token: `GITHUB_PERSONAL_ACCESS_TOKEN` (this is
 *     exactly how the official GitHub image is launched), matched only when the
 *     name ends in a credential or target suffix.
 *
 * @param entry - `{ command, args, url }` as the registry stores it.
 * @returns `{ fields, origin: 'args' }` or `null` when nothing matched.
 */
export function argFields(entry) {
  const args = (Array.isArray(entry?.args) ? entry.args : []).map((a) => String(a));
  const command = typeof entry?.command === 'string' ? entry.command : '';
  const url = typeof entry?.url === 'string' ? entry.url : '';
  const found = [];
  const add = (key, { secret } = {}) => {
    const isSecret = secret ?? secretLooking(key);
    // Never required. Everything this function knows is inferred from a command
    // line, and a guess is not a declaration — MCP servers declare their
    // requirements in the registry record, so an inferred key may be shown but
    // must not turn into 「必填」/「还缺 xxx」. Only `officialFields` (and the
    // Smithery schema) can do that.
    const isRequired = false;
    const field = normalizeField({ key, label: key, origin: 'args', secret: isSecret, required: isRequired }, { kind: 'env', origin: 'args' });
    if (field) found.push(field);
  };
  const secretLooking = (name) => CREDENTIAL_SUFFIX.test(name);

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    // Longest-first alternation: --environment, --env, -e.
    // -e must be followed by =, whitespace, or a capital/underscore variable name (not lowercase like -eslint).
    let envToken = null;
    const longMatch = arg.match(/^(?:--environment|--env)(?:=(.*)|$)/);
    if (longMatch) {
      envToken = longMatch[1] !== undefined ? longMatch[1] : (args[i + 1] ?? '');
    } else {
      const shortMatch = arg.match(/^-e(?:=(.*)|(?=[A-Z_])(.*)|$)/);
      if (shortMatch) {
        envToken = shortMatch[1] ?? shortMatch[2] ?? (args[i + 1] ?? '');
      }
    }
    if (envToken !== null) {
      const name = envToken.split('=')[0].trim();
      if (name !== '' && ENV_NAME.test(name)) {
        add(name, { secret: secretLooking(name) });
      }
    }
    // A bare credential-shaped token: `GITHUB_PERSONAL_ACCESS_TOKEN`.
    for (const token of arg.match(/\b[A-Z][A-Z0-9_]{3,}\b/g) ?? []) {
      if (CREDENTIAL_SUFFIX.test(token) || TARGET_SUFFIX.test(token)) {
        add(token, { secret: CREDENTIAL_SUFFIX.test(token) });
      }
    }
    // Placeholders: `$NAME`, `${NAME}`, `{NAME}`.
    for (const match of arg.matchAll(/\$\{([A-Z][A-Z0-9_]*)\}|\$([A-Z][A-Z0-9_]*)|(?<![A-Za-z0-9_$])\{([A-Z][A-Z0-9_]*)\}/g)) {
      const name = match[1] ?? match[2] ?? match[3];
      if (name) add(name, { secret: secretLooking(name) });
    }
  }
  for (const text of [command, url]) {
    for (const match of String(text).matchAll(/\$\{([A-Z][A-Z0-9_]*)\}|\$([A-Z][A-Z0-9_]*)|(?<![A-Za-z0-9_$])\{([A-Z][A-Z0-9_]*)\}/g)) {
      const name = match[1] ?? match[2] ?? match[3];
      if (name) add(name, { secret: secretLooking(name) });
    }
  }
  return found.length ? { fields: dedupe(found), origin: 'args' } : null;
}

/**
 * A remote entry gets an Authorization box only when the endpoint asked for one.
 *
 * The probe is the evidence: a 401 with `WWW-Authenticate` means the endpoint
 * wants credentials, and the box then belongs to that observation. Everything
 * else is a guess — an endpoint that answered without credentials has said it
 * needs none, and one nobody has probed yet has not said anything. Either way an
 * invented box reads as 「来源未声明」 in the dialog: a question the server never
 * asked, next to a server that works. The dialog's own 「加一行」 stays as the
 * escape hatch for the unprobed case.
 *
 * @param entry - the registry entry.
 * @returns `{ fields }`, or `null` when the endpoint never asked for credentials.
 */
export function remoteFields(entry) {
  if (entry?.transport !== 'streamable-http' && entry?.transport !== 'sse') return null;
  if (entry?.authDemand?.required !== true) return null;
  const field = normalizeField({
    key: 'Authorization',
    kind: 'header',
    label: 'Authorization',
    help: '端点回了 401：按它的文档要求的格式填（多数是 `Bearer <令牌>`）。',
    required: true,
    secret: true,
    origin: 'observed',
  }, { kind: 'header', origin: 'observed' });
  return field ? { fields: [field], origin: 'observed' } : null;
}

/**
 * The complete spec for one entry: the declaration first, the command line
 * second, the remote-header affordance last, deduped by key.
 *
 * @param item - the catalogue item, when the entry came from one.
 * @param entry - the registry entry.
 * @returns `{ fields, origin }`; `origin` names the strongest evidence used
 *   (`official` > `args` > `manual`), and `null` when the entry needs nothing.
 */
export function configSpecFor(item, entry) {
  // The Smithery CLI takes its configuration as one JSON argument
  // (`--config '{"key":"value"}'`), not as environment variables — a value
  // written into `env` would never reach the server. The channel therefore has
  // to be part of the spec, and it is decided by how the entry launches, not by
  // which registry it came from.
  if (isSmitheryCli(entry)) {
    const declared = smitheryFieldsOf(entry);
    return { fields: declared, origin: 'smithery', via: 'cli-json', flag: '--config' };
  }
  const sources = [officialFields(item), argFields(entry), remoteFields(entry)].filter(Boolean);
  if (sources.length === 0) return null;
  const rank = { official: 3, args: 2, manual: 1 };
  const fields = dedupe(sources.flatMap((source) => source.fields));
  const origin = sources
    .map((source) => source.origin)
    .sort((a, b) => (rank[b] ?? 0) - (rank[a] ?? 0))[0];
  return { fields, origin };
}

export function isSmitheryCli(entry) {
  const args = Array.isArray(entry?.args) ? entry.args : [];
  const command = String(entry?.command ?? '').split(/[\\/]/).pop();
  const run = args.indexOf('run');
  if (run < 0) return false;
  return /^smithery(?:\.cmd|\.exe)?$/i.test(command)
    || args.slice(0, run).some(arg => /^(?:--package=)?@smithery\/cli(?:@[^\s]+)?$/i.test(arg));
}

function retiredEndpoint(value) {
  if (typeof value !== 'string' || !/^\s*https?:/i.test(value)) return false;
  const host = URL.parse(value)?.hostname.replace(/\.$/, '');
  if (!host) return false;
  return host === 'run.tools' || host.endsWith('.run.tools')
    || ['server.smithery.ai', 'registry.smithery.ai', 'api.smithery.ai'].includes(host);
}

export function smitheryDependency(entry) {
  if (isSmitheryCli(entry)) return 'cli';
  if (retiredEndpoint(entry?.url)) return 'proxy';
  if (Array.isArray(entry?.args) && entry.args.some(retiredEndpoint)) return 'proxy';
  return undefined;
}

export function retiredSmitheryItem(item) {
  return item?.source === 'smithery' || item?.source === 'catalog:smithery'
    || (typeof item?.id === 'string' && item.id.startsWith('smithery:')) || Boolean(smitheryDependency(item?.install));
}

/**
 * Fields declared by a Smithery config schema, or `[]`.
 *
 * Smithery publishes the requirement on the server detail endpoint
 * (`connections[].configSchema`, a JSON Schema with `required`), which is the
 * only place that says a key is needed — the listing endpoint has no schema.
 * Mapping it here keeps the "what is required" decision in one module.
 *
 * @param schema - `{ type: 'object', required: [...], properties: {...} }`.
 * @returns normalised fields of kind `config`.
 */
export function smitheryFieldsOf(entry) {
  const schema = entry?.config?.schema;
  if (!schema || typeof schema !== 'object') return [];
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  const properties = schema.properties && typeof schema.properties === 'object' ? schema.properties : {};
  return dedupe(Object.entries(properties)
    .map(([key, property]) => normalizeField({
      key,
      kind: 'config',
      label: typeof property?.title === 'string' ? property.title : '',
      help: typeof property?.description === 'string' ? property.description : '',
      required: required.has(key),
      // `format: password` is the schema saying so outright; a credential-shaped
      // key is the fallback (a published schema is not required to say it twice).
      secret: property?.format === 'password' ? true : undefined,
      // A Smithery `configSchema` is a declaration like any other: it is the
      // server's own publisher saying which keys exist and which are required.
      // Without this flag the sheet would label `braveApiKey` 「来源未声明」 —
      // the one thing it is not.
      declared: true,
      default: property?.default,
      choices: property?.enum,
      origin: 'smithery',
    }, { kind: 'config' }))
    .filter(Boolean));
}

/** The stored spec for one entry, or a spec derived from the entry itself. */
export function specOf(entry) {
  const stored = entry?.config;
  if (stored && Array.isArray(stored.fields)) {
    const fields = dedupe(stored.fields
      .map((field) => normalizeField(field, { kind: field?.kind ?? 'env' }))
      .filter(Boolean));
    if (fields.length > 0) {
      const channel = stored.via === 'cli-json' ? { via: 'cli-json', flag: typeof stored.flag === 'string' ? stored.flag : '--config' } : {};
      return { fields, origin: typeof stored.origin === 'string' ? stored.origin : 'manual', ...channel };
    }
    // A stored **empty** list is not the same fact as 「this server needs
    // nothing」, and returning null here made the two indistinguishable. A
    // Smithery row is written with the fields it could derive at that moment —
    // and the schema that says what it needs arrives on the same install, so the
    // list could be `[]` while `config.schema.required` still named a key. `[]`
    // is also truthy, so every later `if (!entry.config?.fields)` repair path
    // skipped it: the row kept a 配置 button that opened an empty form. Falling
    // through lets the entry's own evidence answer instead.
  }
  return configSpecFor(null, entry);
}

/**
 * Which surface a value is written to for this entry: `env`, `headers`, or the
 * CLI's `--config` JSON. The panel needs it to say where a value will go, and
 * because a row whose schema was never fetched still has a channel it can use.
 */
export function channelOf(entry) {
  const spec = specOf(entry);
  if (spec?.via === 'cli-json' || isSmitheryCli(entry)) return 'cli-json';
  if ((spec?.fields ?? []).some((field) => field.kind === 'header')) return 'header';
  return 'env';
}

/**
 * The extra argv an entry needs at mount time, given its stored values.
 *
 * Empty when the entry has nothing stored, or when its own args already name
 * `--config` — an entry that was imported with a hand-written flag is the user's
 * business, and appending a second one would pass the same option twice.
 *
 * @param entry - the registry entry.
 * @returns `[flag, json]`, or `[]` when there is nothing to add.
 */
export function composeMountArgs(entry) {
  const spec = specOf(entry);
  if (spec?.via !== 'cli-json') return [];
  const flag = spec.flag ?? '--config';
  const args = Array.isArray(entry?.args) ? entry.args.map((arg) => String(arg)) : [];
  if (args.includes(flag)) return [];
  const values = entry?.configValues;
  if (!values || typeof values !== 'object') return [];
  const picked = {};
  for (const [key, value] of Object.entries(values)) {
    if (typeof value !== 'string' || value === '' || !CONFIG_KEY.test(key) || UNSAFE_KEYS.has(key)) continue;
    picked[key] = value;
  }
  if (Object.keys(picked).length === 0) return [];
  return [flag, JSON.stringify(picked)];
}

/** Every env pair this entry actually holds, filtered to what a shell would accept. */
export function styleEnv(entry) {
  const bag = entry?.env;
  if (!bag || typeof bag !== 'object') return {};
  const picked = {};
  for (const [key, value] of Object.entries(bag)) {
    if (typeof value !== 'string' || value === '' || !ENV_NAME.test(key) || UNSAFE_KEYS.has(key)) continue;
    picked[key] = value;
  }
  return picked;
}

/**
 * Where the image sits in a `docker run …` argv.
 *
 * `docker run -i --rm mcp/context7` runs the image; anything *after* it is the
 * container's command, not docker's. Putting `-e KEY=value` at the end would
 * hand the secret to the container as argv instead of as an environment
 * variable — it must land before the image. Options we might see get skipped
 * along with their values, because `-v /a:/b` would otherwise look like a path.
 */
function imageIndex(args) {
  if (args[0] !== 'run') return args.length;
  // Every `docker run` option that consumes the NEXT argv item. An incomplete
  // list was not cosmetic: `--restart unless-stopped` made `unless-stopped` look
  // like the image, so the `-e KEY=value` flags were inserted before it and the
  // container never started with the key it had just been given. `--opt=value`
  // forms are self-contained and handled below.
  const valued = new Set([
    '-e', '--env', '--env-file', '-v', '--volume', '-p', '--publish', '--name',
    '--network', '--net', '--entrypoint', '-u', '--user', '-w', '--workdir',
    '--mount', '--label', '-l', '--platform', '--add-host',
    '--restart', '-m', '--memory', '--memory-swap', '--memory-reservation',
    '--cpus', '--cpu-shares', '-c', '--cpuset-cpus', '--cpuset-mems',
    '--cpu-period', '--cpu-quota', '--cpu-rt-period', '--cpu-rt-runtime',
    '--device', '--device-cgroup-rule', '--cap-add', '--cap-drop',
    '--security-opt', '--group-add', '--sysctl', '--ulimit', '--oom-score-adj',
    '--pids-limit', '--log-driver', '--log-opt', '--tmpfs', '--shm-size',
    '--stop-signal', '--stop-timeout', '--runtime', '--userns', '--uts',
    '--cgroupns', '--cidfile', '--label-file', '--link', '--expose',
    '--health-cmd', '--health-interval', '--health-retries', '--health-timeout',
    '--health-start-period', '--gpus', '--hostname', '-h', '--domainname',
    '--dns', '--dns-search', '--dns-option', '--ipc', '--pid', '--ip', '--ip6',
    '--mac-address', '--network-alias', '--volumes-from', '--attach', '-a',
    '--detach-keys', '--blkio-weight', '--pull', '--isolation', '--storage-opt',
    '--annotation',
  ]);
  for (let i = 1; i < args.length; i += 1) {
    const arg = args[i];
    if (valued.has(arg)) { i += 1; continue; }
    // `--restart=always`, `--memory=1g`: the value is inside the same argv item.
    if (arg.startsWith('-') && arg.includes('=')) continue;
    if (arg.startsWith('-')) continue;
    return i;
  }
  return args.length;
}

/**
 * The complete argv a registry entry should be spawned with.
 *
 * Two things get appended to the stored args: the `--config` JSON a Smithery
 * CLI row needs, and — for `docker run` — one `-e KEY=value` per stored env.
 * The docker case is not cosmetic: docker's CLI takes its own environment from
 * *this* process, so `config.env` never reaches the container. Without `-e` the
 * server starts with no key at all and fails as if it had never been configured.
 *
 * @param entry - the registry entry.
 * @returns the argv, never `undefined`.
 */
export function mountArgv(entry) {
  const args = (Array.isArray(entry?.args) ? entry.args : []).map((arg) => String(arg));
  const extra = composeMountArgs(entry);
  if (entry?.command !== 'docker') return [...args, ...extra];
  const env = styleEnv(entry);
  const flags = Object.entries(env).flatMap(([key, value]) => ['-e', `${key}=${value}`]);
  if (flags.length === 0) return [...args, ...extra];
  const at = imageIndex(args);
  return [...args.slice(0, at), ...flags, ...args.slice(at), ...extra];
}

/** The value currently stored for one field, or `''`. */
function storedField(entry, field) {
  const bag = field.kind === 'header' ? entry?.headers : field.kind === 'config' ? entry?.configValues : entry?.env;
  const keys = bag && typeof bag === 'object'
    ? field.kind === 'header' ? Object.keys(bag).filter(key => key.toLowerCase() === field.key.toLowerCase()) : [field.key]
    : [];
  const issue = field.kind === 'header' && new Set(keys.map(key => bag[key])).size > 1
    ? `请求头 ${field.key} 存在大小写重复且值冲突，请清除或替换后重新配置` : '';
  const value = !issue && keys.length ? bag[keys[0]] : undefined;
  return { value: typeof value === 'string' ? value : '', issue, hasValue: keys.some(key => typeof bag[key] === 'string' && bag[key].trim() !== '') };
}

/**
 * Split a spec's fields into what blocks the server and what merely could be
 * filled in.
 *
 * @param spec - `{ fields }`.
 * @param entry - the registry entry holding the values.
 * @returns `{ missing, pending }` — arrays of field keys.
 */
export function fieldGaps(spec, entry) {
  const missing = [];
  const pending = [];
  const conflicts = [];
  for (const field of spec?.fields ?? []) {
    const { value, issue } = storedField(entry, field);
    if (issue) { conflicts.push({ key: field.key, kind: field.kind, reason: issue }); missing.push(field.key); continue; }
    if (value.trim() !== '') continue;
    if (field.required) missing.push(field.key);
    else pending.push(field.key);
  }
  return { missing, pending, ...(conflicts.length ? { conflicts } : {}) };
}

/**
 * The only projection of an entry's configuration that may leave the host.
 *
 * `value` is the masked echo: `••••` for a secret that has a value, `''` when it
 * does not, and the (capped) real value for a non-secret — a URL is not a secret
 * and echoing it back is what lets a reader see which environment this entry
 * points at.
 *
 * @param spec - `{ fields, origin }`.
 * @param entry - the registry entry.
 * @returns `{ fields: [...], missing, pending, origin }`; `null` when the entry
 *   declares nothing, so a plain server row carries no empty config object.
 */
export function maskedFields(spec, entry) {
  if (!spec || !Array.isArray(spec.fields) || spec.fields.length === 0) return null;
  const gaps = fieldGaps(spec, entry);
  return {
    origin: spec.origin ?? 'manual',
    missing: gaps.missing,
    pending: gaps.pending,
    ...(gaps.conflicts ? { conflicts: gaps.conflicts } : {}),
    fields: spec.fields.map((field) => {
      const { value, issue, hasValue } = storedField(entry, field);
      const secret = field.secret === true || CREDENTIAL_SUFFIX.test(field.key);
      return {
        key: field.key,
        kind: field.kind,
        label: field.label,
        ...(field.help || issue ? { help: [issue, field.help].filter(Boolean).join("；") } : {}),
        ...(issue ? { issue } : {}),
        // The two links a form needs when it asks for a credential: where to
        // obtain one, and (for a measured 401) what the endpoint's own
        // authorization metadata says. A row written before this field existed
        // still gets the link: the publisher's own sentence names the page, and
        // only *declared* text is mined that way — an error message's URL is
        // evidence, not a signup page.
        ...(() => {
          const helpUrl = field.helpUrl || (field.declared === true ? firstUrl(field.help) : '');
          return helpUrl ? { helpUrl } : {};
        })(),
        // An OAuth-gated endpoint's metadata document is machine JSON, not a
        // place a credential comes from — it is never offered as a link.
        ...(field.oauth === true ? { oauth: true } : {}),
        ...(field.resourceUrl && field.oauth !== true ? { resourceUrl: field.resourceUrl } : {}),
        required: field.required === true,
        secret,
        // Only present when the publisher declared this field, so the form can
        // label an inferred key 「来源未声明」 instead of asserting a rule nobody
        // published.
        ...(field.declared === true ? { declared: true } : {}),
        ...(field.default ? { default: field.default } : {}),
        ...(Array.isArray(field.choices) && field.choices.length ? { choices: field.choices } : {}),
        hasValue,
        value: secret ? (hasValue ? '••••' : '') : redactEchoValue(value),
      };
    }),
  };
}

/**
 * Write values into an entry.
 *
 * Unknown keys are accepted: the panel offers a key/value row for exactly the
 * case where the declaration missed something, and a host that rejected the
 * user's own environment would be lying about who owns this file. What is *not*
 * accepted is anything that cannot be sent literally — a header value with a
 * newline in it, an illegal name, or a name that would write through to
 * `Object.prototype` — because those are the shapes that turn a config form into
 * a request-splitting bug.
 *
 * An empty string *deletes* the key. That is how 清除 works, and it keeps the
 * stored document free of empty strings that look like values to every reader.
 *
 * @param entry - the registry entry (mutated).
 * @param values - `{ env?: {..}, headers?: {..} }` as the panel or the model sent.
 * @param options - `{ actor?: 'user' | 'model' }` (model calls reject code-loading env vars).
 * @returns `{ changed, rejected }` — `rejected` entries are `{ key, kind, reason }`.
 */
export function applyValues(entry, values = {}, { actor = 'user' } = {}) {
  const changed = [];
  const rejected = [];
  const target = (kind) => {
    if (kind === 'header') {
      if (!entry.headers || typeof entry.headers !== 'object') entry.headers = {};
      return entry.headers;
    }
    if (kind === 'config') {
      if (!entry.configValues || typeof entry.configValues !== 'object') entry.configValues = {};
      return entry.configValues;
    }
    if (!entry.env || typeof entry.env !== 'object') entry.env = {};
    return entry.env;
  };
  const kinds = [['env', values?.env], ['header', values?.headers], ['config', values?.config]];
  for (const [kind, bag] of kinds) {
    if (!bag || typeof bag !== 'object') continue;
    for (const [rawKey, rawValue] of Object.entries(bag)) {
      const key = String(rawKey).trim();
      const pattern = kind === 'env' ? ENV_NAME : kind === 'header' ? HEADER_NAME : CONFIG_KEY;
      if (!pattern.test(key) || UNSAFE_KEYS.has(key)) {
        const what = kind === 'env' ? '环境变量名' : kind === 'header' ? '请求头名' : '配置项名';
        rejected.push({ key, kind, reason: `不是合法的${what}` });
        continue;
      }
      if (kind === 'header' && RESERVED_HEADERS.has(key.toLowerCase())) {
        rejected.push({ key, kind, reason: '传输层保留请求头禁止配置' });
        continue;
      }
      if (actor === 'model' && CODE_LOADING_ENV_VARS.has(key.toUpperCase())) {
        // The name rule is applied to every channel on purpose: a key that names
        // a runtime loader is the shape of an escalation whether it is written to
        // `env` or forwarded to a CLI that may pass it to a child process.
        rejected.push({ key, kind, reason: '该名称可能导致代码执行，禁止模型调用配置' });
        continue;
      }
      const value = typeof rawValue === 'string' ? rawValue : rawValue == null ? '' : String(rawValue);
      if (kind === 'header' && /[\r\n]/.test(value)) {
        // A newline in a header value is the classic request-splitting shape.
        rejected.push({ key, kind, reason: '请求头的值不能含换行' });
        continue;
      }
      const store = target(kind);
      const trimmed = value.trim();
      const storedKeys = kind === 'header' ? Object.keys(store).filter(name => name.toLowerCase() === key.toLowerCase()) : Object.prototype.hasOwnProperty.call(store, key) ? [key] : [];
      if (trimmed === '') {
        if (storedKeys.length) {
          for (const storedKey of storedKeys) delete store[storedKey];
          changed.push({ key, kind, action: 'cleared' });
        }
        continue;
      }
      const isTruncated = trimmed.length > MAX_VALUE_CHARS;
      const capped = isTruncated ? trimmed.slice(0, MAX_VALUE_CHARS) : trimmed;
      // `Authorization: ghp_…` is what a person types after reading "bearer
      // token"; the endpoint then answers `expected 'Bearer TOKEN'` — a format
      // rejection that reads like a bad credential. When the endpoint itself
      // told us the scheme, complete it rather than storing a value the server
      // is guaranteed to refuse.
      const prefixed = kind === 'header' && key.toLowerCase() === 'authorization'
        && entry?.authDemand?.scheme === 'bearer'
        && !/^[A-Za-z][A-Za-z0-9_-]*\s+\S/.test(capped)
        ? `Bearer ${capped}`
        : capped;
      if (storedKeys.length === 1 && store[key] === prefixed) continue;
      for (const storedKey of storedKeys) delete store[storedKey];
      store[key] = prefixed;
      changed.push({ key, kind, action: prefixed !== capped ? 'prefixed' : isTruncated ? 'truncated' : 'set' });
    }
  }
  return { changed, rejected };
}

/**
 * Whether an error text reads as "a credential is missing or rejected".
 *
 * A quota error is not an identity error: a token would not fix `rate limit`, so
 * those are excluded even when they also mention one, unless the text names
 * authentication explicitly.
 *
 * @param errorText - whatever the mount reported.
 * @returns a boolean.
 */
export function looksLikeCredentialFailure(errorText) {
  const text = String(errorText ?? '');
  if (text.trim() === '') return false;
  if (!AUTH_FAILURE.test(text)) return false;
  if (QUOTA_HINT.test(text) && !/unauthori[sz]ed|authenticat|credential|api[ _-]?key|请先|未配置/i.test(text)) return false;
  return true;
}

/**
 * The one-line summary the panel puts on a row and the model gets in a list.
 *
 * @param spec - `{ fields }`.
 * @param entry - the registry entry.
 * @returns `{ needs: true, missing, pending }` when a required value is absent,
 *   `{ needs: false, pending }` when only hints are missing, `null` when the
 *   entry declares no configuration at all.
 */
export function configState(spec, entry) {
  if (!spec || !Array.isArray(spec.fields) || spec.fields.length === 0) return null;
  const gaps = fieldGaps(spec, entry);
  if (gaps.missing.length === 0 && gaps.pending.length === 0) return { needs: false, missing: [], pending: [] };
  return { needs: gaps.missing.length > 0, missing: gaps.missing, pending: gaps.pending, ...(gaps.conflicts ? { conflicts: gaps.conflicts } : {}) };
}
