import { spawn } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { postMessage } from '../src/board.mjs';
import { stageCleanup } from '../src/cleanup.mjs';
import { claimController, parkHandoff } from '../src/handoff.mjs';
import { recordLearning } from '../src/learning.mjs';
import { dispatchWorker, stopWorker } from '../src/runner.mjs';
import { createUiServer } from '../src/ui.mjs';

const { values } = parseArgs({ options: { port: { type: 'string' }, smoke: { type: 'boolean' } } });
const port = values.smoke ? 0 : Number(values.port ?? 3847);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('--port must be an integer from 0 to 65535.');

const ids = ['anime-studio', 'web-portal'];
const overview = title => `# ${title}

查看本周任务、推进记录和待审产物。

> 先读任务的交付标准，再查看两版画面对比。

## 当前任务

| 文档 | 要点 |
| --- | --- |
| [任务 01](docs/tasks/task-01.md) | 验证首屏、交付可回看的两版示例 |
| [视觉规范](docs/flows/style-guide.md) | 核对间距、对比度和焦点顺序 |

## 验收顺序

1. 打开 [初稿](assets/render-v1.svg) 和 [修订稿](assets/render-v2.svg) 对照布局。
2. 在协作看板确认当前工位与待审项。
`;

function render(version) {
  const revised = version === 2;
  const focus = revised ? '#86a7fb' : '#e6a472';
  const panelX = revised ? 366 : 406;
  const panelWidth = revised ? 272 : 212;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 720 450">
  <rect width="720" height="450" fill="#111722"/>
  <rect x="29" y="29" width="662" height="392" rx="15" fill="#191f2d" stroke="#3c4558"/>
  <path d="M29 86H691" stroke="#3c4558"/>
  <circle cx="54" cy="58" r="5" fill="${focus}"/>
  <path d="M69 58h61m448 0h76" stroke="#738198" stroke-width="5" stroke-linecap="round"/>
  <text x="67" y="133" fill="${focus}" font-family="sans-serif" font-size="13" letter-spacing="3">版式预览 / 0${version}</text>
  <text x="64" y="188" fill="#f0f3fa" font-family="sans-serif" font-size="41" font-weight="700">雨后</text>
  <path d="M68 219h237m-237 19h184" stroke="#8792a7" stroke-width="5" stroke-linecap="round"/>
  <rect x="68" y="275" width="116" height="32" rx="6" fill="${focus}"/>
  <rect x="${panelX}" y="124" width="${panelWidth}" height="216" rx="12" fill="#242c40"/>
  <circle cx="${revised ? 542 : 560}" cy="189" r="29" fill="${focus}"/>
  <path d="M${panelX + 10} 310l69-88 48 51 31-35 ${panelWidth - 168} 72z" fill="#586784"/>
  <path d="M68 367h585" stroke="#3c4558"/>
  <path d="M68 386h83m15 0h45" stroke="#738198" stroke-width="4" stroke-linecap="round"/>
</svg>\n`;
}

function seedFiles(root) {
  const put = (name, text) => {
    const file = path.join(root, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
    return file;
  };
  for (const [i, id] of ids.entries()) {
    put(`${id}/README.md`, overview(i ? '网站工作台' : '动画制作工作台'));
    put(`${id}/docs/tasks/task-01.md`, '# 首屏布局验收\n\n检查首屏布局，保留初稿与修订稿。\n\n- [x] 整理[视觉规范](../flows/style-guide.md)\n- [x] 保存版式初稿\n- [x] 提交[修订稿](../../assets/render-v2.svg)\n- [ ] 核对两版留白和焦点顺序\n- [ ] 登记验收结论\n\n[回到工作台总览](../../README.md)\n');
    put(`${id}/docs/flows/style-guide.md`, '# 视觉规范\n\n默认画布使用 `#0f1115`。\n\n```json\n{ "spacing": 8, "accent": "#4c8df6" }\n```\n');
    put(`${id}/docs/flows/palette.json`, '{\n  "canvas": "#0f1115",\n  "accent": "#4c8df6"\n}\n');
    put(`${id}/assets/render-v1.svg`, render(1));
    put(`${id}/assets/render-v2.svg`, render(2));
  }
  put('sample-worker.mjs', `const mode = process.argv[2];
console.log(mode === 'render' ? '渲染工位已就绪，等待停止。' : '复核工位已启动。');
if (mode === 'render') setInterval(() => console.log('渲染预览帧'), 3000);
else setTimeout(() => console.log('两版画面已对照。'), 3000);
`);
  put('runtime/temp/anime-studio/preview-draft.txt', '已由修订稿替代的演示文件。\n');
  return put('config.json', JSON.stringify({
    lang: 'zh', workspaceRoot: '.', runtimeRoot: 'runtime',
    projects: Object.fromEntries(ids.map(id => [id, {
      root: id, overview: `${id}/README.md`, sections: [
        { id: 'tasks', label: '任务记录', path: `${id}/docs/tasks` },
        { id: 'flows', label: '流程规范', path: `${id}/docs/flows` },
        { id: 'renders', label: '画面对比', path: `${id}/assets`, view: 'gallery' },
      ],
    }])),
    gpuLocks: ['preview'],
    engines: Object.fromEntries(['render', 'review'].map(mode => [mode, {
      command: process.execPath, argsPrefix: [path.join(root, 'sample-worker.mjs'), mode],
    }])),
  }));
}

function seedBoard(ctx) {
  const [scope, other] = ids;
  claimController(ctx, { scope, engine: 'demo', controller_id: 'studio-controller' });
  claimController(ctx, { scope: other, engine: 'demo', controller_id: 'web-controller' });
  parkHandoff(ctx, { scope, reason: '下一班先核对修订稿，再确认首屏版式。' });
  postMessage(ctx, { scope, text: '初稿与修订稿均可查看。', artifact_path: path.join(ctx.config.workspaceRoot, scope, 'assets/render-v1.svg'), artifact_caption: '版式初稿' });
  postMessage(ctx, { scope, text: '修订稿调整了画面重心与留白。', artifact_path: path.join(ctx.config.workspaceRoot, scope, 'assets/render-v2.svg'), artifact_caption: '版式修订稿' });
  postMessage(ctx, { scope, sender: 'owner', sender_role: 'owner', kind: 'owner_note', text: '保留两版，验收时对照画面重心。' });
  postMessage(ctx, { scope: other, text: '首屏验收规范已整理。' });
  stageCleanup(ctx, {
    scope, batch_name: 'preview-draft', reason: '修订稿已接替临时预览。',
    paths: [path.join(ctx.config.tempRoot, scope, 'preview-draft.txt')],
  });
  for (const [i, pattern] of ['保留可对照的版本', '检查回复前先读回执'].entries()) {
    recordLearning(ctx, {
      scope, role: i ? 'executor' : 'verifier', pattern,
      when_it_happens: i ? '工位报告任务已完成。' : '同一画面有多个候选版本。',
      bad_example: i ? '只看派单状态就汇报。' : '让新文件覆盖旧文件。',
      good_example: i ? '打开对应工位的交差回执。' : '用独立文件名保存两版。',
      check_how: i ? '核对工位编号与产物位置。' : '在画廊用方向键切换版本。',
      scope_limit: i ? '适用于运行本地工位的任务。' : '适用于需要人工对比的图像。',
      evidence_path: 'docs/tasks/task-01.md', verified_status: i ? 'unverified' : 'verified',
    });
  }
}

async function sqliteContext() {
  try { return (await import('../src/db.mjs')).createContext; }
  catch (error) {
    if (error.code !== 'ERR_UNKNOWN_BUILTIN_MODULE' || process.execArgv.includes('--experimental-sqlite')) throw error;
    const child = spawn(process.execPath, ['--experimental-sqlite', fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: 'inherit' });
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => child.kill(signal));
    child.once('exit', code => { process.exitCode = code ?? 1; });
  }
}

async function main(createContext) {
  const parent = path.join(tmpdir(), 'goalos-mcp-demo');
  mkdirSync(parent, { recursive: true });
  if (!lstatSync(parent).isDirectory()) throw new Error('Expected a demo directory.');
  const root = mkdtempSync(path.join(parent, 'workspace-'));
  let ctx;
  let server;
  const workers = [];
  try {
    ctx = createContext(seedFiles(root));
    seedBoard(ctx);
    const job = { scope: ids[0], prompt: '运行本地预览，检查首屏布局。', gpu_lock: 'preview' };
    workers.push(dispatchWorker(ctx, { ...job, name: 'render-preview', engine: 'render' }));
    workers.push(dispatchWorker(ctx, { ...job, name: 'review-layout', engine: 'review' }));
    const listening = await createUiServer(ctx, { port });
    server = listening.server;
    if (values.smoke) {
      const signal = AbortSignal.timeout(5000);
      const [html, data] = await Promise.all(['/','/api/snapshot'].map(url => fetch(listening.url + url, { signal })));
      if (!html.ok || !(await html.text()).includes('name="goalos-token"') || !data.ok || (await data.json()).projects.length !== ids.length) {
        throw new Error('Demo smoke check failed.');
      }
    } else {
      console.log(`GoalOS 工作台 ${listening.url}`);
      await new Promise(resolve => {
        process.once('SIGINT', resolve);
        process.once('SIGTERM', resolve);
      });
    }
  } finally {
    if (server) await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    if (ctx) {
      for (const worker of workers.toReversed()) {
        try { await stopWorker(ctx, worker); }
        catch (error) { if (error.status !== 409) throw error; }
      }
      ctx.close();
    }
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
  if (values.smoke) console.log('OK');
}

const createContext = await sqliteContext();
if (createContext) await main(createContext);
