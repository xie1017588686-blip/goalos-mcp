import assert from 'node:assert/strict';
import { test } from 'node:test';
import { movement, appendedLines, boardPosts } from '../src/ui/board-events.mjs';

test('animate new sends and returns only; ignore page load, repeat snapshots and edits', () => {
  const board = '# Board\n@writer draft\n';
  assert.deepEqual(appendedLines(null, board), []);
  assert.deepEqual(appendedLines('', '@writer draft\n'), ['@writer draft']);
  assert.deepEqual(appendedLines(board, board), []);
  assert.deepEqual(appendedLines(board, board.replace('draft', 'edit')), []);
  assert.deepEqual(appendedLines(board, board + 'writer submitted | draft.md\n').map(movement),
    [{ seat: 'writer', returning: true }]);
  assert.deepEqual(movement('@核验 请接单'), { seat: '核验', returning: false });
  assert.deepEqual(movement('核验交稿｜结果.md'), { seat: '核验', returning: true });
  assert.equal(movement('修改了进度文档'), null);
});

test('chat keeps signed paragraphs and does not assign unsigned dispatches to the recipient', () => {
  const text = '# Board\n@review 请核验\n核验交稿｜稿.md\n2026-11-28T10:00:00Z · writer\nOne\n\nTwo\n主控复核｜通过';
  const rows = boardPosts(text);
  assert.equal(rows.length, 4);
  assert.equal(rows[0].author, undefined);
  assert.equal(rows[1].author, '核验');
  assert.equal(rows[2].text, 'One\n\nTwo');
  assert.equal(rows[3].author, '主控');
});
