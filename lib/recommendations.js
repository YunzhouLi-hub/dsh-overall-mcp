import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const topics = new Set(['dev', 'search', 'office', 'content', 'data', 'knowledge', 'agent', 'design', 'test', 'cloud', 'finance', 'database', 'git', 'communication']);
const validTopics = list => Array.isArray(list) && list.length <= 4 && list.every(key => topics.has(key));
const validId = id => typeof id === 'string' && id.length > 0 && id.length <= 512 && !/[\x00-\x1f]/.test(id);
const validEvent = event => ['view', 'search'].includes(event?.kind) && validTopics(event.topics) && event.topics.length && Number.isSafeInteger(event.at);
const lifetime = 30 * 86400000;

export function validPreference(space, action) {
  if (!['skill', 'mcp'].includes(space)) return false;
  if (action?.kind === 'clear') return true;
  if (action?.kind === 'favorite') return space === 'skill' && validId(action.id) && validTopics(action.topics) && typeof action.enabled === 'boolean';
  return validEvent({ kind: action?.kind, topics: action?.topics, at: 0 });
}

export function recommendationStore(dir, log) {
  const file = path.join(dir, 'recommendations.json');
  let pending = Promise.resolve();
  async function read() {
    let text;
    try {
      text = await fs.readFile(file, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return { mcp: [], skill: [], favorites: [] };
      throw error;
    }
    const data = JSON.parse(text);
    for (const key of ['skill', 'mcp']) {
      if (!Array.isArray(data?.[key]) || !data[key].every(validEvent)) throw new Error('recommendations.json 推荐记录格式错误');
    }
    if (!Array.isArray(data.favorites) || !data.favorites.every(item => validId(item?.id) && validTopics(item.topics))) {
      throw new Error('recommendations.json 收藏格式错误');
    }
    return data;
  }
  async function access(space, action) {
    if (action && !validPreference(space, action)) throw new TypeError('无效的推荐偏好');
    const data = await read();
    const now = Date.now();
    for (const key of ['skill', 'mcp']) data[key] = data[key].filter(event => event.at >= now - lifetime);
    if (action) {
      if (action.kind === 'clear') data[space] = [];
      else if (action.kind === 'favorite') {
        data.favorites = data.favorites.filter(item => item.id !== action.id);
        if (action.enabled) data.favorites.push({ id: action.id, topics: action.topics });
      } else {
        data[space].push({ kind: action.kind, topics: action.topics, at: now });
        data[space] = data[space].slice(-100);
      }
      await fs.mkdir(dir, { recursive: true });
      const tmp = file + '.' + randomUUID();
      try {
        await fs.writeFile(tmp, JSON.stringify(data), { mode: 0o600 });
        await fs.rename(tmp, file);
      } finally {
        await fs.rm(tmp, { force: true });
      }
    }
    log?.debug?.('overall-mcp: recommendations space=' + space + ' action=' + (action?.kind ?? 'read') + ' events=' + data[space].length);
    return { events: data[space], favorites: space === 'skill' ? data.favorites : [] };
  }
  return (space, action) => {
    const result = pending.then(() => access(space, action));
    pending = result.catch(error => log?.error?.('overall-mcp: recommendations.json ' + (error.code ?? error.name)));
    return result;
  };
}
