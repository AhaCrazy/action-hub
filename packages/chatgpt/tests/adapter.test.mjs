import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { createStore, currentUsagePeriods, exportZipBuffer, normalizeProjectScope, previewZipBuffer } from 'action-hub';
import { bridge } from '../bridge.js';

const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const plugin = JSON.parse(await fs.readFile(path.join(dist, '.mcp.json'), 'utf8')).mcpServers['action-hub'];
const manifest = JSON.parse(await fs.readFile(path.join(dist, '.codex-plugin/plugin.json'), 'utf8'));

async function harness(t, seed, cacheVersion = manifest.version) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'action-hub-mcp-'));
  const codexHome = path.join(root, 'test-codex');
  const store = createStore({ dataDir: path.join(root, 'library') });
  const client = new Client({ name: 'hub-test', version: '1' });
  t.after(async () => {
    await client.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  await seed?.(store);
  const install = path.join(codexHome, 'plugins', 'cache', 'action-hub-local', manifest.name, cacheVersion);
  await fs.cp(dist, install, { recursive: true });
  await fs.writeFile(path.join(root, 'server.mjs'), 'throw new Error("unexpected project entrypoint")');
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: plugin.args, cwd: root,
    // Unit tests never start the user's CLI or read personal data.
    env: { ACTION_HUB_HOME: store.dataDir, CODEX_HOME: codexHome, PATH: root },
  }));
  const tool = (name, args = {}, projectId) => client.callTool({
    name: 'action_hub_' + name, arguments: args, _meta: projectId ? { projectId } : {},
  });
  const { call } = bridge({ callServerTool: (params) => client.callTool(params) });
  return { client, store, tool, call, codexHome };
}

const demo = {
  name: 'draft', prompt: 'Only in draft: {{args}}', description: 'User command', groups: ['common'], mode: 'command',
};
const skill = { ...demo, name: 'review', mode: 'skill', description: 'Check code', prompt: 'Review {{args}}.' };
const assistant = 'action-import-assistant';

test('launcher keeps the thread cwd and loads the installed plugin from a local cache', async (t) => {
  assert.equal(plugin.cwd, undefined);
  const { client } = await harness(t, undefined, 'local');
  assert.equal(client.getServerVersion().version, manifest.version);
});

test('marketplace bundle exposes two app-only entrypoints and a private UI channel', async (t) => {
  const { client, tool, call } = await harness(t);
  const { tools } = await client.listTools();
  const visible = tools.filter((entry) => entry._meta.ui.visibility.includes('model'));
  assert.deepEqual(visible.map((entry) => entry.name).sort(),
    ['action_hub_list_skills', 'action_hub_read_resource', 'action_hub_read_skill']);
  const appTools = tools.filter((entry) => entry._meta.ui.visibility.includes('app'));
  assert.deepEqual(appTools.map((entry) => entry.name).sort(),
    ['action_hub_management', 'action_hub_palette', 'action_hub_ui']);
  for (const [surface, type] of [['palette', 'thread'], ['management', 'global']]) {
    const entry = tools.find((entry) => entry.name === 'action_hub_' + surface);
    assert.deepEqual(entry._meta.ui.visibility, ['app']);
    assert.deepEqual(entry._meta['openai/ui'].entrypoints, [{ type }]);
    assert.deepEqual((await tool(surface)).content, []);
    const { contents: [resource] } = await client.readResource({ uri: entry._meta.ui.resourceUri });
    assert.equal(resource.mimeType, 'text/html;profile=mcp-app');
    assert.ok(resource.text.includes('data-surface="' + surface + '"'));
    assert.doesNotMatch(resource.text, /<script\s+src=/iu);
  }
  await call('create', { action: demo });
  const result = await tool('ui', { op: 'expand', name: demo.name, args: 'A' });
  assert.equal(result._meta.data.text, 'Only in draft: A');
  assert.deepEqual(result.content, []);
  assert.equal(result.structuredContent, undefined);
  const error = await tool('ui', { op: 'create', action: demo });
  assert.equal(error.isError, true);
  assert.match(error._meta.error, /draft/u);
  assert.deepEqual(error.content, []);
  assert.equal(error.structuredContent, undefined);
});

test('the quick picker is a versioned UI resource with no embedded Command content', async (t) => {
  const { client, store } = await harness(t);
  await store.create(demo);
  const { resources } = await client.listResources();
  const palette = resources.find(({ name }) => name === 'palette');
  const picker = resources.find(({ name }) => name === 'picker');
  assert.ok(palette && picker, 'Missing palette or picker resource');
  assert.match(palette.uri, /^ui:\/\/action-hub\/palette-[^/]+\.html$/u);
  assert.equal(picker.uri, palette.uri.replace('/palette-', '/picker-'));
  const { contents: [resource] } = await client.readResource({ uri: picker.uri });
  assert.equal(resource.uri, picker.uri);
  assert.equal(resource.mimeType, 'text/html;profile=mcp-app');
  assert.match(resource.text, /<body\b[^>]*data-surface="picker"/u);
  assert.doesNotMatch(resource.text, /<script\s+src=|Only in draft:/iu);
});

test('a fresh library gets the built-in Command in Common, with shared metadata and project exclusions', async (t) => {
  const { store, call } = await harness(t);
  const name = assistant;
  const { actions } = await call('snapshot', { surface: 'palette' });
  assert.deepEqual(actions.map((item) => item.name), [name]);
  assert.equal(actions[0].builtin, true);
  assert.equal(actions[0].mode, 'command');
  assert.deepEqual(actions[0].groups, ['common']);
  assert.deepEqual((await store.readState()).entries[name].groups, ['common']);
  const detail = await call('detail', { name });
  assert.equal(detail.builtin, true);
  assert.match(detail.prompt, /Codex/u);
  assert.equal((await call('template', { name })).text, detail.prompt);
  assert.match((await call('expand', { name, args: 'local-example.zip' })).text, /local-example\.zip/u);
  await assert.rejects(call('create', { action: { ...skill, name } }), /内置/u);
  await store.createGroup('Team');
  await call('setBuiltinGroups', { name, groups: ['team'] });
  await call('pin', { name, pinned: true });
  await call('touch', { name });
  const { state, actions: local } = await store.read();
  assert.deepEqual(local, []);
  assert.deepEqual(state.entries[name].groups, ['team']);
  assert.equal(state.entries[name].pinned, true);
  assert.equal(state.entries[name].usage.count, 1);
  await store.create(demo);
  assert.equal((await call('snapshot', { surface: 'palette' })).actions[0].name, name);
  await store.remove(demo.name);
  await call('saveScope', { projectId: 'A', scope: normalizeProjectScope({ excludeActions: [name] }) });
  assert.deepEqual((await call('snapshot', { surface: 'palette', projectId: 'A' })).actions, []);
  for (const op of ['template', 'expand', 'touch']) await assert.rejects(call(op, { name, projectId: 'A' }));
  assert.equal((await call('template', { name, projectId: 'B' })).text, detail.prompt);
});

for (const key of [assistant, 'skill-import-assistant']) {
  test(`preserves existing groups, pin and usage from ${key}`, async (t) => {
    const { store, call } = await harness(t, async (library) => {
      await library.createGroup('Team');
      const state = await library.readState();
      state.entries[key] = { groups: ['team'], pinned: true, usage: { count: 7, lastAt: 123 } };
      await fs.writeFile(library.filePath(), JSON.stringify(state));
    });
    const detail = await call('detail', { name: assistant });
    assert.deepEqual(detail.groups, ['team']);
    assert.equal(detail.pinned, true);
    assert.equal(detail.usage.count, 7);
    assert.equal(detail.usage.lastAt, 123);
    assert.deepEqual(Object.keys((await store.readState()).entries), [assistant]);
  });
}

test('a real Skill with the old assistant name keeps its own state', async (t) => {
  const name = 'skill-import-assistant';
  const { call } = await harness(t, (store) => store.create({ ...skill, name, pinned: true }));
  const entry = await call('detail', { name });
  assert.equal(entry.mode, 'skill');
  assert.equal(entry.pinned, true);
  assert.deepEqual(entry.groups, ['common']);
  assert.equal((await call('detail', { name: assistant })).pinned, false);
});

test('a same-name local Skill stays on disk but cannot replace or expose the built-in Command', async (t) => {
  const name = assistant;
  const action = { ...skill, name };
  const { store, call, tool } = await harness(t, (library) => library.create(action));
  const { buffer } = await exportZipBuffer(store, store.dataDir, name);
  const base64 = buffer.toString('base64');
  await store.update(name, { prompt: 'Local content to preserve' });
  const { actions } = await call('snapshot', { surface: 'management' });
  assert.deepEqual(actions.map((a) => [a.name, a.builtin, a.mode]), [[name, true, 'command']]);
  assert.match((await call('template', { name })).text, /Codex/u);
  assert.deepEqual((await tool('list_skills')).structuredContent.skills, []);
  assert.deepEqual(await tool('read_skill', { name }), await tool('read_skill', { name: 'missing' }));
  await assert.rejects(call('update', { name, action }), /内置/u);
  await assert.rejects(call('remove', { name }), /内置/u);
  await assert.rejects(call('exportZip', { name }), /内置/u);
  await assert.rejects(call('exportZip'), /没有可导出/u);
  const { items: [item] } = await call('previewZip', { base64 });
  assert.equal(item.status, 'conflict');
  assert.deepEqual(item.modes, ['skip']);
  assert.equal(item.defaultMode, 'skip');
  await assert.rejects(call('importZip', { base64, decisions: [{ key: item.key, mode: 'update' }] }));
  assert.equal((await store.read()).actions[0].prompt, 'Local content to preserve');
});

test('commands are private even for direct lookups, workspace changes and external mode flips', async (t) => {
  const { store, tool, call } = await harness(t, (library) => library.create(demo));
  assert.deepEqual((await call('detail', { name: assistant })).groups, []);
  await store.create(skill);
  await store.create({ ...skill, name: 'private', groups: [] });
  await call('saveScope', { projectId: 'A', scope: normalizeProjectScope({
    actions: ['private'], excludeActions: ['review'],
  }) });
  const [a, b] = await Promise.all([tool('list_skills', {}, 'A'), tool('list_skills', {}, 'B')]);
  assert.deepEqual(a.structuredContent.skills.map((item) => item.name), ['private']);
  assert.deepEqual(b.structuredContent.skills.map((item) => item.name), ['review']);
  assert.doesNotMatch(JSON.stringify([a, b]), /draft|User command|Review \{\{|state.json/u);
  assert.equal((await tool('list_skills', { query: 'CODE' })).structuredContent.skills.length, 1);
  const denied = await tool('read_skill', { name: 'missing' });
  assert.equal(denied.isError, true);
  assert.deepEqual(await tool('read_skill', { name: demo.name }), denied);
  assert.deepEqual(await tool('read_skill', { name: skill.name }, 'A'), denied);
  assert.equal((await tool('read_skill', { name: 'private', projectId: 'A' }, 'B')).isError, true);
  const manual = await call('snapshot', { surface: 'palette', projectId: 'A' });
  assert.deepEqual(manual.actions.map((item) => item.name), ['draft', 'private', assistant]);
  assert.equal((await call('template', { name: demo.name })).text, demo.prompt);
  await assert.rejects(call('template', { name: 'review', projectId: 'A' }));
  await assert.rejects(call('expand', { name: 'review', projectId: 'A' }));
  assert.deepEqual(await tool('read_skill', { name: 'private' }), denied);
  assert.equal((await tool('read_skill', { name: 'review', args: 'diff' })).structuredContent.content, 'Review diff.');
  assert.equal((await store.readState()).entries.review.usage.count, 1);
  await store.setMode('review', 'command');
  assert.deepEqual((await tool('list_skills')).structuredContent.skills, []);
  assert.deepEqual(await tool('read_skill', { name: 'review' }), denied);
  await call('clearScope', { projectId: 'A' });
  assert.deepEqual((await tool('list_skills', {}, 'A')).structuredContent.skills, []);
  assert.deepEqual((await store.readState()).projects, []);
});

test('skill resources are bounded, exact and rechecked for every request', async (t) => {
  const { tool, store } = await harness(t);
  const { dir } = await store.create(skill);
  await store.create(demo);
  const refs = path.join(dir, 'references');
  await fs.mkdir(refs);
  await fs.writeFile(path.join(refs, 'example.md'), '示例');
  await fs.writeFile(path.join(refs, '.private'), 'hidden');
  await fs.writeFile(path.join(refs, 'binary'), Buffer.from([0, 42]));
  await fs.writeFile(path.join(refs, 'large'), Buffer.alloc(65537, 'x'));
  const file = (resource, name = 'review') => tool('read_resource', { name, path: resource });
  const listed = await tool('read_skill', { name: skill.name });
  assert.doesNotMatch(JSON.stringify(listed), /\.private/u);
  assert.equal((await file('references/example.md')).structuredContent.text, '示例');
  for (const resource of ['SKILL.md', '../draft/SKILL.md', 'references/../SKILL.md',
    'references/.private', 'references/binary', 'references/large', path.join(refs, 'example.md')]) {
    assert.equal((await file(resource)).isError, true);
  }
  assert.equal((await file('references/example.md', demo.name)).isError, true);
  await store.setMode(skill.name, 'command');
  assert.equal((await file('references/example.md')).isError, true);
});

test('management shares action edits, nested groups, pin, usage and ZIP with the core', async (t) => {
  const { store, call, tool } = await harness(t);
  await call('saveGroup', { name: 'Team', global: false, includes: [] });
  await call('saveGroup', { name: 'All', global: true, includes: ['team'] });
  const action = { ...demo, groups: ['team'] };
  await call('create', { action });
  const palette = () => call('snapshot', { surface: 'palette' });
  assert.deepEqual((await palette()).actions.map((item) => item.name), [demo.name, assistant]);
  assert.equal((await call('detail', { name: demo.name })).prompt, demo.prompt);
  await call('pin', { name: demo.name, pinned: true });
  await call('expand', { name: demo.name, args: 'test' });
  assert.equal((await store.readState()).entries.draft.usage.count, 0);
  await call('touch', { name: demo.name });
  await call('update', { name: demo.name, action: { ...action, mode: 'skill' } });
  assert.equal((await store.readState()).entries.draft.pinned, true);
  assert.equal((await store.readState()).entries.draft.usage.count, 1);
  assert.equal((await tool('list_skills')).structuredContent.skills[0].name, demo.name);
  await call('saveGroup', { id: 'all', name: 'Others', global: false, includes: [] });
  assert.deepEqual((await palette()).actions.map((item) => item.name), [assistant]);
  assert.deepEqual((await call('snapshot', { surface: 'management' })).actions.map((item) => item.name), [demo.name, assistant]);
  const { base64, filename } = await call('exportZip', { name: demo.name });
  assert.equal(filename, 'draft.zip');
  assert.equal((await call('previewZip', { base64 })).items[0].status, 'duplicate');
  await call('remove', { name: demo.name });
  await call('deleteGroup', { id: 'team' });
  assert.equal((await call('previewZip', { base64 })).items[0].status, 'new');
  assert.equal((await call('importZip', { base64, decisions: [{ key: demo.name, mode: 'create-command' }] })).imported, 1);
  assert.equal((await store.read()).actions[0].prompt, demo.prompt);
  assert.equal((await store.read()).actions[0].mode, 'command');
});

test('preferences are private to the app, strictly validated and shared by both surfaces', async (t) => {
  const { call, codexHome, tool } = await harness(t);
  const file = path.join(codexHome, 'action-hub', 'preferences.json');
  const defaults = { closeAfterInsert: true, showQuickLaunch: true, showGroupBar: true };
  const saved = { closeAfterInsert: false, showQuickLaunch: false, showGroupBar: false };
  const preferences = async (surface) => (await call('snapshot', { surface })).preferences;
  assert.deepEqual(await preferences('management'), defaults);
  await assert.rejects(fs.stat(file), { code: 'ENOENT' });
  const reply = await tool('ui', { op: 'savePreferences', ...saved });
  assert.deepEqual(reply.content, []);
  assert.equal(reply.structuredContent, undefined);
  assert.deepEqual(reply._meta.data, saved);
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), saved);
  for (const invalid of [{ ...saved, attachment: false }, { ...saved, showGroupBar: 1 }, { showQuickLaunch: true }]) {
    await assert.rejects(call('savePreferences', invalid));
  }
  for (const surface of ['management', 'palette']) assert.deepEqual(await preferences(surface), saved);
  await fs.writeFile(file, '{bad json');
  assert.deepEqual(await preferences('palette'), defaults);
});

test('defaults apply to unsaved projects only across palette, picker operations and model tools', async (t) => {
  const { call, store, tool } = await harness(t);
  const projectId = 'A';
  const request = { projectId, name: skill.name };
  const palette = () => call('snapshot', { surface: 'palette', projectId });
  const management = () => call('snapshot', { surface: 'management', projectId });
  const skills = async () => (await tool('list_skills', {}, projectId)).structuredContent.skills;
  await store.create({ ...skill, groups: [] });
  const group = { name: 'Leaf', global: false, includes: [] };
  const leaf = await call('saveGroup', { ...group, actions: [skill.name] });
  assert.equal(leaf.id, 'leaf');
  const parent = await call('saveGroup', { ...group, name: 'Parent', includes: [leaf.id] });
  await call('setDefaultGroup', parent);
  const panel = await management();
  assert.equal(panel.defaultGroup, parent.id);
  assert.deepEqual(panel.projects, [{ id: projectId, label: projectId, scope: null }]);
  assert.deepEqual(panel.project.scope.groups, [parent.id]);
  assert.equal(panel.actions.find((a) => a.name === skill.name).available, true);
  assert.deepEqual(panel.usagePeriods, currentUsagePeriods());
  const picker = await palette();
  assert.deepEqual(picker.usagePeriods, currentUsagePeriods());
  assert.deepEqual(picker.groups.map((g) => g.id), ['common', 'leaf', 'parent']);
  const review = picker.actions.find((a) => a.name === skill.name);
  assert.equal(review.prompt, skill.prompt);
  assert.ok(review.createdAt > 0 && review.updatedAt >= review.createdAt);
  assert.deepEqual((await skills()).map((a) => a.name), [skill.name]);
  assert.doesNotMatch(JSON.stringify(await skills()), /prompt|Review \{\{|createdAt|updatedAt|usagePeriods/u);
  assert.equal((await tool('read_skill', { name: skill.name, args: 'test' }, projectId)).structuredContent.content, 'Review test.');
  assert.equal((await call('template', request)).text, skill.prompt);
  assert.equal((await call('expand', { ...request, args: 'test' })).text, 'Review test.');
  await call('touch', request);
  assert.equal((await store.readState()).entries.review.usage.count, 2);
  assert.deepEqual((await tool('list_skills')).structuredContent.skills, []);
  await assert.rejects(call('expand', { ...request, projectId: '' }));
  await call('saveScope', { projectId, scope: normalizeProjectScope() });
  assert.deepEqual((await management()).projects[0].scope, normalizeProjectScope());
  assert.doesNotMatch(JSON.stringify(await palette()), /Review \{\{|Check code/u);
  for (const op of ['template', 'expand', 'touch']) await assert.rejects(call(op, request));
  assert.deepEqual(await skills(), []);
  assert.equal((await tool('read_skill', { name: skill.name }, projectId)).isError, true);
  await call('clearScope', { projectId });
  assert.equal((await skills()).length, 1);
  await assert.rejects(call('setDefaultGroup', { id: 'missing' }));
  await call('setDefaultGroup', { id: '' });
  assert.deepEqual(await skills(), []);
  assert.equal((await management()).defaultGroup, '');
});

test('group edits preserve omitted members and other memberships, and filters omit blocked or empty branches', async (t) => {
  const { call, store } = await harness(t);
  await store.create(demo);
  const leaf = { name: 'Local', global: false, includes: [] };
  const { id } = await call('saveGroup', { ...leaf, actions: [demo.name, assistant] });
  const palette = async () => (await call('snapshot', { surface: 'palette', projectId: 'A' })).groups;
  assert.deepEqual((await palette()).map((g) => g.id), ['common']);
  const parent = await call('saveGroup', { name: 'Parent', global: true, includes: [id] });
  await call('saveGroup', { ...leaf, id, name: 'Nested' });
  for (const name of [demo.name, assistant]) assert.deepEqual((await call('detail', { name })).groups, ['common', id]);
  assert.deepEqual((await palette()).map((g) => g.id), ['common', id, parent.id]);
  await call('saveScope', { projectId: 'A', scope: normalizeProjectScope({ excludeGroups: [id] }) });
  assert.deepEqual((await palette()).map((g) => g.id), ['common']);
  await call('saveScope', { projectId: 'A', scope: normalizeProjectScope({ groups: [id], excludeGroups: [parent.id] }) });
  assert.deepEqual((await palette()).map((g) => g.id), ['common', id]);
  await assert.rejects(call('saveGroup', { ...leaf, id, name: 'Common', global: true, actions: [] }));
  assert.deepEqual((await call('detail', { name: assistant })).groups, ['common', id]);
  await call('saveGroup', { ...leaf, id, actions: [] });
  for (const name of [demo.name, assistant]) assert.deepEqual((await call('detail', { name })).groups, ['common']);
  assert.deepEqual((await palette()).map((g) => g.id), ['common']);
  await call('setDefaultGroup', { id });
  await call('deleteGroup', { id });
  assert.equal((await store.readState()).defaultGroup, '');
});

test('deleting and recreating a group or Action never revives old project overrides', async (t) => {
  const { call, tool, store } = await harness(t);
  const group = { name: 'Review', global: false, includes: [] };
  const { id } = await call('saveGroup', group);
  const name = skill.name;
  assert.equal(id, name);
  const action = { ...skill, groups: [id] };
  await call('create', { action });
  await call('saveScope', { projectId: 'A', scope: normalizeProjectScope({ groups: [id], actions: [name] }) });
  await call('saveScope', { projectId: 'B', scope: normalizeProjectScope({
    excludeActions: [name, assistant], excludeGroups: [id, 'common'],
  }) });
  const scopes = async () => Object.fromEntries((await call('snapshot', { surface: 'management' }))
    .projects.map((project) => [project.id, project.scope]));
  const names = async () => (await tool('list_skills', {}, 'A')).structuredContent.skills.map((a) => a.name);
  assert.deepEqual(await names(), [name]);
  await call('remove', { name });
  assert.deepEqual((await scopes()).A, normalizeProjectScope({ groups: [id] }));
  await call('create', { action });
  assert.deepEqual(await names(), [name]);
  await call('deleteGroup', { id });
  assert.deepEqual(await scopes(), {
    A: normalizeProjectScope(), B: normalizeProjectScope({ excludeGroups: ['common'], excludeActions: [assistant] }),
  });
  await call('saveGroup', { ...group, actions: [name] });
  await call('setDefaultGroup', { id });
  assert.deepEqual(await names(), []);
  assert.deepEqual((await store.readState()).projects, []);
});

test('mode changes require a real library Action, preserve its document and recheck discovery', async (t) => {
  const { call, store, tool } = await harness(t);
  const { dir } = await store.create(demo);
  const file = path.join(dir, 'SKILL.md');
  const original = await fs.readFile(file);
  await call('setMode', { name: demo.name, mode: 'skill' });
  assert.deepEqual((await tool('list_skills')).structuredContent.skills.map((a) => a.name), [demo.name]);
  await call('setMode', { name: demo.name, mode: 'command' });
  assert.deepEqual((await tool('list_skills')).structuredContent.skills, []);
  assert.deepEqual(await fs.readFile(file), original);
  await assert.rejects(call('setMode', { name: assistant, mode: 'skill' }), /内置/u);
  await assert.rejects(call('setMode', { name: 'missing', mode: 'skill' }), /找不到/u);
  assert.equal((await store.readState()).entries.missing, undefined);
});

test('selected exports and single or multi-Skill folder imports use ZIP decisions and preserve resources', async (t) => {
  const { call, store } = await harness(t);
  const file = (name, text) => ({ name, base64: Buffer.from(text).toString('base64') });
  const doc = (name) => '---\nname: ' + name + '\ndescription: Demo\n---\n\nBody\n';
  const folder = [file('SKILL.md', doc('first')), file('references/示例.txt', '示例')];
  assert.equal((await call('previewFolder', { files: folder })).items[0].status, 'new');
  const decisions = [{ key: 'first', mode: 'create-skill' }];
  assert.equal((await call('importFolder', { files: folder, decisions })).imported, 1);
  assert.equal((await call('detail', { name: 'first' })).mode, 'skill');
  assert.equal(await fs.readFile(path.join(store.libraryDir(), 'first/references/示例.txt'), 'utf8'), '示例');
  const files = ['second', 'third', assistant].map((name) => file(name + '/SKILL.md', doc(name)));
  const { items } = await call('previewFolder', { files });
  assert.equal(items.length, 3);
  assert.deepEqual(items.find((a) => a.name === assistant).modes, ['skip']);
  await assert.rejects(call('importFolder', { files, decisions: [{ key: assistant, mode: 'create-command' }] }));
  const result = await call('importFolder', { files, decisions: items.map(({ key, defaultMode }) => ({ key, mode: defaultMode })) });
  assert.equal(result.imported, 2);
  assert.equal(result.skipped, 1);
  const names = ['first', 'third'];
  const { filename, base64 } = await call('exportZip', { names });
  assert.equal(filename, 'action-hub-selection.zip');
  assert.deepEqual((await call('previewZip', { base64 })).items.map((item) => item.name).sort(), names);
  await assert.rejects(call('exportZip', { names: ['first', assistant] }), /内置/u);
  await assert.rejects(call('exportZip', { names: [] }));
  await assert.rejects(call('exportZip', { names, name: 'first' }));
  for (const name of ['/absolute', '../outside', 'a/../s', 'a\\b', 'c:/abc', 'a//b', 'CON', '.env', 'skill.md']) {
    await assert.rejects(call('previewFolder', { files: [...folder, file(name, 'invalid')] }), /路径|重复/u);
  }
  await assert.rejects(call('previewFolder', { files: [{ name: 'SKILL.md', base64: 'xxx!' }] }), /编码/u);
});

test('ZIP downloads use the host capability or a unique local file, never both', async (t) => {
  const { store, client } = await harness(t);
  await store.create(demo);
  const host = {
    callServerTool: (params) => client.callTool(params),
    getHostCapabilities: () => ({}),
  };
  const { downloadZip } = bridge(host);
  const exported = await downloadZip(demo.name);
  assert.equal(path.dirname(exported), path.join(store.dataDir, 'exports'));
  const plan = await previewZipBuffer(store, store.dataDir, await fs.readFile(exported));
  assert.equal(plan.items[0].name, demo.name);
  host.getHostCapabilities = () => ({ downloadFile: {} });
  host.downloadFile = async ({ contents: [{ resource }] }) => {
    assert.equal(resource.mimeType, 'application/zip');
    assert.equal(resource.uri, 'file:///action-hub.zip');
    assert.ok(resource.blob.startsWith('UEs'));
    return { isError: true };
  };
  await assert.rejects(downloadZip(), /取消/u);
  assert.deepEqual(await fs.readdir(path.dirname(exported)), [path.basename(exported)]);
});

test('only explicit boolean true opts into a direct send', async () => {
  const sent = [];
  const { appendDraft } = bridge({
    getHostCapabilities: () => ({ experimental: { 'openai/message': {} } }),
    async sendMessage(input) { sent.push(input._meta['openai/message'].send); return {}; },
  });
  for (const value of [undefined, false, 'true', { type: 'click' }, true]) await appendDraft('body', 'name', value);
  assert.deepEqual(sent, [false, false, false, false, true]);
});

test('drafts require a titled attachment and never retry as plain text or as a send', async () => {
  const requests = [];
  let supported = false;
  const { appendDraft } = bridge({
    getHostCapabilities: () => supported ? { experimental: { 'openai/message': {} } } : { message: { text: {} } },
    async sendMessage(input) { requests.push(input); return { isError: requests.length > 1 }; },
  });
  await assert.rejects(appendDraft('no', 'review'), /草稿/u);
  assert.equal(requests.length, 0);
  supported = true;
  await assert.rejects(appendDraft('untitled'), /名称/u);
  await assert.rejects(appendDraft('untitled', '  '), /名称/u);
  assert.equal(requests.length, 0);
  await appendDraft('expanded', 'review');
  await assert.rejects(appendDraft('rejected', 'review'), /草稿/u);
  assert.deepEqual(requests, [
    { type: 'text', text: 'expanded', _meta: { 'openai/title': 'review' } },
    { type: 'text', text: 'rejected', _meta: { 'openai/title': 'review' } },
  ].map((block) => ({
    role: 'user', content: [block],
    _meta: { 'openai/message': { target: 'active', send: false } },
  })));
});
