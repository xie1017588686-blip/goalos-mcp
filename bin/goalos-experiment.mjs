// Standalone lab only. A separate local store, no board access or permissions.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { appendExperiment,experimentLog } from '../src/experiments.mjs';
function verify({document,anchor,sha256}) {
  const data=readFileSync(document);
  const digest=createHash('sha256').update(data).digest('hex');
  if((sha256!==undefined && sha256!==digest)||typeof anchor!=='string'||!anchor.trim()||!data.includes(anchor))
    throw Error('Check original and anchor');
  return {document,anchor,sha256:digest};
}
const db=new DatabaseSync('experiments.sqlite');
try {
  const args={...JSON.parse(readFileSync(0,'utf8')),scope:'lab',controller_id:'local'};
  console.log(JSON.stringify(args.phase?appendExperiment(db,args,()=>verify):experimentLog(db,args,verify)));
} finally {db.close();}
