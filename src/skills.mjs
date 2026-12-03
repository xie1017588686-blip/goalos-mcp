import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { blockedName } from './ui/fs-api.mjs';

const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUILTIN_SKILLS_DIR = path.join(PKG_ROOT, 'skills');
const MAX_SKILL_BYTES = 6144;

function stripFrontmatter(markdown) {
  return markdown.replace(/^\uFEFF/, '').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim();
}

function readSafeFile(filePath, seenReal) {
  try {
    if (!filePath || !existsSync(filePath)) return null;
    const stat = lstatSync(filePath);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    if (blockedName(path.basename(filePath))) return null;
    const real = realpathSync(filePath);
    if (seenReal.has(real)) return null;
    const text = stripFrontmatter(readFileSync(real, 'utf8'));
    if (!text) return null;
    seenReal.add(real);
    return { path: real, text };
  } catch {
    return null;
  }
}

function collectProjectEntries(entry, role) {
  if (!entry) return [];
  if (typeof entry === 'string') return [entry];
  if (Array.isArray(entry)) return entry.filter(v => typeof v === 'string');
  if (typeof entry === 'object') {
    const picked = [];
    for (const key of ['all', role]) {
      const value = entry[key];
      if (typeof value === 'string') picked.push(value);
      else if (Array.isArray(value)) picked.push(...value.filter(v => typeof v === 'string'));
    }
    return picked;
  }
  return [];
}

function resolveMaybe(baseDir, value) {
  return path.isAbsolute(value) ? path.resolve(value) : path.resolve(baseDir, value);
}

export function controllerBrief(config) {
  if (config.skills?.useBuiltin === false) return null;
  const skill = readSafeFile(path.join(BUILTIN_SKILLS_DIR, 'goalos-controller', 'SKILL.md'), new Set());
  return skill?.text.match(/<!-- goalos:controller-brief -->([\s\S]*?)<!-- \/goalos:controller-brief -->/)?.[1].trim() || null;
}

export function resolveRoleSkills(config, { role = 'executor', projectName, projectId, projectDir } = {}) {
  const cleanRole = String(role || 'executor').trim().toLowerCase();
  const seenReal = new Set();
  const loaded = [];
  const push = (tier, label, candidate) => {
    const file = readSafeFile(candidate, seenReal);
    if (file) loaded.push({ tier, label, path: file.path, text: file.text });
  };

  // Tier 1: Built-in default Skill shipped inside goalos-mcp.
  if (config?.skills?.useBuiltin !== false) {
    push('builtin', `goalos-${cleanRole}`, path.join(BUILTIN_SKILLS_DIR, `goalos-${cleanRole}`, 'SKILL.md'));
  }

  // Tier 2: Optional external local Skill discovery paths configured in config.json.
  for (const extraDir of config?.skills?.extraPaths ?? []) {
    if (!extraDir || !existsSync(extraDir)) continue;
    const stat = lstatSync(extraDir, { throwIfNoEntry: false });
    if (!stat) continue;
    if (stat.isFile()) {
      push('external', path.basename(extraDir), extraDir);
      continue;
    }
    if (!stat.isDirectory()) continue;
    const candidates = [
      path.join(extraDir, `goalos-${cleanRole}`, 'SKILL.md'),
      path.join(extraDir, cleanRole, 'SKILL.md'),
      path.join(extraDir, `goalos-${cleanRole}.md`),
      path.join(extraDir, `${cleanRole}.md`),
      path.join(extraDir, 'SKILL.md'),
    ];
    for (const candidate of candidates) {
      push('external', path.basename(path.dirname(candidate)) + '/' + path.basename(candidate), candidate);
    }
  }

  // Tier 3: Project-scoped overrides from config.skills.byProject and project-local skill folders.
  const byProject = config?.skills?.byProject ?? {};
  const projectKeys = [projectName, projectId].filter(Boolean);
  for (const key of projectKeys) {
    for (const relOrAbs of collectProjectEntries(byProject[key], cleanRole)) {
      push('project', `${key}:${cleanRole}`, resolveMaybe(projectDir || config.workspaceRoot, relOrAbs));
    }
  }
  if (projectDir && existsSync(projectDir)) {
    const localCandidates = [
      path.join(projectDir, '.goalos', 'skills', `goalos-${cleanRole}`, 'SKILL.md'),
      path.join(projectDir, '.goalos', 'skills', `${cleanRole}.md`),
      path.join(projectDir, 'skills', `goalos-${cleanRole}`, 'SKILL.md'),
    ];
    for (const candidate of localCandidates) {
      push('project', path.relative(projectDir, candidate).split(path.sep).join('/'), candidate);
    }
  }

  let totalBytes = 0;
  const parts = [];
  const sources = [];
  for (const item of loaded) {
    const size = Buffer.byteLength(item.text, 'utf8');
    if (totalBytes + size > MAX_SKILL_BYTES) {
      const remaining = MAX_SKILL_BYTES - totalBytes;
      if (remaining > 200) {
        parts.push(item.text.slice(0, remaining) + '\n...');
        sources.push({ tier: item.tier, label: item.label, path: item.path, truncated: true });
      }
      break;
    }
    totalBytes += size;
    parts.push(item.text);
    sources.push({ tier: item.tier, label: item.label, path: item.path });
  }

  return {
    role: cleanRole,
    sources,
    text: parts.join('\n\n'),
  };
}
