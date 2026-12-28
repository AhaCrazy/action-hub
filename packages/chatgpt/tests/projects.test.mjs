import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createProjects } from '../server/projects.js';
import { composerLabels } from '../server/composer.js';
import { normalizeProjectScope } from 'action-hub';

const panel = { surface: 'palette' };

async function tempHome(t) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'ah-chatgpt-'));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  return home;
}

test('desktop chats with a null projectId use the thread directory, not the process directory', async (t) => {
  const home = await tempHome(t);
  const root = path.join(home, 'workspace');
  const sub = path.join(root, 'src');
  const other = path.join(home, 'other');
  await fs.mkdir(sub, { recursive: true });
  await fs.mkdir(other);
  const thread = { projectId: null, cwd: sub };
  const entries = [
    { id: 'A', name: 'Workspace', roots: [{ path: root }] },
    { id: 'B', name: 'Other', roots: [{ path: other }] },
  ];
  const projects = createProjects({
    codexHome: home, cwd: other,
    async request(method) {
      return method === 'thread/read' ? { thread } : { data: entries };
    },
  });
  await projects.save('A', { groups: ['dev'] });
  const meta = { threadId: 'desktop' };
  const automatic = await projects.resolve(meta);
  assert.equal(automatic.source, 'cwd');
  assert.equal(automatic.id, 'A');
  assert.deepEqual(automatic.scope.groups, ['dev']);
  assert.deepEqual(await projects.resolve(meta, { projectId: 'B' }), automatic);
  thread.cwd = home;
  assert.equal((await projects.resolve(meta)).source, 'global');
  thread.cwd = sub;
  entries.push({ id: 'C', roots: [{ path: root }] });
  assert.equal((await projects.resolve(meta)).source, 'global');
  thread.projectId = 'B';
  assert.equal((await projects.resolve(meta)).id, 'B');
  entries.pop();
  thread.projectId = null;
  assert.equal((await projects.resolve(meta)).source, 'global');
  assert.equal((await projects.resolve({ threadId: 'different' })).id, 'A');
});

test('blank drafts reuse an extension thread but each panel reads its own composer project', async (t) => {
  const home = await tempHome(t);
  const entries = [
    { id: 'A', name: 'Workspace', roots: [{ path: home }] },
    { id: 'B', name: 'Workspace2', roots: [] },
  ];
  const meta = { threadId: 'extension' };
  let control = '切换项目：Workspace2';
  let thread;
  let reads = 0;
  const projects = createProjects({
    codexHome: home, cwd: home,
    async request(method) {
      if (method === 'project/list') return { data: entries };
      if (!thread) throw new Error('thread not loaded: extension');
      return { thread };
    },
    composerProject(registered) {
      reads++;
      return composerLabels(registered).get(control);
    },
  });
  await projects.save('B', { groups: ['dev'] });
  const first = await projects.resolve(meta, panel);
  assert.equal(first.source, 'composer');
  assert.equal(first.id, 'B');
  assert.deepEqual(first.scope.groups, ['dev']);
  control = undefined;
  assert.equal((await projects.resolve(meta, { projectId: first.id })).id, 'B');
  assert.equal((await projects.resolve(meta)).id, 'A'); // Model calls never inspect the composer.
  assert.equal(reads, 1);
  control = 'Change project: Workspace';
  assert.equal((await projects.resolve(meta, panel)).id, 'A');
  control = '选择项目';
  assert.equal((await projects.resolve(meta, panel)).source, 'global');
  control = '切换项目：Workspace2';
  entries.push({ id: 'C', name: 'Workspace2' });
  assert.equal((await projects.resolve(meta, panel)).source, 'unresolved');
  entries.pop();
  thread = { threadSource: 'mcp_extension_host', cwd: home };
  assert.equal((await projects.resolve(meta, panel)).id, 'B');
  thread = { projectId: 'A', cwd: home };
  assert.equal((await projects.resolve(meta, { projectId: 'B' })).id, 'A');
  thread.projectId = null;
  assert.equal((await projects.resolve(meta, { projectId: 'B' })).source, 'global');
});

test('an unavailable composer keeps unmatched drafts scoped to global and accepts a panel-only choice', async (t) => {
  const home = await tempHome(t);
  const projects = createProjects({
    codexHome: home, cwd: null, composerProject: () => undefined,
    async request() { return { data: [{ id: 'A', name: 'Alpha' }] }; },
  });
  const meta = { threadId: 'client-new-thread:example' };
  const draft = await projects.resolve(meta, panel);
  assert.equal(draft.source, 'unresolved');
  assert.deepEqual(draft.scope, normalizeProjectScope());
  assert.equal((await projects.resolve(meta, { projectId: 'A' })).id, 'A');
  assert.equal((await projects.resolve(meta)).source, 'global');
});

test('a moved or detached thread follows projectId on every call, even when cwd stays in A', async (t) => {
  const home = await tempHome(t);
  const assignments = new Map([['one', 'A'], ['two', 'B'], ['three', 'A']]);
  const calls = [];
  const projects = createProjects({
    codexHome: home, cwd: home,
    async request(method, params) {
      calls.push([method, params]);
      return { thread: { cwd: home, projectId: assignments.get(params.threadId) } };
    },
  });
  await projects.save('A', { label: 'Alpha', groups: ['a', 'a'], excludeActions: ['hide'] });
  await projects.save('B', { groups: ['b'], actions: ['extra'], excludeGroups: ['common'] });
  const [a, b, other] = await Promise.all([
    projects.resolve({ threadId: 'one' }),
    projects.resolve({ threadId: 'two' }),
    projects.resolve({ 'x-codex-turn-metadata': { thread_id: 'three' } }),
  ]);
  assert.equal(a.source, 'thread');
  assert.equal(a.label, 'Alpha');
  assert.deepEqual(a.scope.groups, ['a']);
  assert.deepEqual(a.scope.excludeActions, ['hide']);
  assert.deepEqual(a, other);
  assert.deepEqual(b.scope.actions, ['extra']);
  assert.deepEqual(b.scope.excludeGroups, ['common']);
  assignments.set('one', 'B');
  assert.deepEqual(await projects.resolve({ threadId: 'one' }), b);
  assignments.set('one', null);
  assert.equal((await projects.resolve({ threadId: 'one' })).source, 'global');
  assert.deepEqual(calls, ['one', 'two', 'three', 'one', 'one'].map(
    (threadId) => ['thread/read', { threadId, includeTurns: false }],
  ));
});

test('direct host metadata wins over draft selection, thread and cwd, scopes stay local', async (t) => {
  const codexHome = await tempHome(t);
  const projects = createProjects({ codexHome, cwd: null });
  const meta = { threadId: 'one', projectId: 'A' };
  await projects.save('A', { groups: ['a'] });
  const dir = path.join(codexHome, 'action-hub', 'projects');
  const profile = JSON.parse(await fs.readFile(path.join(dir, 'A.json'), 'utf8'));
  assert.equal(profile.format, 'action-hub/project-scope@1');
  assert.equal((await projects.resolve(meta, { projectId: 'B' })).id, 'A');
  assert.equal((await projects.resolve({}, { projectId: 'B' })).source, 'manual');
  assert.equal((await projects.resolve({}, { projectId: '' })).id, '');
  assert.equal((await projects.resolve({ ...meta, projectId: null })).id, '');
  assert.equal((await projects.resolve(meta)).source, 'project');
  assert.deepEqual((await projects.resolve(meta)).scope.groups, ['a']);
  await projects.clear('A');
  assert.deepEqual((await projects.resolve(meta)).scope.groups, []);
  assert.deepEqual(await fs.readdir(dir), []);
});

test('before the first turn a unique registered root can match across pages, including subdirectories', async (t) => {
  const home = await tempHome(t);
  const root = path.join(home, 'root');
  const cwd = path.join(root, 'sub');
  await fs.mkdir(cwd, { recursive: true });
  const options = {
    codexHome: home, cwd,
    async request(method, params) {
      if (method === 'thread/read') throw new Error('thread not loaded');
      if (params.cursor !== 'next') {
        return { data: [{ id: 'A', name: 'Alpha', roots: [{ path: home }] }], nextCursor: 'next' };
      }
      return { data: [{ id: 'B', name: 'Beta', roots: [{ path: home }, { path: root }] }] };
    },
  };
  const projects = createProjects(options);
  const [list, automatic] = await Promise.all([projects.list(), projects.resolve({})]);
  assert.deepEqual(list, [{ id: 'A', label: 'Alpha' }, { id: 'B', label: 'Beta' }]);
  assert.equal(automatic.source, 'cwd');
  assert.equal(automatic.id, 'B');
  assert.deepEqual(await projects.resolve({ threadId: 'new' }), automatic);
  const ambiguous = createProjects({ ...options, cwd: home });
  assert.equal((await ambiguous.resolve({})).id, '');
  const installed = createProjects({ ...options, pluginRoot: cwd });
  assert.equal((await installed.resolve({ threadId: 'new' })).id, '');
});

test('a partial registry never grants actions or deletes saved scopes, manual selection remains usable', async (t) => {
  const codexHome = await tempHome(t);
  const projects = createProjects({
    codexHome, cwd: codexHome,
    async request(method, { cursor }) {
      if (cursor) throw new Error('disconnected');
      return { data: [{ id: 'A', name: 'Alpha', roots: [{ path: codexHome }] }], nextCursor: 'next' };
    },
  });
  await projects.save('B', { label: 'Beta', groups: ['b'] });
  assert.deepEqual(await projects.list(), [{ id: 'B', label: 'Beta' }]);
  assert.deepEqual(await projects.list(true), [
    { id: 'B', label: 'Beta', scope: normalizeProjectScope({ label: 'Beta', groups: ['b'] }) },
  ]);
  assert.equal((await projects.resolve({})).source, 'global');
  assert.deepEqual((await projects.resolve({}, { projectId: 'B' })).scope.groups, ['b']);
});

test('management lists saved empty rules and unset projects distinctly, keeping paths private to management', async (t) => {
  const home = await tempHome(t);
  const projects = createProjects({
    codexHome: home, cwd: null,
    async request() {
      return { data: [
        { id: 'A', name: 'Alpha', roots: [{ path: home }, { path: path.join(home, 'other') }] },
        { id: 'B', name: 'Beta' },
      ] };
    },
  });
  await projects.save('A', {});
  assert.deepEqual(await projects.list(), [{ id: 'A', label: 'Alpha' }, { id: 'B', label: 'Beta' }]);
  assert.deepEqual(await projects.list(true), [
    { id: 'A', label: 'Alpha', path: home, scope: normalizeProjectScope() },
    { id: 'B', label: 'Beta', scope: null },
  ]);
  assert.equal((await projects.resolve({ projectId: 'A' })).configured, true);
  await projects.clear('A');
  assert.equal((await projects.resolve({ projectId: 'A' })).configured, false);
  assert.equal((await projects.list(true))[0].scope, null);
});

test('invalid IDs cannot target files, even on Windows', async (t) => {
  const codexHome = await tempHome(t);
  const projects = createProjects({ codexHome, cwd: null });
  for (const id of ['../s', '..\\s', 'CON', 's.json:stream', '/x', 'x\0', 3]) {
    await assert.rejects(projects.save(id, {}), /项目 ID/u);
    await assert.rejects(projects.clear(id), /项目 ID/u);
    await assert.rejects(projects.resolve({}, { projectId: id }), /项目 ID/u);
    assert.equal((await projects.resolve({ projectId: id })).source, 'global');
  }
  assert.deepEqual(await fs.readdir(codexHome), []);
});

test('only management appends detached profiles, and cleanup retains unrelated rules and empty profiles', async (t) => {
  const codexHome = await tempHome(t);
  const projects = createProjects({
    codexHome, cwd: null,
    async request() { return { data: [{ id: 'A', name: 'Alpha' }] }; },
  });
  await projects.save('A', { label: 'Saved', groups: ['review'], actions: ['review'] });
  await projects.save('B', {
    label: 'Beta', actions: ['other'], groups: ['common'],
    excludeActions: ['review', 'keep'], excludeGroups: ['review', 'stay'],
  });
  const dir = path.join(codexHome, 'action-hub', 'projects');
  await fs.writeFile(path.join(dir, 'invalid.json'), '{');
  await fs.writeFile(path.join(dir, 'ignored.temp.json'), JSON.stringify({ actions: ['review'] }));
  assert.deepEqual(await projects.list(), [{ id: 'A', label: 'Alpha' }]);
  const before = await projects.list(true);
  assert.deepEqual(before.map((p) => [p.id, p.detached]), [['A', undefined], ['B', true]]);
  await Promise.all([projects.removeReferences('action', 'review'), projects.removeReferences('group', 'review')]);
  assert.deepEqual(await projects.list(true), [
    { id: 'A', label: 'Alpha', scope: normalizeProjectScope({ label: 'Saved' }) },
    { id: 'B', label: 'Beta', detached: true, scope: normalizeProjectScope({
      label: 'Beta', actions: ['other'], groups: ['common'], excludeActions: ['keep'], excludeGroups: ['stay'],
    }) },
  ]);
  assert.equal(await fs.readFile(path.join(dir, 'invalid.json'), 'utf8'), '{');
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir, 'ignored.temp.json'), 'utf8')), { actions: ['review'] });
  await projects.clear('B');
  assert.deepEqual((await projects.list(true)).map(({ id }) => id), ['A']);
});

test('failed app-server startup falls back without leaving pending requests or needing a CLI', async (t) => {
  const home = await tempHome(t);
  const projects = createProjects({ codexHome: path.join(home, 'missing'), cwd: null });
  t.after(projects.close);
  const [list, auto] = await Promise.all([projects.list(), projects.resolve({ threadId: 'test' })]);
  assert.deepEqual(list, []);
  assert.equal(auto.source, 'global');
  const meta = { threadId: 'extension' };
  assert.equal((await projects.resolve(meta, panel)).source, 'unresolved');
  assert.equal((await projects.resolve(meta, { ...panel, projectId: 'A' })).id, 'A');
});
