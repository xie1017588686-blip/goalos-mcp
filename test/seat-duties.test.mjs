import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { seatDuties } from '../src/seat-duties.mjs';

const original = '留言板.md';
const day = '2026-12-04';
const note = (minute, author, body) => `${day}T04:${minute}:00.000Z · ${author}\n${body}`;
const dispatch = (minute, seat, id) => note(minute, 'controller', `已通过 codex 派发工位“${seat}” (${id})。`);
const project = (records, extras = {}) => seatDuties({
  source: original, board: records.join('\n\n'), workers: [], briefs: [], claims: [], replyRuns: new Map(), ...extras,
});

test('the verified seat owns a Markdown acknowledgment despite the model alias in its text', () => {
  const action = '**demo-sol-high｜执行签收**　接手步骤 1「消息」与步骤 2「发送与续办」，在本单目录内交候选。';
  const marker = Buffer.from(JSON.stringify({
    body_lines: 1, body_sha256: createHash('sha256').update(action).digest('hex'),
    created_at: day + 'T04:01:00.000Z', sender: '提醒', verified_worker: true, worker_id: 'wrk_alarm',
  })).toString('base64url');
  const duty = project([
    dispatch('00', '提醒', 'wrk_alarm'),
    note('01', '提醒', action + '\n<!-- goalos:post ' + marker + ' -->'),
    note('02', '提醒', '阶段 1 交件《消息.md》。'),
  ]).get('提醒');
  assert.deepEqual(duty, { text: '负责步骤 1「消息」与步骤 2「发送与续办」', source: original, anchor: action });
});

test('a late reply and repair leave the initial duty intact; an authorized explicit change replaces it', () => {
  const first = '签收 S04。做完整面馆、主桌汤面与正反打。';
  const board = [
    dispatch('00', '面馆', 'wrk_first'),
    note('01', 'Codex（面馆，wrk_first）', first),
    note('02', 'Owner', '@面馆 现在做到哪里了'),
    dispatch('02', '面馆', 'wrk_reply'),
    note('03', 'Codex（面馆，wrk_reply）', '签收。做一份状态说明。'),
    dispatch('04', '面馆', 'wrk_repair'),
    note('05', 'Codex（面馆，wrk_repair）', '签收 S04 返修。只补本岗机位、热汽和门口冷光。'),
    note('06', '别的工位', '@面馆 改派职责｜核验动画。'),
  ];
  const settings = { replyRuns: new Map([['wrk_reply', {}]]) };
  assert.equal(project(board, settings).get('面馆').anchor, first);
  const change = '@面馆 改派职责｜核验面馆镜头。';
  assert.equal(project([...board, note('07', 'Owner', change)], settings).get('面馆').anchor, change);
  assert.equal(project([dispatch('02', '面馆', 'wrk_reply'), board[4]], settings).get('面馆'), null);
});

test('a declared brief is scoped to a registered seat, and a generic name, a path and a mismatched run stay unverified', () => {
  const line = '- 卧室资产岗：2017年租住卧室，找床品和晨窗资料。交资产稿。';
  const duties = project([
    dispatch('00', '卧室资产', 'wrk_room'), dispatch('01', '其他', 'wrk_other'),
    dispatch('02', '路径', 'wrk_path'), dispatch('03', 'worker', 'wrk_generic'),
    note('04', 'Codex（其他，wrk_room）', '签收。制作模型。'),
    note('05', '路径', '签收。工作区 E:/notes。'),
    note('06', 'worker', '签收。复核候选。'),
  ], { briefs: [{ file: '参考/取证任务书.md', text: line }] });
  assert.deepEqual(duties.get('卧室资产'), {
    text: '2017年租住卧室，找床品和晨窗资料', source: '参考/取证任务书.md', anchor: line,
  });
  assert.equal(duties.get('其他'), null);
  assert.equal(duties.get('路径'), null);
  assert.equal(duties.get('worker'), null);
  assert.equal(project([dispatch('00', '卧室资产', 'wrk_room')]).get('卧室资产'), null);
});
