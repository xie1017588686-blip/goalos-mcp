import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { postMessage } from './board.mjs';
import { BATCH_RE, ensureRuntimeLayout, isPathInside } from './config.mjs';
import { resolveScopeTarget } from './workspace.mjs';

function cleanRootsForProject(config, projectId) {
  return [
    path.join(config.runtimeRoot, 'projects', projectId, 'logs'),
    path.join(config.runtimeRoot, 'projects', projectId, 'artifacts'),
    path.join(config.tempRoot, projectId),
  ];
}

function getActiveLogPaths(ctx, projectId) {
  const rows = ctx.db.prepare(
    `SELECT log_path FROM workers WHERE (scope = ? OR scope LIKE ?) AND status IN ('running', 'queued')`
  ).all(projectId, `${projectId}/%`);
  return new Set(rows.map(r => path.resolve(r.log_path)));
}

function moveCrossDeviceSafe(src, dest) {
  mkdirSync(path.dirname(dest), { recursive: true });
  try {
    renameSync(src, dest);
  } catch (err) {
    if (err?.code !== 'EXDEV') throw err;
    cpSync(src, dest, { recursive: true, force: false, errorOnExist: true });
    rmSync(src, { recursive: true, force: true });
  }
}

export function scanCleanup(ctx, { scope, older_than_hours = 0 }) {
  const en = ctx.config.lang === 'en';
  const { project } = resolveScopeTarget(ctx.config, scope);
  const activeLogs = getActiveLogPaths(ctx, project.id);
  const cutoffMs = Date.now() - Math.max(0, Number(older_than_hours) || 0) * 3600 * 1000;
  const roots = cleanRootsForProject(ctx.config, project.id);
  const candidates = [];
  const protectedItems = [];

  for (const root of roots) {
    if (!existsSync(root)) continue;
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      const fullPath = path.join(root, entry.name);
      const stat = lstatSync(fullPath);
      const item = {
        path: fullPath,
        type: entry.isDirectory() ? 'dir' : 'file',
        size_bytes: stat.size,
        mtime: stat.mtime.toISOString(),
      };
      if (activeLogs.has(path.resolve(fullPath))) {
        protectedItems.push({ ...item, reason: en ? 'In use by a running or queued worker.' : '运行中或排队中的工位正在使用此文件。' });
      } else if (stat.mtimeMs > cutoffMs && Number(older_than_hours) > 0) {
        protectedItems.push({ ...item, reason: en
          ? `Modified within the last ${older_than_hours} hours.`
          : `此文件在最近 ${older_than_hours} 小时内有过修改。` });
      } else {
        candidates.push(item);
      }
    }
  }

  return {
    scope,
    trash_root: ctx.config.trashRoot,
    candidates,
    protected: protectedItems,
  };
}

export function stageCleanup(ctx, { scope, batch_name, paths, reason }) {
  const en = ctx.config.lang === 'en';
  if (typeof batch_name !== 'string' || !BATCH_RE.test(batch_name)) {
    throw new Error(en ? 'Invalid cleanup batch name.' : '清理批次名称无效。');
  }
  if (!Array.isArray(paths) || paths.length === 0) {
    throw new Error(en ? 'Select at least one path to stage for cleanup.' : '请至少选择一个要暂存清理的路径。');
  }
  if (typeof reason !== 'string' || !reason.trim()) {
    throw new Error(en ? 'A cleanup reason is required.' : '请填写清理原因。');
  }

  const { project } = resolveScopeTarget(ctx.config, scope, { requireAuthorized: true });
  ensureRuntimeLayout(ctx.config, project.id);
  const allowedRoots = cleanRootsForProject(ctx.config, project.id);
  const activeLogs = getActiveLogPaths(ctx, project.id);

  const normalized = [];
  for (const rawPath of paths) {
    const abs = path.resolve(String(rawPath));
    const inAllowedRoot = allowedRoots.some(root => isPathInside(root, abs) && abs !== path.resolve(root));
    if (!inAllowedRoot) {
      throw new Error(en ? `"${abs}" is outside the stageable cleanup roots for "${project.id}".`
        : `“${abs}”不在“${project.id}”允许清理的目录内。`);
    }
    if (!existsSync(abs)) {
      throw new Error(en ? `Cleanup target does not exist: "${abs}".` : `清理目标“${abs}”不存在。`);
    }
    if (activeLogs.has(abs)) {
      throw new Error(en ? `"${abs}" is still in use by an active worker.` : `“${abs}”仍由活动工位使用。`);
    }
    normalized.push(abs);
  }

  const batchDir = path.join(ctx.config.trashRoot, batch_name);
  mkdirSync(batchDir, { recursive: true });
  const moved = [];

  for (const src of normalized) {
    const base = path.basename(src);
    let dest = path.join(batchDir, base);
    if (existsSync(dest)) {
      dest = path.join(batchDir, `${randomUUID().slice(0, 8)}_${base}`);
    }
    moveCrossDeviceSafe(src, dest);
    moved.push({ original_path: src, staged_path: dest });
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const manifestPath = path.join(ctx.config.runtimeRoot, 'archive', `cleanup-${batch_name}-${stamp}.json`);
  const manifest = {
    batch_name,
    scope,
    reason: reason.trim(),
    staged_at: new Date().toISOString(),
    permanent_delete_policy: en
      ? 'The owner reviews staged files and decides whether to delete them permanently.'
      : '暂存文件由项目所有者检查并决定是否永久删除。',
    items: moved,
  };
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  postMessage(ctx, {
    scope,
    sender: 'controller',
    sender_role: 'controller',
    kind: 'cleanup',
    text: en
      ? `Moved ${moved.length} ${moved.length === 1 ? 'item' : 'items'} to ${batchDir} for review. Reason: ${reason.trim()}. Manifest: ${manifestPath}`
      : `已将 ${moved.length} 项移至 ${batchDir} 等待确认。原因：${reason.trim()}。清单：${manifestPath}`,
  });

  return {
    status: 'staged_to_trash',
    batch_dir: batchDir,
    manifest_path: manifestPath,
    moved_count: moved.length,
    items: moved,
  };
}
