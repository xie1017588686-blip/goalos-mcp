import { createHash, randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { refreshBoardConfig } from './config.mjs';
import { requireLead } from './navigation.mjs';
import { taskRoutes } from './seat-routes.mjs';
import { optionalSkillCatalog, workerRole } from './skills.mjs';
import { resolveScopeTarget } from './workspace.mjs';

export const categories = ['compute', 'engine', 'search', 'production', 'knowledge', 'business', 'seat'];
export const outcomes = ['worked', 'partial', 'failed'];
const labels = {compute:'计算环境',engine:'引擎',seat:'岗位',search:'搜索',production:'制作',knowledge:'知识',business:'业务'};
const digest = value => createHash('sha256').update(value).digest('hex').slice(0, 20);
const environment = () => process.env.GOALOS_RESOURCE_ENV?.match(/^[\w.-]{1,48}$/)?.[0]
  ?? 'host-' + digest(hostname()).slice(0, 10);

// Only short, shareable descriptions. Never store connection settings or run the method.
function field(value, max = 120) {
  if (typeof value !== 'string' || !value.trim() || value.length > max ||
      /[\p{Cc}]|bearer\s+|(?:password|api[_-]?key|secret|token|密钥|密码)\s*[:=]|(?:sk-|gh[pousr]_|github_pat_)[\w-]{12}|:\/\/[^/\s]+@|-----BEGIN .*PRIVATE KEY/iu.test(value)) {
    throw new Error('Use short, single-line resource metadata without credentials.');
  }
  return value.trim();
}

function caller(ctx, scope, worker) {
  refreshBoardConfig(ctx.config);
  const target = resolveScopeTarget(ctx.config, scope, { requireAuthorized: !!worker });
  if (!worker) return { target };
  const run = ctx.db.prepare("SELECT worker_id,name,engine FROM workers WHERE worker_id=? AND scope=? AND status='running'")
    .get(worker.worker_id, scope);
  if (!run || worker.scope !== scope) throw new Error('Active worker in this task required.');
  return { target, run };
}

function catalog(ctx, { target, run }, controller) {
  const { scope, projectId, directory } = target;
  const items = ctx.db.prepare(`SELECT id,descriptor,visibility,scope,created_at FROM resource_catalog
    WHERE project_id=? AND retired_at IS NULL AND (scope=? OR visibility='project') ORDER BY rowid DESC`)
    .all(projectId, scope).map(row => ({
      ...JSON.parse(row.descriptor), id:row.id, source:row.visibility, created_at:row.created_at,
      local:scope === row.scope,
    }));
  const add = (category, name, operation, method, source = 'configured', key = name) =>
    items.push({ id:category + '_' + digest(key), category, name, operation, method, source });
  add('compute', 'GoalOS · ' + process.platform + '/' + process.arch, 'Node ' + process.version,
    'GoalOS MCP host only', 'runtime', environment() + process.version);
  if (!run) add('search', 'source_read', 'Local Markdown · find', 'source_read(scope, document, find)', 'builtin');
  const engines = run ? [run.engine] : Object.keys(ctx.config.engines);
  for (const name of engines) add('engine', name, 'Worker engine', run ? 'Current worker' : 'dispatch_worker · engine');
  const seats = run ? [{seat:run.name, engine:run.engine}] : taskRoutes(ctx, scope, directory);
  for (const { seat, engine, role } of seats) {
    if (seat && engine) add('seat', seat, engine, role || 'board', 'route', JSON.stringify([seat,engine]));
  }
  add('knowledge', 'skill_read', 'Role catalog · query', 'skill_read(scope, query)', 'builtin');
  for (const skill of optionalSkillCatalog(ctx,scope,{workerId:run?.worker_id,controller})) {
    add('knowledge',skill.name,skill.description,'skill_read','skill',skill.id);
    items.at(-1).skill_id = skill.id;
  }
  return items;
}

// Program events are independent of an actor's self-report. Delivering input to
// an engine says nothing about whether a search or the assignment succeeded.
function trace(db,scope,run,item) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='worker_skill_runs'").get()) return null;
  const filter = run ? ' AND w.worker_id=?' : '';
  const params = run ? [scope,run.worker_id] : [scope];
  if (item.source === 'skill') {
    return db.prepare(`SELECT 'skill_opened' AS event,w.name,w.engine,r.read_at AS at
      FROM worker_skill_reads r JOIN workers w USING(worker_id)
      WHERE w.scope=?` + filter + ' AND r.skill_id=? ORDER BY r.read_at DESC LIMIT 1')
      .get(...params,item.skill_id) ?? null;
  }
  if (!['configured','route'].includes(item.source)) return null;
  const seat = item.category === 'seat';
  return db.prepare(`SELECT 'input_sent' AS event,w.name,w.engine,r.input_sent_at AS at
    FROM worker_skill_runs r JOIN workers w USING(worker_id)
    WHERE w.scope=? AND r.input_sent_at IS NOT NULL` + filter + ' AND w.engine=?' +
    (seat ? ' AND w.name=?' : '') + ' ORDER BY at DESC LIMIT 1')
    .get(...params,...(seat ? [item.operation,item.name] : [item.name])) ?? null;
}

// A report belongs to an actor in one environment and task. Stay explicit about
// the last success even after a later failed attempt. Never infer permission.
function observations(db, scope, id, run, detail) {
  const where = 'scope=? AND resource_id=?' + (run ? ' AND run_id=?' : '');
  const params = run ? [scope,id,run.worker_id] : [scope,id];
  const lanes = db.prepare(`WITH ranked AS (
    SELECT seq,environment,role,actor,engine,outcome,observed_at,
      row_number() OVER lane AS n,
      max(CASE WHEN outcome='worked' THEN observed_at END) OVER
        (PARTITION BY environment,role,actor,engine) AS last_worked
    FROM resource_observations WHERE ` + where + `
    WINDOW lane AS (PARTITION BY environment,role,actor,engine ORDER BY seq DESC))
    SELECT * FROM ranked WHERE n=1 ORDER BY seq DESC LIMIT ?`)
    .all(...params,detail ? 31 : 2);
  const recent = detail ? db.prepare(`SELECT environment,role,actor,engine,run_id,outcome,evidence,observed_at
    FROM resource_observations WHERE ` + where + ' ORDER BY seq DESC LIMIT 20').all(...params) : undefined;
  const limit = detail ? 30 : 1;
  return { reports:lanes.slice(0,limit).map(({n,seq,...report})=>report), more_actors:lanes.length > limit,
    ...(detail && { recent }) };
}

export function resourceRead(ctx, {scope, id, query = '', offset = 0}, {worker,controller = false} = {}) {
  if (typeof query !== 'string' || query.length > 200 || !Number.isSafeInteger(offset) || offset < 0)
    throw new Error('Invalid resource query.');
  const who = caller(ctx, scope, worker);
  const all = catalog(ctx, who, controller);
  const base = { scope, environment:environment(), advisory:true };
  const reports = item => observations(ctx.db,scope,item.id,who.run,id !== undefined);
  if (id !== undefined) {
    const item = all.find(entry => entry.id === id);
    if (!item) throw new Error('Unknown or retired resource in this task.');
    return { ...base, item:{...item, trace:trace(ctx.db,scope,who.run,item), ...reports(item)} };
  }
  const terms = query.trim().normalize('NFKC').toLowerCase().split(/\s+/);
  const found = all.filter(({category,name,operation}) => {
    const text = [category,labels[category],name,operation].join(' ').normalize('NFKC').toLowerCase();
    return terms.every(term => text.includes(term));
  });
  const items = found.slice(offset,offset+20).map(({id,category,name,operation,source})=>
    ({id,category,name,operation,source,...reports({id})}));
  const next = offset + items.length;
  return {...base,items,total:found.length,next_offset:next < found.length ? next : null};
}

export function resourceUpdate(ctx, args, {worker} = {}) {
  const {scope,controller_id,action,id,category,visibility='task',outcome} = args;
  if (worker && action !== 'report') throw new Error('Workers may only report observations.');
  if (!worker) requireLead(ctx,scope,controller_id);
  const who = caller(ctx,scope,worker);
  const now = new Date().toISOString();
  if (action === 'register') {
    if (!categories.includes(category) || !['task','project'].includes(visibility)) throw new Error('Invalid resource category or visibility.');
    const descriptor = {category,name:field(args.name,80),operation:field(args.operation),method:field(args.method,320)};
    for (const key of ['access','cost']) if (args[key] !== undefined) descriptor[key] = field(args[key]);
    const key = 'res_' + randomUUID();
    ctx.db.prepare(`INSERT INTO resource_catalog(id,scope,project_id,visibility,descriptor,created_by,created_at)
      VALUES(?,?,?,?,?,?,?)`).run(key,scope,who.target.projectId,visibility,JSON.stringify(descriptor),controller_id,now);
    return {scope,id:key,visibility};
  }
  if (action === 'retire') {
    const result = ctx.db.prepare('UPDATE resource_catalog SET retired_at=? WHERE scope=? AND id=? AND retired_at IS NULL')
      .run(now,scope,field(id));
    if (!result.changes) throw new Error('Only the originating task can retire a registered resource.');
    return {scope,id,retired_at:now};
  }
  if (action !== 'report' || !outcomes.includes(outcome)) throw new Error('Invalid resource action or outcome.');
  if (!catalog(ctx,who,!worker).some(entry => entry.id === id)) throw new Error('Unknown resource in this task.');
  const role = worker ? workerRole(ctx,scope,worker.worker_id) ?? 'worker' : 'controller';
  const engine = who.run?.engine ?? ctx.db.prepare('SELECT engine FROM controllers WHERE scope=?').get(scope).engine;
  ctx.db.prepare(`INSERT INTO resource_observations(scope,resource_id,environment,role,actor,engine,run_id,outcome,evidence,observed_at)
    VALUES(?,?,?,?,?,?,?,?,?,?)`).run(scope,id,environment(),role,who.run?.name ?? controller_id,engine,
      who.run?.worker_id ?? null,outcome,field(args.evidence,400),now);
  return {scope,id,outcome,observed_at:now};
}

// A successful report is only a reason to revisit a deferred choice.
export function resourceSignal(db,scope,id) {
  return db.prepare(`SELECT seq,outcome FROM resource_observations
    WHERE scope=? AND resource_id=? AND environment=? ORDER BY seq DESC LIMIT 1`)
    .get(scope,id,environment());
}
