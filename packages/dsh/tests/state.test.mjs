import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createStore } from 'action-hub';
import { apply } from '../index.js';
import { createDshProjectScopeStore } from '../host/project-scopes.js';

function fakeContext(handlerRef) {
  const skills = { registerProvider() { return () => {}; } };
  const project = handlerRef.project;
  return {
    skills,
    effect(fn) {
      const cleanup = fn();
      return typeof cleanup === 'function' ? cleanup : () => {};
    },
    webServer: {
      register(route) {
        handlerRef.handler = route.handler;
        return () => {};
      },
    },
    on() {
      return () => {};
    },
    inject(_names, register) {
      register(this);
    },
    get(name) {
      if (name === 'skills') return skills;
      if (name === 'workspaceRegistry') {
        return handlerRef.registry ?? { list: async () => [{ id: 'w1', title: 'Project', path: project }] };
      }
      if (name === 'sessions') {
        return { list: () => [{ header: { id: 's1', cwd: project, updatedAt: 1 } }] };
      }
      return undefined;
    },
    emit() {},
  };
}

function responseCollector() {
  let body = '';
  const headers = {};
  return {
    res: {
      writeHead(status, values) { headers.status = status; Object.assign(headers, values ?? {}); },
      end(value) { if (value !== undefined) body += String(value); },
    },
    get body() { return body; },
    get headers() { return headers; },
  };
}

test('/state uses DSH workspace scopes instead of shared project state', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'ah-dsh-state-home-'));
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ah-dsh-state-data-'));
  const project = await fs.mkdtemp(path.join(os.tmpdir(), 'ah-dsh-state-project-'));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try {
    const ref = { project, handler: null };
    await apply(fakeContext(ref), { dataDir, seed: false });
    const store = createStore({ dataDir });
    const group = await store.createGroup('ProjectOnly');
    await store.create({ name: 'scoped', description: 'scoped', prompt: 'body', mode: 'command', groups: [group.id] });
    const scopeStore = createDshProjectScopeStore();
    await scopeStore.write('w1', { groups: [group.id], actions: [] });

    const collector = responseCollector();
    await ref.handler({
      method: 'GET',
      url: '/api/dsh-action-hub/state',
      headers: { host: 'localhost' },
    }, collector.res);
    assert.equal(collector.headers.status, 200);
    const body = JSON.parse(collector.body);
    assert.equal(body.projects[0].id, 'w1');
    assert.deepEqual(body.projectScopes[0].groups, [group.id]);
    assert.equal(body.currentProject.id, 'w1');
    assert.deepEqual(body.currentProfile.groups, [group.id]);
    assert.equal(body.actions.find((action) => action.name === 'scoped').available, true);
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
    await fs.rm(home, { recursive: true, force: true });
    await fs.rm(dataDir, { recursive: true, force: true });
    await fs.rm(project, { recursive: true, force: true });
  }
});

test('/state resolves DSH 0.4 environments and keeps scopes when a directory is unavailable', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'ah-dsh-environments-'));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try {
    const registry = {
      list: () => [
        { id: 'missing', defaultEnvironmentId: 'offline' },
        { id: 'w1', title: 'Project', defaultEnvironmentId: 'env1' },
        { workspaceId: 'legacy', title: 'Legacy', realPath: path.join(home, 'legacy') },
      ],
      resolveBySession: (id) => id === 'saved' ? { id: 'legacy' } : undefined,
      environments: {
        mainDirectory(id) {
          if (id !== 'env1') throw new Error('Unknown environment');
          return home;
        },
      },
    };
    const ref = { project: home, registry };
    const dataDir = path.join(home, 'library-data');
    await apply(fakeContext(ref), { dataDir, seed: false });
    const store = createStore({ dataDir });
    const group = await store.createGroup('ProjectOnly');
    await store.create({ name: 'scoped', description: 'scoped', prompt: 'body', mode: 'command', groups: [group.id] });
    const scopes = createDshProjectScopeStore();
    await scopes.write('w1', { groups: [group.id] });
    await scopes.write('missing', { groups: ['keep'] });
    await scopes.write('legacy', { groups: ['legacy'] });

    const collector = responseCollector();
    await ref.handler({ method: 'GET', url: '/api/dsh-action-hub/state?sessionId=s1', headers: {} }, collector.res);
    assert.equal(collector.headers.status, 200);
    const body = JSON.parse(collector.body);
    assert.deepEqual(body.projects.map((project) => project.id), ['legacy', 'w1']);
    assert.equal(body.currentProject.id, 'w1');
    assert.equal(body.actions.find((action) => action.name === 'scoped').available, true);
    assert.deepEqual((await scopes.read('missing')).groups, ['keep']);
    assert.deepEqual((await scopes.read('legacy')).groups, ['legacy']);

    // Only s1 is live. A saved session must use its own workspace when opened.
    const saved = responseCollector();
    await ref.handler({ method: 'GET', url: '/api/dsh-action-hub/state?sessionId=saved', headers: {} }, saved.res);
    const savedBody = JSON.parse(saved.body);
    assert.equal(savedBody.currentProject.id, 'legacy');
    assert.equal(savedBody.actions.find((action) => action.name === 'scoped').available, false);
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
    await fs.rm(home, { recursive: true, force: true });
  }
});
