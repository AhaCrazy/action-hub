import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  deleteProjectScope, normalizeProjectScope, readProjectScope,
  resolveProjectRoot, samePath, writeProjectScope,
} from 'action-hub';
import { createAppServer } from './app-server.js';
import { composerProject } from './composer.js';

function validId(id) {
  return typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/u.test(id)
    && !/^(?:con|prn|aux|nul|com\d|lpt\d)$/iu.test(id);
}

async function listProjects(request) {
  const projects = [];
  const seen = new Set();
  let cursor;
  do {
    if (seen.has(cursor)) throw new Error('项目列表游标重复');
    seen.add(cursor);
    const page = await request('project/list', cursor ? { cursor } : {});
    for (const project of page.data) {
      if (!validId(project?.id)) continue;
      const roots = Array.isArray(project.roots) ? project.roots.filter(
        (root) => typeof root?.path === 'string' && path.isAbsolute(root.path),
      ) : [];
      projects.push({ id: project.id, label: project.name || project.id, roots });
    }
    cursor = page.nextCursor;
  } while (cursor);
  return projects;
}

export function createProjects(options = {}) {
  const home = path.resolve(options.codexHome ?? (process.env.CODEX_HOME?.trim() || path.join(os.homedir(), '.codex')));
  const dir = path.join(home, 'action-hub', 'projects');
  const cwd = options.cwd === undefined ? process.cwd() : options.cwd;
  const pluginRoot = options.pluginRoot ?? process.env.PLUGIN_ROOT;
  const server = createAppServer(home);
  const request = options.request ?? server.request;
  const file = (id) => {
    if (!validId(id)) throw new Error('无效的项目 ID');
    return path.join(dir, `${id}.json`);
  };

  // Concurrent UI snapshot and scope resolution can share a single listing.
  // Never cache a thread-to-project binding across calls: threads can move.
  let listing;
  function registry() {
    listing ??= listProjects(request).finally(() => { listing = undefined; });
    return listing;
  }

  async function savedScope(id) {
    const scope = await readProjectScope(file(id));
    return scope ? normalizeProjectScope(scope) : null;
  }

  async function savedIds() {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
    return entries.filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
      .map((entry) => entry.name.slice(0, -5)).filter(validId);
  }

  async function list(management = false) {
    const registered = await registry().catch(() => null);
    if (registered && !management) return registered.map(({ id, label }) => ({ id, label }));
    const projects = await Promise.all((registered ?? []).map(async ({ id, label, roots }) => ({
      id, label, scope: await savedScope(id), ...(roots.length && { path: roots[0].path }),
    })));
    // Only a complete listing can identify detached scopes. On a CLI failure
    // retain the saved projects in the manual picker as well as management.
    const known = new Set(projects.map(({ id }) => id));
    const local = await savedIds().catch(() => []);
    for (const id of local) {
      if (known.has(id)) continue;
      const scope = await savedScope(id);
      if (scope) projects.push({
        id, label: scope.label || id, ...(management && { scope }), ...(registered && { detached: true }),
      });
    }
    return projects;
  }

  // Serialize local read-modify-write operations with ordinary saves/resets.
  let pending = Promise.resolve();
  function write(task) {
    const result = pending.then(task);
    pending = result.catch(() => {});
    return result;
  }

  async function removeReferences(kind, value) {
    const fields = kind === 'group' ? ['groups', 'excludeGroups'] : ['actions', 'excludeActions'];
    // Include detached projects. An empty profile must stay saved so it
    // cannot silently inherit the default group after its last rule is gone.
    for (const id of await savedIds()) {
      const scope = await savedScope(id);
      if (!scope || !fields.some((key) => scope[key].includes(value))) continue;
      for (const key of fields) scope[key] = scope[key].filter((entry) => entry !== value);
      await writeProjectScope(file(id), scope);
    }
  }

  function globalScope() {
    return { id: '', label: '全局', source: 'global', scope: normalizeProjectScope() };
  }

  async function project(id, source, label) {
    const scope = await savedScope(id);
    return { id, label: label || scope?.label || id, source, configured: scope !== null, scope: scope ?? normalizeProjectScope() };
  }

  async function fromCwd(directory, registered) {
    if (typeof directory !== 'string' || !path.isAbsolute(directory)
      || samePath(directory, pluginRoot)) return globalScope();
    const projects = registered ?? await registry().catch(() => []);
    if (projects.length === 0) return globalScope();
    const root = await resolveProjectRoot(directory, projects.flatMap((item) => item.roots));
    const matches = projects.filter((item) => item.roots.some((r) => samePath(r.path, root)));
    if (matches.length !== 1) return globalScope();
    return project(matches[0].id, 'cwd', matches[0].label);
  }

  // thread/read returns null both for ordinary directory-based desktop chats
  // and after a detach. Remember only whether we saw an explicit link, never
  // its project or permissions. A known detach must not reopen the old cwd.
  const linkedThreads = new Set();
  async function resolve(meta, ui) {
    const threadId = meta?.threadId ?? meta?.thread_id ?? meta?.['x-codex-turn-metadata']?.thread_id;
    if (meta?.projectId !== undefined) {
      if (!validId(meta.projectId)) return globalScope();
      if (validId(threadId)) linkedThreads.add(threadId);
      return project(meta.projectId, 'project');
    }
    let draft = !threadId || (typeof threadId === 'string' && threadId.startsWith('client-new-thread:'));
    if (validId(threadId)) {
      const result = await request('thread/read', { threadId, includeTurns: false }).catch((error) => {
        draft = /^thread not loaded(?:\s*:|$)/u.test(error.message);
        return null;
      });
      const thread = result?.thread;
      if (thread?.projectId != null) {
        if (!validId(thread.projectId)) return globalScope();
        linkedThreads.add(threadId);
        return project(thread.projectId, 'thread');
      }
      if (linkedThreads.has(threadId)) return globalScope();
      if (thread?.threadSource === 'mcp_extension_host') draft = true;
      else if (thread) return fromCwd(thread.cwd);
    }
    // Desktop reuses one ephemeral MCP thread for unrelated blank drafts.
    // Only the panel can use the composer or carry a choice into its modal.
    if (ui?.projectId !== undefined) return ui.projectId === '' ? globalScope() : project(ui.projectId, 'manual');
    if (ui?.surface !== 'palette') return fromCwd(cwd);
    const registered = await registry().catch(() => []);
    const read = options.composerProject ?? composerProject;
    const name = draft && registered.length ? await read(registered) : undefined;
    if (name === null) return globalScope();
    if (name === undefined) {
      const local = await fromCwd(cwd, registered);
      if (local.id) return local;
    } else {
      const matches = registered.filter((entry) => entry.label === name);
      if (matches.length === 1) return project(matches[0].id, 'composer', name);
    }
    return { ...globalScope(), source: 'unresolved' };
  }

  return {
    resolve,
    list,
    save: (id, profile) => write(() => writeProjectScope(file(id), profile)),
    clear: (id) => write(() => deleteProjectScope(file(id))),
    removeReferences: (kind, value) => write(() => removeReferences(kind, value)),
    close: server.close,
  };
}
