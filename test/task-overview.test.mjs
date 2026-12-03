import assert from 'node:assert/strict';
import { test } from 'node:test';
import { overviewGoal, taskOverview } from '../src/task-overview.mjs';

test('task overview keeps runtime, checklist, and unresolved evidence independent', () => {
  const goal = overviewGoal('- 阶段决策（经确认）：先做 **搭建测试底座**，交付验证原件。');
  assert.equal(goal.title, '搭建测试底座');
  assert.equal(goal.fromProcess, true);
  const time = (minute) => `2026-01-01T08:${minute}:00Z`;
  const activity = {
    runs: [
      { id: 'wrk_running', seat: 'runner', state: 'running', startedAt: time('03') },
      { id: 'wrk_finished', seat: 'past', state: 'completed', startedAt: time('00') },
      { id: 'wrk_uncertain', seat: 'unknown', state: 'unconfirmed', startedAt: time('00') },
    ],
    steps: [
      { source:'过程.md', section:'当前步骤', number:'1', title:'初始化', state:'checked' },
      { source:'过程.md', section:'当前步骤', number:'2', title:'交付', state:'pending' },
      { source:'过程.md', section:'当前步骤', number:'3', title:'复看原件', state:'unverified' },
    ],
    historicalPlans: [{ source: '过程.md', section: '历史步骤' }],
  };
  const events = [
    { id:'old-note', author:'runner', kind:'progress', time:time('02') },
    { id:'sticky', author:'runner', kind:'blocked', step:'1', time:time('04') },
    { id:'back', author:'runner', kind:'recovered', step:'1', time:time('05') },
    { id:'current', author:'runner', kind:'blocked', step:'2', time:time('06') },
    { id:'old-wait', kind:'timeout', workerId:'wrk_finished', time:time('02') },
    { id:'new-wait', kind:'timeout', workerId:'wrk_running', time:time('07') },
  ];
  const first = taskOverview(activity, events, goal);
  assert.deepEqual(first.completion, { basis:'checklist', completed:1, total:2, source:'过程.md' });
  assert.deepEqual(first.issues, ['current','new-wait']);
  assert.deepEqual(first.active.map(run=>[run.id,run.latest]), [['wrk_running','current']]);
  assert.equal(taskOverview(activity, events.slice(0,1), goal).active[0].latest, null);

  activity.outputs = [{ state:'submitted' }, { state:'accepted' }, { state:'pending' }];
  assert.deepEqual(taskOverview(activity, events, goal).completion, first.completion);
  assert.deepEqual(first.historicalPlans, activity.historicalPlans);
});
