import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { requireDirectory } from '../src/temp-recovery-fs.mjs';

test('attribute inspection accepts plain directories and refuses native junctions in the tree', {skip:process.platform!=='win32'}, t=>{
  const root=mkdtempSync(path.join(tmpdir(),'goalos-native-attributes-'));
  const plain=path.join(root,'plain');
  const target=path.join(root,'target');
  mkdirSync(plain);
  mkdirSync(target);
  writeFileSync(path.join(target,'do-not-move.txt'),'protected target fixture');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  assert(requireDirectory(plain,{tree:true}).isDirectory());
  symlinkSync(target,path.join(plain,'linked'),'junction');
  assert.throws(()=>requireDirectory(plain,{tree:true}),/reparse_point/);
  assert.throws(()=>requireDirectory(path.join(plain,'linked')),/not_plain_directory|reparse_point/);
});
