import { createPublicKey, verify } from 'node:crypto';

export const REPOSITORY = 'YunzhouLi-hub/dsh-overall-mcp';
export const PACKAGE = 'dsh-overall-mcp';
export const PUBLIC_KEY = 'MCowBQYDK2VwAyEAek5iaWBiWQoS7XfgnXxUaUULNKQbtYhdrExMWOwldK8=';
export const MAX_BYTES = 32 * 1024 * 1024;

export function stableVersion(version) {
  return typeof version === 'string' && /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/.test(version);
}

export function releasePayload(record) {
  const { name, version, channel, publishedAt, filename, size, sha256, notes } = record;
  if (name !== PACKAGE || channel !== 'stable' || !stableVersion(version) ||
      filename !== PACKAGE + '-' + version + '.tgz' ||
      typeof publishedAt !== 'string' || !Number.isFinite(Date.parse(publishedAt)) ||
      new Date(publishedAt).toISOString() !== publishedAt ||
      !Number.isSafeInteger(size) || size <= 0 || size > MAX_BYTES ||
      typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256) ||
      !Array.isArray(notes) || notes.length > 12 || notes.some(s => typeof s !== 'string' || s.length > 500)) {
    throw new Error('发布清单的包名、版本、文件或说明无效');
  }
  return { name, version, channel, publishedAt, filename, size, sha256, notes };
}

export function verifiedManifest(record, publicKey = PUBLIC_KEY) {
  const payload = releasePayload(record);
  const key = createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' });
  const signature = record.signature;
  if (typeof signature !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(signature) ||
      !verify(null, Buffer.from(JSON.stringify(payload)), key, Buffer.from(signature, 'base64'))) {
    throw new Error('发布清单签名校验失败');
  }
  return { ...payload, signature };
}
