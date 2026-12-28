import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_GROUP_ID, mergeActions, readSkillDir } from 'action-hub';

export const ASSISTANT = 'action-import-assistant';
const legacy = 'skill-import-assistant';

// The installed server and the packaged Command live side by side. Do not
// copy the platform-specific prompt into the portable user library.
const dir = fileURLToPath(new URL('./builtin-actions/' + ASSISTANT + '/', import.meta.url));
const skill = await readSkillDir(dir);
if (skill.error || skill.name !== ASSISTANT) throw new Error('内置导入助手无效。' + skill.error);
const home = path.resolve(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'));
const cli = fileURLToPath(import.meta.url);
const relative = path.relative(home, cli);
const script = relative.startsWith('..') || path.isAbsolute(relative)
  ? cli : '$CODEX_HOME/' + relative.split(path.sep).join('/');
const prompt = skill.body.replace('{{import_cli}}', () => script);

export async function seedAssistant(store) {
  const state = await store.readState();
  // An actual library folder with the old name belongs to the user.
  if (state.entries[legacy] && !existsSync(path.join(store.libraryDir(), legacy))) {
    await store.renameStateEntry(legacy, ASSISTANT);
  } else if (!Object.keys(state.entries).length && state.groups.length === 1
      && state.groups[0].id === DEFAULT_GROUP_ID && !(await store.readLibrary()).skills.length) {
    await store.setActionGroups(ASSISTANT, [DEFAULT_GROUP_ID]);
  }
}

export async function readCatalog(store) {
  const data = await store.read();
  const entry = data.state.entries[ASSISTANT];
  const assistant = {
    id: ASSISTANT, name: ASSISTANT, description: skill.description, prompt,
    argsHint: '提示词、SKILL.md、Skill 目录或 ZIP 的路径', mode: 'command', builtin: true,
    pinned: entry?.pinned === true, groups: entry?.groups ?? [],
    usage: entry?.usage ?? { count: 0, lastAt: 0 }, resources: [],
  };
  // The packaged Command wins even if a same-name Skill exists on disk.
  return { ...data, actions: mergeActions(data.actions, [assistant]) };
}
