import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// A blank desktop draft has no project-bearing MCP context. Ask Windows
// for an exact match against known project controls, never for window text.
export function composerLabels(projects) {
  const labels = new Map(['选择项目', '選擇項目', '選擇專案', 'Choose project'].map((key) => [key, null]));
  for (const { label } of projects) {
    if (!label || /[\r\n]/u.test(label)) continue;
    for (const prefix of ['切换项目：', '更改项目：', '更改項目：', '變更專案：', 'Change project: ']) {
      labels.set(prefix + label, label);
    }
  }
  return labels;
}

export async function composerProject(projects) {
  if (process.platform !== 'win32') return;
  const labels = composerLabels(projects);
  const names = [...labels.keys()];
  const reader = fileURLToPath(new URL('ComposerProject.exe', import.meta.url));
  return new Promise((resolve) => {
    const child = execFile(reader, [], { windowsHide: true, timeout: 2000 }, (error, output) => {
      resolve(error || !/^\d+$/u.test(output) ? undefined : labels.get(names[Number(output)]));
    });
    child.stdin.on('error', () => resolve(undefined));
    child.stdin.end(names.join('\n'));
  });
}
