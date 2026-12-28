import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createStore } from '../src/store.js';
import { exportZipBuffer, previewFolder, previewZipBuffer, applyFolderPlan, applyZipPlan } from '../src/bundle.js';

async function writeSkill(root, name, body = 'Do it.') {
  const dir = path.join(root, name);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: demo ${name}\n---\n\n${body}\n`);
  return dir;
}

test('previews and imports a standard skill folder', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'ah-bundle-'));
  const dataDir = path.join(base, 'data');
  const source = path.join(base, 'source');
  await writeSkill(source, 'standard-demo');
  const store = createStore({ dataDir });
  const preview = await previewFolder(store, dataDir, source);
  assert.equal(preview.items.length, 1);
  assert.equal(preview.items[0].status, 'new');
  assert.equal(preview.items[0].defaultMode, 'create-command');
  assert.deepEqual(preview.items[0].modes, ['create-command', 'create-skill', 'skip']);
  const result = await applyFolderPlan(store, dataDir, source, [{ key: 'standard-demo', mode: 'create' }], []);
  assert.equal(result.imported, 1);
  const action = (await store.read()).actions[0];
  assert.equal(action.name, 'standard-demo');
  assert.equal(action.mode, 'command');
  const skill = await fs.readFile(path.join(dataDir, 'library', 'standard-demo', 'SKILL.md'), 'utf8');
  assert.match(skill, /name: standard-demo/u);
});

test('imports a new Action as a Skill when requested', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'ah-bundle-'));
  const dataDir = path.join(base, 'data');
  const source = path.join(base, 'source');
  await writeSkill(source, 'skill-demo');
  const store = createStore({ dataDir });
  const result = await applyFolderPlan(store, dataDir, source, [{ key: 'skill-demo', mode: 'create-skill' }], []);
  assert.equal(result.imported, 1);
  assert.equal((await store.read()).actions[0].mode, 'skill');
});

test('exports a standard directory and re-imports it', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'ah-bundle-'));
  const dataDir = path.join(base, 'data');
  const source = path.join(base, 'source');
  await writeSkill(source, 'roundtrip');
  await fs.writeFile(path.join(source, 'roundtrip', 'notes.md'), 'resource');
  const store = createStore({ dataDir });
  await applyFolderPlan(store, dataDir, source, [{ key: 'roundtrip', mode: 'create' }], []);
  const zipped = await exportZipBuffer(store, dataDir);
  assert.ok(zipped.buffer.length > 20);
  const other = createStore({ dataDir: path.join(base, 'other') });
  const preview = await previewZipBuffer(other, path.join(base, 'other'), zipped.buffer);
  assert.equal(preview.items[0].name, 'roundtrip');
  const result = await applyZipPlan(other, path.join(base, 'other'), zipped.buffer, [{ key: 'roundtrip', mode: 'create' }], []);
  assert.equal(result.imported, 1);
});

test('marks a same-name changed skill as update and a duplicate as duplicate', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'ah-bundle-'));
  const dataDir = path.join(base, 'data');
  const source = path.join(base, 'source');
  await writeSkill(source, 'same-name', 'first');
  const store = createStore({ dataDir });
  await applyFolderPlan(store, dataDir, source, [{ key: 'same-name', mode: 'create' }], []);
  const duplicate = await previewFolder(store, dataDir, source);
  assert.equal(duplicate.items[0].status, 'duplicate');
  await fs.writeFile(path.join(source, 'same-name', 'SKILL.md'), '---\nname: same-name\ndescription: demo\n---\n\nsecond\n');
  const updated = await previewFolder(store, dataDir, source);
  assert.equal(updated.items[0].status, 'update');
});

test('a new import cannot replace an uncatalogued directory with the same name', async (t) => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'ah-import-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const store = createStore({ dataDir: path.join(base, 'data') });
  const source = await writeSkill(base, 'occupied');
  const target = path.join(store.libraryDir(), 'occupied');
  await fs.mkdir(target, { recursive: true });
  await fs.writeFile(path.join(target, 'unfinished.md'), 'keep me');
  const result = await applyFolderPlan(store, store.dataDir, source, [{ key: 'occupied', mode: 'create-command' }]);
  assert.equal(result.conflicts, 1);
  assert.deepEqual(await fs.readdir(target), ['unfinished.md']);
  assert.equal(await fs.readFile(path.join(target, 'unfinished.md'), 'utf8'), 'keep me');
});

test('failed updates keep the original document and resources', async (t) => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'ah-import-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const store = createStore({ dataDir: path.join(base, 'data') });
  const { dir } = await store.create({ name: 'example', description: 'Demo', prompt: 'original' });
  await fs.writeFile(path.join(dir, 'example.txt'), 'resource');
  const source = await writeSkill(base, 'example', 'X'.repeat(200001));
  const update = (target) => applyFolderPlan(target, store.dataDir, source, [{ key: 'example', mode: 'update' }]);
  assert.equal((await update(store)).conflicts, 1);
  await writeSkill(base, 'example', 'replacement');
  assert.equal((await update({ ...store, update: async () => { throw new Error('busy'); } })).conflicts, 1);
  assert.equal((await store.read()).actions[0].prompt, 'original');
  assert.equal(await fs.readFile(path.join(dir, 'example.txt'), 'utf8'), 'resource');
  assert.equal((await update(store)).updated, 1);
  assert.equal((await store.read()).actions[0].prompt, 'replacement');
  assert.deepEqual(await fs.readdir(store.libraryDir()), ['example']);
});

test('rejects a folder with an invalid SKILL.md', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'ah-bundle-'));
  const source = path.join(base, 'bad');
  await fs.mkdir(source);
  await fs.writeFile(path.join(source, 'SKILL.md'), '---\nname: Bad Name\ndescription: x\n---\n\nbody\n');
  const store = createStore({ dataDir: path.join(base, 'data') });
  await assert.rejects(() => previewFolder(store, path.join(base, 'data'), source), /SKILL\.md 无效/u);
});
