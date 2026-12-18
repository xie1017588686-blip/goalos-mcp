import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startTempRecovery } from './temp-recovery.mjs';
import { startBoardWatch } from './board-watch.mjs';
import { startHubTransport } from './github-messaging.mjs';
import { startStatusNoticeConsumer } from './status-notices.mjs';

function alive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}
export function watchHealth(ctx) {
  const row = ctx.db.prepare('SELECT pid,state,tick,error FROM watch_service WHERE id=1').get();
  if (!row) return { state: 'offline' };
  const stale = Date.now() - row.tick > (row.state === 'starting' ? 15000 : 6000);
  if (stale || (row.pid && !alive(row.pid))) return { state: 'offline' };
  return row;
}
function reserve(ctx,recover=false) {
  ctx.db.exec('BEGIN IMMEDIATE');
  try {
    let token;
    const state=watchHealth(ctx).state;
    if (state === 'offline' || (recover && state==='degraded')) {
      token = randomUUID();
      ctx.db.prepare("INSERT OR REPLACE INTO watch_service VALUES(1,?,0,'starting',?,'')").run(token,Date.now());
    }
    ctx.db.exec('COMMIT');
    return token;
  } catch (error) { ctx.db.exec('ROLLBACK'); throw error; }
}
export function launchWatcher(ctx) {
  const token = reserve(ctx,true);
  if (!token) return watchHealth(ctx);
  const cli = fileURLToPath(new URL('../bin/goalos-mcp.mjs',import.meta.url));
  const child = spawn(process.execPath,[cli,'--config',ctx.config.configPath,'watch-board'],{
    windowsHide:true, stdio:'ignore', detached:process.platform !== 'win32',
    env:{...process.env,GOALOS_WATCH_LEASE:token}
  });
  child.once('error',()=>{if(ctx.db.isOpen)ctx.db.prepare('DELETE FROM watch_service WHERE token=?').run(token);});
  child.unref();
  return watchHealth(ctx);
}
export function serveWatcher(ctx) {
  const token = process.env.GOALOS_WATCH_LEASE || reserve(ctx);
  const owns = () => !!ctx.db.prepare('SELECT 1 FROM watch_service WHERE token=?').get(token);
  if (!token || !owns()) {ctx.close(); return;}
  const beat = error => ctx.db.prepare('UPDATE watch_service SET state=?,pid=?,tick=?,error=? WHERE token=?')
    .run(error?'degraded':'online',process.pid,Date.now(),error,token);
  let stop;
  try { stop=startBoardWatch(ctx, e=>console.log(JSON.stringify(e)),beat,owns); }
  catch (error) {
    ctx.db.prepare('DELETE FROM watch_service WHERE token=?').run(token);ctx.close();throw error;
  }
  const stopHub=startHubTransport(ctx,owns,e=>console.error(JSON.stringify(e)));
  const stopNotices = startStatusNoticeConsumer(ctx, owns, event => console.error(JSON.stringify(event)));
  const stopTempRecovery = startTempRecovery(ctx, token, event => console.error(JSON.stringify(event)));
  const shutdown=()=>{
    stopTempRecovery();
    stopNotices();
    stopHub();
    clearInterval(guard);stop();
    ctx.db.prepare('DELETE FROM watch_service WHERE token=?').run(token);
    if(!ctx.activeProcesses.size)ctx.close();
  };
  const guard=setInterval(()=>{if(!owns())shutdown();},2000);
  process.once('SIGINT',shutdown);process.once('SIGTERM',shutdown);
  console.log(JSON.stringify({status:'watching',routes:ctx.config.boardRoutes.length}));
}
