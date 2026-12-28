import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createStore, exportZipBuffer } from 'action-hub';

const server = fileURLToPath(new URL('../dist/server.mjs', import.meta.url));
const exec = promisify(execFile);
const failed = (error) => Number.isInteger(error.code) && error.code > 0;

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'hub import '));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 3 }));
  const store = createStore({ dataDir: path.join(root, 'library') });
  const env = {
    ACTION_HUB_HOME: store.dataDir, CODEX_HOME: path.join(root, '.codex'),
    HOME: root, USERPROFILE: root, TMPDIR: root, TEMP: root, TMP: root, PATH: root,
  };
  async function run(...args) {
    const { stdout } = await exec(process.execPath, [server, ...args], { cwd: root, env, timeout: 10_000 });
    return JSON.parse(stdout);
  }
  return { root, store, run };
}

test('standalone SKILL.md creates a verified Command without importing sibling files', async (t) => {
  const { root, store, run } = await fixture(t);
  const dir = path.join(root, 'unrelated project');
  const file = path.join(dir, 'SKILL.md');
  await fs.mkdir(dir);
  await fs.writeFile(file, '---\nname: my-name\ndescription: Demo\n---\n\nUse this.\n');
  await fs.writeFile(path.join(dir, 'private.txt'), 'not part of the Skill');
  const { items: [item] } = await run('import-preview', file);
  assert.equal(item.key, 'my-name');
  assert.equal(item.status, 'new');
  assert.equal(item.defaultMode, 'create-command');
  assert.deepEqual((await store.read()).actions, []);
  const result = await run('import-apply', file, 'my-name=create-command');
  assert.equal(result.imported, 1);
  assert.equal(result.conflicts, 0);
  const [action] = (await store.read()).actions;
  assert.equal(action.prompt, 'Use this.');
  assert.deepEqual(await fs.readdir(action.dir), ['SKILL.md']);
  assert.equal(result.verified[0].name, 'my-name');
  assert.equal(result.verified[0].mode, 'command');
  assert.deepEqual(result.verified[0].groups, action.groups);
});

test('folder resources survive import and replacement requires an explicit update', async (t) => {
  const { root, store, run } = await fixture(t);
  const source = createStore({ dataDir: path.join(root, 'source') });
  const { dir } = await source.create({ name: 'review', description: 'Check', prompt: 'Before' });
  await fs.writeFile(path.join(dir, 'notes.md'), 'reference');
  const result = await run('import-apply', dir, 'review=create-skill');
  assert.equal(result.verified[0].mode, 'skill');
  const [action] = (await store.read()).actions;
  assert.equal(await fs.readFile(path.join(action.dir, 'notes.md'), 'utf8'), 'reference');
  await source.update('review', { prompt: 'After' });
  assert.equal((await run('import-preview', dir)).items[0].status, 'update');
  await assert.rejects(run('import-apply', dir), failed);
  await assert.rejects(run('import-apply', dir, 'review=create-command'), failed);
  assert.equal((await store.read()).actions[0].prompt, 'Before');
  assert.equal((await run('import-apply', dir, 'review=update')).updated, 1);
  const [updated] = (await store.read()).actions;
  assert.equal(updated.prompt, 'After');
  assert.equal(updated.mode, 'skill');
});

test('overlong descriptions are rejected before the existing directory is replaced', async (t) => {
  const { root, store, run } = await fixture(t);
  await store.create({ name: 'review', description: 'Original', prompt: 'Before' });
  const file = path.join(root, 'SKILL.md');
  await fs.writeFile(file, '---\nname: review\ndescription: ' + 'x'.repeat(501) + '\n---\nAfter');
  await assert.rejects(run('import-apply', file, 'review=update'), /500/u);
  const [saved] = (await store.read()).actions;
  assert.equal(saved.description, 'Original');
  assert.equal(saved.prompt, 'Before');
});

test('ZIP rejects the reserved assistant name and skips unselected items', async (t) => {
  const { root, store, run } = await fixture(t);
  const source = createStore({ dataDir: path.join(root, 'source') });
  const reserved = 'action-import-assistant';
  for (const name of [reserved, 'selected', 'other']) await source.create({ name, description: name, prompt: name });
  const zip = path.join(root, 'actions.zip');
  await fs.writeFile(zip, (await exportZipBuffer(source, source.dataDir)).buffer);
  const { items } = await run('import-preview', zip);
  assert.deepEqual(items.find(item => item.name === reserved).modes, ['skip']);
  await assert.rejects(run('import-apply', zip, reserved + '=create-skill'), failed);
  const result = await run('import-apply', zip, 'selected=create-command');
  assert.equal(result.imported, 1);
  assert.equal(result.skipped, 2);
  assert.deepEqual((await store.read()).actions.map(item => item.name), ['selected']);
});
