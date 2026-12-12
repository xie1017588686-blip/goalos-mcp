import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isPathInside } from './config.mjs';
import { resolveScopeTarget } from './workspace.mjs';
import { blockedName, fileText, securePath, TEXT_LIMIT } from './ui/fs-api.mjs';

const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUILTIN_SKILLS_DIR = path.join(PKG_ROOT, 'skills');
const MAX_SKILL_BYTES = 6144;
const MAX_CATALOG_BYTES = 4096;
const SEPARATOR = '\n\n';
const ELLIPSIS = '\n...';

function stripFrontmatter(markdown, truncated) {
  const raw = markdown.replace(/^\uFEFF/, '');
  const body = raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
  if (truncated && /^---\r?\n/.test(raw) && raw === body) return '';
  return body.trim();
}

const hash = value => createHash('sha256').update(value).digest('hex');

// A skill ID is an opaque handle for one revision. Re-resolve every handle
// under the role's current roots before opening its body.
function revision(file) {
  const stat = lstatSync(file, { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n) throw new Error('Expected an unshared skill document.');
  return hash([file, stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('\0')).slice(0, 24);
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
    const id = 'sk_' + revision(real);
    const truncated = stat.size > TEXT_LIMIT;
    const raw = fileText(real, TEXT_LIMIT, 'head');
    // A bounded read may end halfway through a code point or the frontmatter.
    const text = stripFrontmatter(truncated ? raw.replace(/\uFFFD$/, '') : raw, truncated);
    if ((!text && !truncated) || id !== 'sk_' + revision(real)) return null;
    seenReal.add(real);
    return { path: real, text, id, sha256: truncated ? null : hash(raw), ...(truncated && { truncated: true }) };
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
  // external file cannot exhaust a later project's share. Preserve historical
  // external-only ordering where no project overrides are present.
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

// Optional packages are separate from mandatory role files. Discovery reads
// only a bounded header, never the whole collection of skill bodies.
function metadata(raw) {
  const header = raw.replace(/^\uFEFF/, '').match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1];
  if (!header) return null;
  const field = key => {
    const pattern = new RegExp('^' + key + ':[ \\t]*(.*)$', 'm');
    return header.match(pattern)?.[1]?.trim().replace(/^(['"])(.*)\1$/, '$2').trim();
  };
  if (/^true$/i.test(field('disabled')) || /^false$/i.test(field('enabled')) ||
      /^(disabled|deprecated)$/i.test(field('status'))) return null;
  const description = field('description');
  if (!description || /^[>|][+-]?$/.test(description)) return null;
  return { name: field('name')?.slice(0, 80), description: description.slice(0, 260) };
}

// Installed packages may themselves be inside node_modules, which is
// correctly blocked for workspace lookups. Never grant that exception to
// an arbitrary path supplied by a caller.
function packagePath(root, candidate) {
  if (root !== BUILTIN_SKILLS_DIR) return securePath([root], candidate);
  if (!isPathInside(root, candidate) || path.relative(realpathSync(candidate), candidate)) {
    throw new Error('Invalid built-in skill path.');
  }
  return candidate;
}

function directories(root, folder, files = false) {
  try {
    if (lstatSync(root).isSymbolicLink()) return [];
    return readdirSync(packagePath(root, folder), { withFileTypes: true })
      .filter(entry => (files ? entry.isFile() : entry.isDirectory()) &&
        !entry.name.startsWith('.') && !blockedName(entry.name) && !/[\\/]/.test(entry.name))
      .map(entry => entry.name).sort();
  } catch { return []; }
}

function optionalSkills(config, role, { projectDir, includeConfigured = true }) {
  if (!['controller', 'executor', 'verifier', 'research'].includes(role)) return [];
  const roots = [];
  if (projectDir) {
    for (const base of ['.goalos/skills', 'skills']) {
      roots.push({ root: projectDir, base: path.join(projectDir, base), tier: 'project' });
    }
  }
  if (includeConfigured) {
    for (const root of config.skills?.extraPaths ?? []) roots.push({ root, base: root, tier: 'external' });
  }
  // Show project packages first so built-ins never crowd out local entries.
  if (config.skills?.useBuiltin !== false) {
    roots.push({ root: BUILTIN_SKILLS_DIR, base: BUILTIN_SKILLS_DIR, tier: 'builtin' });
  }
  const found = new Map();
  for (const { root, base, tier } of roots) {
    // Share only the built-in research guide. Controller packages stay private.
    const shared = tier === 'builtin' && role === 'research';
    for (const audience of shared ? [role, 'all', 'controller'] : [role, 'all']) {
      const dir = path.join(base, audience);
      for (const slug of directories(root, dir)) {
        if (shared && audience === 'controller' && slug !== 'research-options') continue;
        try {
          const file = packagePath(root, path.join(dir, slug, 'SKILL.md'));
          const id = 'sk_' + revision(file);
          if (found.has(id)) continue;
          const info = metadata(fileText(file, 8192, 'head'));
          if (!info || id !== 'sk_' + revision(file)) continue;
          found.set(id, { id, tier, mode: 'catalog', name: info.name || slug,
            description: info.description, path: file, root });
        } catch { /* Missing or unsafe package. */ }
      }
    }
  }
  return [...found.values()];
}

function summary(item) {
  const { id, tier, truncated = false } = item;
  if (item.mode === 'catalog') return { id, tier, mode: item.mode, name: item.name, description: item.description };
  return { id, tier, mode: 'required', name: item.label, truncated };
}

function directoryPreview(items) {
  let bytes = 2;
  const catalog = [];
  for (const item of items) {
    const entry = summary(item);
    bytes += Buffer.byteLength(JSON.stringify(entry)) + 1;
    if (bytes > MAX_CATALOG_BYTES) break;
    catalog.push(entry);
  }
  return { catalog, catalog_size: items.length };
}

function assembled(item, listed) {
  const optional = item.mode === 'catalog';
  return {
    id: item.id, tier: item.tier, label: item.tier === 'external' ? 'external' : item.name ?? item.label,
    mode: optional ? (listed ? 'catalog' : 'available') : 'required', sha256: item.sha256 ?? null,
    included_sha256: item.text ? hash(item.text) : null,
    included_bytes: optional ? 0 : Buffer.byteLength(item.text), truncated: !!item.truncated,
  };
}

export function resolveRoleSkills(config, options = {}) {
  const role = String(options.role || 'executor').trim().toLowerCase();
  const items = discoverSkills(config, role, options);
  fitText(items, items.some(item => item.tier === 'project'));
  const optional = options.includeCatalog === false ? [] : optionalSkills(config, role, options);
  const preview = directoryPreview([...items.filter(item => item.truncated), ...optional]);
  const listedIds = new Set(preview.catalog.map(item => item.id));
  return {
    role,
    sources: items.map(({ text, ...source }) => source),
    text: items.map(item => item.text).filter(Boolean).join(SEPARATOR),
    ...preview,
    audit: [...items, ...optional].map(item => assembled(item, listedIds.has(item.id))),
  };
}

export function resolveControllerContext(config, options = {}) {
  const items = discoverSkills(config, 'controller', options, options.includeConfigured);
  const custom = items.filter(item => item.tier !== 'builtin');
  // Labels identify the original even when several configured files share a name.
  const labels = new Set();
  for (const item of custom) {
    const base = item.label;
    for (let n = 2; labels.has(item.label); n++) item.label = base + ' (' + n + ')';
    labels.add(item.label);
  }
  fitText(custom, true);
  const preview = directoryPreview([...custom.filter(item => item.truncated), ...optionalSkills(config, 'controller', options)]);
  return {
    sources: items.map(({ text, ...source }) => source),
    rules: custom.filter(item => item.text).map(({ path, id, sha256, ...rule }) => rule),
    ...(preview.catalog_size ? preview : {}),
  };
}

function referenceFiles(item) {
  // Only a self-contained package grants a references directory. A shared
  // configuration file never grants read access to neighboring documents.
  if (item.mode !== 'catalog') return [];
  const dir = path.join(path.dirname(item.path), 'references');
  const found = [];
  for (const name of directories(item.root, dir, true)) {
    if (!/\.(?:md|txt|json)$/i.test(name) || /凭据|口令|密钥|私钥|令牌|password|access.token/i.test(name)) continue;
    try {
      const file = packagePath(item.root, path.join(dir, name));
      const id = 'ref_' + hash(item.id + revision(file)).slice(0, 24);
      found.push({ id, name, path: file });
    } catch { /* A disappearing or linked reference is unavailable. */ }
  }
  return found;
}

function hasRuns(db) {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='worker_skill_runs'").get();
}

export function recordWorkerSkills(db, { workerId, role, source, skills, startedAt }) {
  // Created with the first dispatch, inside the worker insertion transaction.
  db.prepare(`CREATE TABLE IF NOT EXISTS worker_skill_runs (
      worker_id TEXT PRIMARY KEY REFERENCES workers(worker_id) ON DELETE CASCADE,
      role TEXT NOT NULL, role_source TEXT NOT NULL, skills TEXT NOT NULL,
      assembled_at TEXT NOT NULL, input_sent_at TEXT
    )`).run();
  db.prepare(`CREATE TABLE IF NOT EXISTS worker_skill_reads (
      worker_id TEXT NOT NULL REFERENCES worker_skill_runs(worker_id) ON DELETE CASCADE,
      skill_id TEXT NOT NULL, reference_id TEXT, sha256 TEXT NOT NULL, read_at TEXT NOT NULL
    )`).run();
  db.prepare('CREATE INDEX IF NOT EXISTS idx_skill_reads ON worker_skill_reads(worker_id, read_at)').run();
  db.prepare('INSERT INTO worker_skill_runs(worker_id,role,role_source,skills,assembled_at) VALUES(?,?,?,?,?)')
    .run(workerId, role, source, JSON.stringify(skills), startedAt);
}

export function workerSkillAudit(ctx, scope) {
  const { db } = ctx;
  if (!hasRuns(db)) return [];
  const rows = db.prepare(`SELECT r.*, w.prompt_lessons FROM worker_skill_runs r JOIN workers w USING(worker_id)
    WHERE w.scope = ? ORDER BY r.assembled_at DESC, r.rowid DESC LIMIT 50`).all(scope);
  const reads = db.prepare('SELECT skill_id,reference_id,sha256,read_at FROM worker_skill_reads WHERE worker_id=? ORDER BY rowid');
  return rows.map(({ skills, prompt_lessons, ...row }) => ({
    ...row, skills: JSON.parse(skills), lessons: JSON.parse(prompt_lessons ?? '[]'), reads: reads.all(row.worker_id),
  }));
}

export function workerRole(ctx, scope, workerId) {
  if (!hasRuns(ctx.db)) return null;
  return ctx.db.prepare(`SELECT r.role FROM worker_skill_runs r JOIN workers w USING(worker_id)
    WHERE w.scope=? AND w.worker_id=?`).get(scope, workerId)?.role ?? null;
}

// Identity comes only from the transport's verified worker proof. A caller
// cannot select a different role, directory or expansion path in tool arguments.
function skillAccess(ctx, scope, {controller, workerId}) {
  const { config, db } = ctx;
  const worker = workerId !== undefined;
  const run = worker && hasRuns(db) && db.prepare(`SELECT r.role, r.skills FROM worker_skill_runs r
    JOIN workers w USING(worker_id) WHERE w.scope=? AND w.worker_id=? AND w.status='running'`).get(scope, workerId);
  if (worker && !run) throw new Error('No active skill grant for this task.');
  const role = worker ? run.role : 'controller';
  const target = resolveScopeTarget(config, scope, { requireAuthorized: worker });
  const options = { ...target, includeConfigured: worker || controller };
  const allowed = worker && new Map(JSON.parse(run.skills).map(skill => [skill.id, skill]));
  return {role, options, allowed};
}

// Catalog lookup needs only package headers. Never re-read required rule bodies here.
export function optionalSkillCatalog(ctx, scope, identity) {
  const {role, options, allowed} = skillAccess(ctx, scope, identity);
  return optionalSkills(ctx.config,role,options).filter(item=>!allowed || allowed.has(item.id)).map(summary);
}

export function readSkill(ctx, { scope, skill_id, reference_id, query = '', offset = 0 }, { controller = false, workerId } = {}) {
  const {config,db} = ctx;
  const {role, options, allowed} = skillAccess(ctx, scope, {controller, workerId});
  const worker = workerId !== undefined;
  const required = discoverSkills(config, role, options, options.includeConfigured);
  const items = [...required, ...optionalSkills(config, role, options)];
  const visible = allowed ? items.filter(item => allowed.has(item.id)) : items;
  if (skill_id === undefined && reference_id === undefined) {
    if (worker) {
      for (const item of visible) item.truncated = allowed.get(item.id).truncated;
    }
    if (typeof query !== 'string' || !Number.isSafeInteger(offset) || offset < 0) throw new Error('Invalid skill query.');
    const terms = query.trim().normalize('NFKC').toLowerCase().split(/\s+/u);
    const results = visible.map(summary).filter(entry => {
      const text = [entry.name, entry.description].join(' ').normalize('NFKC').toLowerCase();
      return terms.every(term => text.includes(term));
    });
    const catalog = results.slice(offset, offset + 40);
    const next = offset + catalog.length;
    return { scope, role, catalog, total: results.length, next_offset: next < results.length ? next : null };
  }
  const skill = visible.find(item => item.id === skill_id);
  if (!skill) throw new Error('Unknown or changed skill. Refresh the catalog for this assignment.');
  const references = referenceFiles(skill);
  const reference = reference_id === undefined ? null : references.find(item => item.id === reference_id);
  if (reference_id !== undefined && !reference) throw new Error('Unknown or changed skill reference.');
  let raw;
  try {
    const file = reference?.path ?? skill.path;
    raw = fileText(file, TEXT_LIMIT);
    const version = reference ? 'ref_' + hash(skill.id + revision(file)).slice(0, 24) : 'sk_' + revision(file);
    if (version !== (reference?.id ?? skill.id)) throw new Error();
  } catch { throw new Error('Skill document is unavailable, changed or exceeds 512 KiB.'); }
  const sha256 = hash(raw);
  if (worker) {
    db.prepare('INSERT INTO worker_skill_reads(worker_id,skill_id,reference_id,sha256,read_at) VALUES(?,?,?,?,?)')
      .run(workerId, skill_id, reference_id ?? null, sha256, new Date().toISOString());
  }
  return { scope, role, skill_id, sha256,
    ...(reference ? { reference_id, text: raw } : {
      text: stripFrontmatter(raw, false), references: references.map(({ id, name }) => ({ id, name })),
    }),
  };
}
