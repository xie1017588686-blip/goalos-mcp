import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const cases = [
  {
    project: 'research', task: 'source-audit',
    goal: 'Identify when the sample opened. Distinguish the field log from the later digest.',
    source: 'Field log R7 records an opening on 3 May. The digest was issued on 9 May.',
    assignment: 'Compare the two source dates and cite the original.',
    rule: 'Use the field log for event dates.',
    change: 'For the public summary, lead with the opening and label the digest date separately.',
    defect: 'The opening uses the digest date. Check R7 and separate the dates.',
    old: 'The opening was on 9 May.', current: 'Field log R7 dates the opening to 3 May. The digest followed on 9 May.',
  },
  {
    project: 'handover', task: '交接核对', zh: true,
    goal: '整理展厅交接情况和未完成事项。',
    source: '交接单 17 号登记了展柜清点。备用钥匙仍待晚班管理员核对。',
    assignment: '逐项区分已经清点的物件和下一班待核事项。',
    rule: '保留交接单编号。',
    change: '改为晚班待办，写明备用钥匙由谁核对。',
    defect: '备用钥匙仍未核对，请按交接单改正，并写明责任人。',
    old: '展柜和备用钥匙已全部核对。', current: '交接单 17 号已登记展柜清点。晚班管理员须核对备用钥匙。',
  },
  {
    project: 'quote', task: 'quote-check',
    goal: 'Prepare a pickup estimate for one order.',
    source: 'Catalog Q4 lists 12 notebooks at 3 credits each and a single delivery fee of 5 credits.',
    assignment: 'Show the quantity and subtotal for pickup.',
    change: 'Switch from pickup to delivery. Include the one-time delivery fee.',
    defect: 'The estimate omits the delivery charge. Show it separately and revise the total.',
    rule: 'Keep delivery separate from the unit price.',
    old: 'Total 36 credits.', current: '12 × 3 = 36 credits, plus 5 for delivery. Total 41 credits.',
  },
  {
    project: 'holdout', task: '馆藏抽查', zh: true,
    goal: '核对植物标本的馆藏位置。',
    source: '登记簿注明松针标本在 C 区。',
    rule: '以登记簿为准。',
    old: '松针标本在 B 区。', current: '松针标本在 C 区。',
  },
];

// Record exactly what the runner supplies, then submit prewritten fixtures without grading them.
const probe = `
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
const scope = process.env.GOALOS_SCOPE;
const run = (command, args) => JSON.parse(execFileSync(process.execPath,
  ['--experimental-sqlite', process.argv[2], command, JSON.stringify({ scope, ...args })], { timeout: 10000 }));
writeFileSync('prompt.txt', readFileSync(0));
const submit = artifact_path => run('board-post', { kind: 'submission', text: 'Submitted ' + artifact_path, artifact_path });
const first = submit('draft-v1.md');
const linked = m => m.kind === 'review' && m.submission_id === first.submission_id;
const deadline = Date.now() + 10000;
while (!run('board-read', { since: first.head_seq }).messages.some(linked)) {
  if (Date.now() > deadline) throw new Error('Missing first review.');
  await delay(50);
}
submit('draft-v2.md');
`;

export function seed(root, cli) {
  const tasks = cases.map(({ project, task, zh, goal, source, assignment, rule, change, defect, old, current }) => {
    const prefix = 'LAB-' + project.toUpperCase() + '-';
    const base = path.join(root, 'TEST', project);
    const taskDirectory = path.join(project, zh ? '文档/任务记录' : 'docs/tasks', task);
    const dir = path.join(root, 'TEST', taskDirectory);
    const skills = path.join(base, '.goalos', 'skills');
    const brief = zh ? '需求说明.md' : 'brief.md';
    const board = zh ? '留言板.md' : 'board.md';
    mkdirSync(skills, { recursive: true });
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(base, zh ? '总览.md' : 'README.md'), '# ' + project + '\n');
    writeFileSync(path.join(skills, 'controller.md'), prefix + 'CONTROLLER ' + rule + '\n');
    writeFileSync(path.join(skills, 'executor.md'), prefix + 'EXECUTOR ' + rule + '\n');
    writeFileSync(path.join(dir, brief), prefix + 'BRIEF ' + goal + '\n\n' + source + '\n');
    writeFileSync(path.join(dir, zh ? '过程.md' : 'process.md'), zh ? '# 过程\n' : '# Process\n');
    writeFileSync(path.join(dir, board), zh ? '# 留言板\n' : '# Board\n');
    writeFileSync(path.join(dir, 'draft-v1.md'), prefix + 'OLD ' + old + '\n');
    writeFileSync(path.join(dir, 'draft-v2.md'), prefix + 'CURRENT ' + current + '\n');
    return { project, task, dir, taskDirectory, brief, board, prefix, assignment, change, defect };
  });
  const worker = path.join(root, 'probe.mjs');
  writeFileSync(worker, probe);
  writeFileSync(path.join(root, 'config.json'), JSON.stringify({
    workspaceRoot: 'TEST', runtimeRoot: '../runtime', workspaceView: true, lang: 'en',
    ui: { readOnly: true, port: 0 }, autoLearn: { enabled: false },
    boardRoutes: tasks.filter(t => t.assignment).map(({ taskDirectory }) => ({ taskDirectory })),
    engines: { probe: { command: process.execPath, argsPrefix: [worker, cli] } },
  }, null, 2));
  return tasks;
}
