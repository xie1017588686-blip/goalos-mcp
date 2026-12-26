#!/usr/bin/env node
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {loadConfig} from '../src/config.mjs';
import {backup,recover,checkpoint,offlineRead} from '../src/recovery.mjs';
const [op,a,b,c]=process.argv.slice(2);
function main() {
  if(op==='recover') return recover(a,b,c);
  const config=loadConfig(a);
  if(op==='read') return offlineRead(config,b);
  if(op==='backup') return backup(config,b);
  if(op==='checkpoint') {
    const db=new DatabaseSync(join(config.runtimeRoot,'state','workbench.sqlite'),{readOnly:true});
    try {return checkpoint({db,config},b);} finally {db.close();}
  }
  throw Error('read|checkpoint CONFIG SCOPE, backup CONFIG NEW_DIR, recover BACKUP_DIR NEW_DIR SHA256');
}
try {console.log(JSON.stringify(main(),null,2));}
catch(e) {console.error(e.message);process.exitCode=1;}
