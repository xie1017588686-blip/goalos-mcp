import { lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isPathInside } from './config.mjs';
import { blockedName, fileText, securePath, TEXT_LIMIT } from './ui/fs-api.mjs';

const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUILTIN_SKILLS_DIR = path.join(PKG_ROOT, 'skills');
const MAX_SKILL_BYTES = 6144;
const SEPARATOR = '\n\n';
const ELLIPSIS = '\n...';

function stripFrontmatter(markdown, truncated) {
  const raw = markdown.replace(/^\uFEFF/, '');
  const body = raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
  if (truncated && /^---\r?\n/.test(raw) && raw === body) return '';
  return body.trim();
}

function readSafeFile(filePath, seenReal, root) {
  try {
    // Installed built-ins can live under node_modules. Other rules use the workbench's path checks.
    if (root && lstatSync(root).isSymbolicLink()) return null;
    const real = root ? securePath([root], filePath) : realpathSync(filePath);
    if (!root && path.relative(real, filePath)) return null;
    if (seenReal.has(real)) return null;
    const stat = lstatSync(real);
    if (!stat.isFile() || (root && stat.nlink !== 1)) return null;
    const truncated = stat.size > TEXT_LIMIT;
    const raw = fileText(real, TEXT_LIMIT, 'head');
    // A bounded read may end halfway through a code point or the frontmatter.
    const text = stripFrontmatter(truncated ? raw.replace(/\uFFFD$/, '') : raw, truncated);
    if (!text && !truncated) return null;
    seenReal.add(real);
    return { path: real, text, ...(truncated && { truncated: true }) };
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

export function controllerBrief(config) {
  if (config.skills?.useBuiltin === false) return null;
  const skill = readSafeFile(path.join(BUILTIN_SKILLS_DIR, 'goalos-controller', 'SKILL.md'), new Set());
  return skill?.text.match(/<!-- goalos:controller-brief -->([\s\S]*?)<!-- \/goalos:controller-brief -->/)?.[1].trim() || null;
}

function discoverSkills(config, cleanRole, { projectName, projectId, projectDir }, includeConfigured = true) {
  if (!cleanRole || /[\\/]/.test(cleanRole) || blockedName(cleanRole)) return [];
  const seenReal = new Set();
  const loaded = [];
  const push = (tier, label, candidate) => {
    // Configuration may explicitly name a file outside the project or workspace.
    const root = tier === 'builtin' ? undefined :
      [config?.workspaceRoot, projectDir].find(base => base && isPathInside(base, candidate)) ?? path.dirname(candidate);
    const file = readSafeFile(candidate, seenReal, root);
    if (file) loaded.push({ tier, label, ...file });
  };

  // Tier 1: Built-in default Skill shipped inside goalos-mcp.
  if (config?.skills?.useBuiltin !== false) {
    push('builtin', `goalos-${cleanRole}`, path.join(BUILTIN_SKILLS_DIR, `goalos-${cleanRole}`, 'SKILL.md'));
  }

  // Tier 2: Optional external local Skill discovery paths configured in config.json.
  const extraPaths = includeConfigured ? config?.skills?.extraPaths ?? [] : [];
  for (const extraDir of extraPaths) {
    let stat;
    try { stat = lstatSync(extraDir); }
    catch { continue; }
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
  const byProject = includeConfigured ? config?.skills?.byProject ?? {} : {};
  const projectKeys = new Set([projectName, projectId].filter(key => key && Object.hasOwn(byProject, key)));
  for (const key of projectKeys) {
    for (const relOrAbs of collectProjectEntries(byProject[key], cleanRole)) {
      const base = projectDir || config.workspaceRoot;
      if (!base && !path.isAbsolute(relOrAbs)) continue;
      push('project', `${path.basename(key)}:${cleanRole}`, path.resolve(base || '.', relOrAbs));
    }
  }
  if (projectDir) {
    const localCandidates = [
      path.join(projectDir, '.goalos', 'skills', `goalos-${cleanRole}`, 'SKILL.md'),
      path.join(projectDir, '.goalos', 'skills', `${cleanRole}.md`),
      path.join(projectDir, 'skills', `goalos-${cleanRole}`, 'SKILL.md'),
    ];
    for (const candidate of localCandidates) {
      push('project', path.relative(projectDir, candidate).split(path.sep).join('/'), candidate);
    }
  }

  return loaded;
}

function fitText(items, share = false) {
  // Compute controller shares shortest first, then emit in discovery order. A long
  // external file cannot exhaust a later project's share. Worker prompts stay sequential.
  const queue = share ? items.toSorted((a, b) => Buffer.byteLength(a.text) - Buffer.byteLength(b.text)) : items;
  const gap = Buffer.byteLength(SEPARATOR);
  let remaining = MAX_SKILL_BYTES;
  for (const [index, item] of queue.entries()) {
    const count = share ? queue.length - index : 1;
    const limit = Math.floor((remaining - (count - 1) * gap) / count);
    if (Buffer.byteLength(item.text) > limit) {
      // Buffer.write only copies whole UTF-8 code points.
      const prefix = Buffer.alloc(Math.max(0, limit - Buffer.byteLength(ELLIPSIS)));
      const written = prefix.write(item.text);
      item.text = written ? prefix.toString('utf8', 0, written) + ELLIPSIS : '';
      item.truncated = true;
    }
    if (item.text) remaining -= Buffer.byteLength(item.text) + gap;
    if (!share && item.truncated) remaining = 0;
  }
}

export function resolveRoleSkills(config, options = {}) {
  const role = String(options.role || 'executor').trim().toLowerCase();
  const items = discoverSkills(config, role, options);
  fitText(items);
  return {
    role,
    sources: items.map(({ text, ...source }) => source),
    text: items.map(item => item.text).filter(Boolean).join(SEPARATOR),
  };
}

export function resolveControllerContext(config, options = {}) {
  const items = discoverSkills(config, 'controller', options, options.includeConfigured);
  const custom = items.filter(item => item.tier !== 'builtin');
  // Labels identify the original even when several configured files share a name.
  const labels = new Set();
  for (const item of custom) {
    const base = item.label;
    for (let n = 2; labels.has(item.label); n++) item.label = `${base} (${n})`;
    labels.add(item.label);
  }
  fitText(custom, true);
  return {
    sources: items.map(({ text, ...source }) => source),
    rules: custom.filter(item => item.text).map(({ path, ...rule }) => rule),
  };
}
