import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import path from 'node:path';
import { securePath } from './ui/fs-api.mjs';

export const verdictPattern = /^(?:主控验收|独审验收|验收|Review)\s*[｜|]\s*(通过|退回|重开|accepted|returned|reopened)\s*(?:[｜|]\s*(.+)|$)/i;
export const verdictState = text => ({通过:'accepted',退回:'returned',重开:'reopened'})[text] ?? text.toLowerCase();

export function artifactInTask(directory, artifactPath) {
  if (typeof artifactPath !== 'string' || !artifactPath.trim()) throw new Error('Expected a task artifact path.');
  const candidate = securePath([directory], path.resolve(directory, artifactPath));
  const fd = openSync(candidate, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  try {
    const stat = fstatSync(fd, { bigint: true });
    if (!stat.isFile() || stat.nlink !== 1n) throw new Error('Expected a regular, unshared task artifact.');
    const hash = createHash('sha256');
    const chunk = Buffer.alloc(64 * 1024);
    let length;
    while ((length = readSync(fd, chunk)) > 0) hash.update(chunk.subarray(0, length));
    // An editor can replace the path while the descriptor still points to the old file.
    const after = lstatSync(securePath([directory], candidate), { bigint: true });
    if (!after.isFile() || after.dev !== stat.dev || after.ino !== stat.ino || after.nlink !== 1n ||
        after.size !== stat.size || after.mtimeNs !== stat.mtimeNs || after.ctimeNs !== stat.ctimeNs) {
      throw new Error('Artifact changed while it was read.');
    }
    return { path: candidate, sha: hash.digest('hex') };
  } finally { closeSync(fd); }
}

// A text-only submission is the board original. Missing metadata on a file is not a text submission.
export function artifactStatus(directory, original) {
  if (!original) return 'unverifiable';
  const { artifact_relative_path: file, artifact_sha256: expected } = original;
  if (file === null && original.artifact_path === null && expected === null) return 'text';
  if (typeof file !== 'string' || !file || path.isAbsolute(file) ||
      typeof expected !== 'string' || !/^[a-f0-9]{64}$/.test(expected)) return 'unverifiable';
  try {
    return artifactInTask(directory, file).sha === expected ? 'match' : 'changed';
  } catch (error) {
    return ['ENOENT', 'ENOTDIR'].includes(error.code) ? 'missing' : 'unverifiable';
  }
}
