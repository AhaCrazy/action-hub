import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createStore, writeSkillDir } from 'action-hub';

const server = fileURLToPath(new URL('../dist/server.mjs', import.meta.url));
const skill = { name: 'check-dialog', description: '检查弹窗', prompt: 'Private body', mode: 'skill', groups: ['common'] };

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'hub session '));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 3 }));
  const store = createStore({ dataDir: path.join(root, 'hub') });
  const env = {
    ACTION_HUB_HOME: store.dataDir, CODEX_HOME: path.join(root, '.codex'),
    HOME: root, USERPROFILE: root, TMPDIR: root, TEMP: root, TMP: root, PATH: root,
  };
  await fs.mkdir(env.CODEX_HOME);
  const event = { hook_event_name: 'SessionStart', session_id: 'test', source: 'startup', cwd: root };
  function run(input = JSON.stringify(event)) {
    const output = execFileSync(process.execPath, [server, 'session-start'], {
      cwd: root, env, input, encoding: 'utf8', timeout: 10_000, windowsHide: true,
    });
    return JSON.parse(output.trim() || '{}');
  }
  return { store, run, event };
}

test('SessionStart lists only global Skill metadata without updating the library or counting usage', async (t) => {
  const { store, run } = await fixture(t);
  const { dir } = await store.create(skill);
  await fs.writeFile(path.join(dir, 'secret.txt'), 'Private resource');
  await store.create({ ...skill, name: 'project-only', description: 'Restricted', groups: [] });
  await store.create({ ...skill, name: 'private-command', description: 'Draft only', mode: 'command' });
  await store.create({ ...skill, name: 'action-import-assistant', description: 'Shadowed' });
  const state = await fs.readFile(store.filePath(), 'utf8');
  const marker = path.join(store.dataDir, '.layout-v1');
  await fs.unlink(marker);

  const output = run();
  const { hookEventName, additionalContext } = output.hookSpecificOutput;
  assert.equal(hookEventName, 'SessionStart');
  assert.match(additionalContext, /check-dialog/u);
  assert.match(additionalContext, /检查弹窗/u);
  assert.match(additionalContext, /action_hub_read_skill/u);
  assert.doesNotMatch(JSON.stringify(output), /Private body|secret\.txt|Private resource|project-only|Restricted|private-command|Draft only|Shadowed|action-import-assistant/u);
  assert.equal(await fs.readFile(store.filePath(), 'utf8'), state);
  await assert.rejects(fs.stat(marker), { code: 'ENOENT' });
});

test('SessionStart leaves an absent library untouched and ignores malformed or unrelated events', async (t) => {
  const { store, run, event } = await fixture(t);
  assert.deepEqual(run(), {});
  await assert.rejects(fs.stat(store.dataDir), { code: 'ENOENT' });
  await store.create(skill);
  assert.deepEqual(run('{'), {});
  assert.deepEqual(run(JSON.stringify({ ...event, hook_event_name: 'Stop' })), {});
});

test('SessionStart bounds long descriptions and the entire catalog in UTF-8 bytes', async (t) => {
  const { store, run } = await fixture(t);
  const state = await store.readState();
  for (let i = 0; i < 40; i++) {
    const name = 'skill-' + i;
    await writeSkillDir(path.join(store.libraryDir(), name), {
      name, description: '界'.repeat(180) + 'TRUNCATED', body: skill.prompt,
    });
    state.entries[name] = { mode: 'skill', groups: ['common'] };
  }
  await fs.writeFile(store.filePath(), JSON.stringify(state));
  const { additionalContext } = run().hookSpecificOutput;
  assert.match(additionalContext, /skill-\d+/u);
  assert.doesNotMatch(additionalContext, /TRUNCATED/u);
  assert.ok(Buffer.byteLength(additionalContext) <= 6000);
});
