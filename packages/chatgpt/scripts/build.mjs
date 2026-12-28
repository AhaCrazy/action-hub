import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const { version } = JSON.parse(await readFile('package.json', 'utf8'));
const ui = await build({
  stdin: {
    contents: `import { start } from './bridge.js';
      start(${JSON.stringify(version)}).catch((error) => {
        document.getElementById('app').textContent = '无法连接 Action Hub。' + error.message;
      });`,
    resolveDir: process.cwd(),
  },
  bundle: true, platform: 'browser', target: 'es2022', minify: true, write: false,
  drop: ['console'], metafile: true,
});
const css = (await Promise.all(['style', 'search', 'library', 'scopes'].map(
  (name) => readFile('ui/' + name + '.css', 'utf8'),
))).join('\n');
const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Action Hub</title><style>${css}</style></head>
<body data-surface=""><main id="app">正在连接 Action Hub…</main>
<script>${ui.outputFiles[0].text}</script></body></html>\n`;

await mkdir('dist/.codex-plugin', { recursive: true });
if (process.platform === 'win32') {
  const framework = path.join(process.env.SystemRoot, 'Microsoft.NET', 'Framework', 'v4.0.30319');
  execFileSync(path.join(framework, 'csc.exe'), [
    '/nologo', '/optimize+', '/out:' + path.join('dist', 'ComposerProject.exe'),
    ...['UIAutomationClient', 'UIAutomationTypes', 'WindowsBase'].map((name) =>
      '/reference:' + path.join(framework, 'WPF', name + '.dll')),
    path.join('server', 'ComposerProject.cs'),
  ], { windowsHide: true, stdio: 'inherit' });
}
const assistant = 'builtin-actions/action-import-assistant';
await mkdir('dist/' + assistant, { recursive: true });
const manifest = JSON.parse(await readFile('plugin.json', 'utf8'));
// The compatible .mcp.json format leaves relative args and ${PLUGIN_ROOT}
// untouched. Omit cwd to inherit the session directory, including before
// thread/read is available, and bootstrap only the installed package.
const marketplace = JSON.parse(await readFile('../../.agents/plugins/marketplace.json', 'utf8'));
const mcp = JSON.parse(await readFile('mcp.json', 'utf8'));
mcp.mcpServers[manifest.name].args = [
  '--input-type=module', '--eval', await readFile('server/launch.mjs', 'utf8'),
  [marketplace.name, manifest.name, version].join('/'),
];
const [server] = await Promise.all([
  build({
    entryPoints: ['server/index.js'], outfile: 'dist/server.mjs', bundle: true, metafile: true,
    platform: 'node', target: 'node20', format: 'esm', minify: true,
    banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
  }),
  writeFile('dist/.codex-plugin/plugin.json', JSON.stringify({ ...manifest, version }, null, 2) + '\n'),
  writeFile('dist/.mcp.json', JSON.stringify(mcp, null, 2) + '\n'),
  copyFile(assistant + '/SKILL.md', 'dist/' + assistant + '/SKILL.md'),
  copyFile('../dsh/icon.svg', 'dist/icon.svg'),
  copyFile('../../LICENSE', 'dist/LICENSE'),
  writeFile('dist/app.html', html),
]);

// The installable package is self-contained, including dependency notices.
const packages = new Set();
for (const output of Object.values({ ...ui.metafile.outputs, ...server.metafile.outputs })) {
  for (const file of Object.keys(output.inputs)) {
    const root = file.match(/^.*node_modules\/(?:@[^/]+\/)?[^/]+/u)?.[0];
    if (root) packages.add(root);
  }
}
const notices = await Promise.all([...packages].sort().map(async (root) => {
  const { name, version } = JSON.parse(await readFile(root + '/package.json', 'utf8'));
  const filename = (await readdir(root)).find((file) => /^license(\.txt|\.md)?$/iu.test(file));
  const license = await readFile(root + '/' + filename, 'utf8');
  return name + ' ' + version + '\n\n' + license.trim().replace(/[ \t]+$/gmu, '');
}));
await writeFile('dist/THIRD-PARTY-NOTICES.txt', notices.join('\n\n') + '\n');
