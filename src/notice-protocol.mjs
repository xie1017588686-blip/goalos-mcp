export const noticeChannel = /^[a-z][a-z0-9-]{0,47}$/;
export const noticeId = /^[a-f0-9]{64}$/;
export const feedId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
export const noticePageSize = 100;

export async function readNoticeBytes(stream, limit) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of stream) {
    bytes += chunk.length;
    if (bytes > limit) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, bytes);
}

export function noticeCredential(env, name) {
  if (typeof name !== 'string' || !/^GOALOS_NOTICE_[A-Z0-9_]+$/.test(name)) {
    throw new Error('Use a GOALOS_NOTICE_ environment variable name for each credential.');
  }
  const value = env[name];
  if (typeof value !== 'string' || !/^[\x21-\x7e]{32,256}$/.test(value)) {
    throw new Error('A notice credential is missing or invalid.');
  }
  return value;
}
