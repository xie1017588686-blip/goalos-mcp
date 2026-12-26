import { readFileSync } from 'node:fs';

const STATIC = {
  '/symbols.svg': ['symbols.svg','image/svg+xml'],
  '/studio.css': ['studio.css','text/css'],
  '/goal-art.svg': ['goal-art.svg','image/svg+xml'],
  '/agents.svg': ['agents.svg','image/svg+xml'],
  '/': ['index.html', 'text/html'], '/style.css': ['style.css', 'text/css'],
  '/app.js': ['app.js', 'text/javascript'],
  '/workspace.js': ['workspace.js', 'text/javascript'],
  '/workspace.css': ['workspace.css', 'text/css'], '/portraits.webp': ['portraits.webp', 'image/webp'],
  '/portraits-team.webp': ['portraits-team.webp', 'image/webp'],
  '/board-events.mjs': ['board-events.mjs', 'text/javascript'],
  '/overview.js':['overview.js','text/javascript'],
  '/navigation-view.js':['navigation-view.js','text/javascript'],
  '/activity.js': ['activity.js','text/javascript'],
  '/collaboration-view.js': ['collaboration-view.js', 'text/javascript'],
  '/relationship-graph.js': ['relationship-graph.js', 'text/javascript'],
  '/collaboration.css': ['collaboration.css', 'text/css'],
  '/dialogue-view.js': ['dialogue-view.js', 'text/javascript'],
  '/resource-view.js': ['resource-view.js','text/javascript'],
  '/learning-view.js': ['learning-view.js', 'text/javascript'],
  '/project-view.js': ['project-view.js', 'text/javascript'],
  '/task-overview.css': ['task-overview.css', 'text/css'],
};

const STUDIO = {
  '/studio':['atelier/home.html','text/html'],
  '/atelier/home.css':['atelier/home.css','text/css'],
  '/atelier/home.js':['atelier/home.js','text/javascript'],
  ...Object.fromEntries(['day','night','empty-day','empty-night','paper'].map(name=>['/atelier/'+name+'.webp',['atelier/'+name+'.webp','image/webp']])),
};

export function loadAssets(config, csrfToken) {
  return Object.fromEntries(Object.entries(config.workspaceView ? {...STATIC,...STUDIO} : STATIC).map(([route, [file, type]]) => {
    const asset = route === '/' && config.workspaceView ? 'workspace.html' : file;
    let source = readFileSync(new URL(asset, import.meta.url), type.startsWith('image/') ? undefined : 'utf8');
    if (type === 'text/html' && config.lang === 'en') source = source.replace('lang="zh-CN"', 'lang="en"');
    return [route, { type, source: type === 'text/html' ? source.replace('</head>',
      `  <meta name="goalos-token" content="${csrfToken}">\n</head>`) : source }];
  }));
}
