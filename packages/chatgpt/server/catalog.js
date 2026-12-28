import { promises as fs } from 'node:fs';
import path from 'node:path';

import {
  actionAvailable, blockedGroupIds, currentUsagePeriods, expandGroupIds, expandPrompt,
  exportZipBuffer, selectedGroupIds, sortActions,
} from 'action-hub';
import { ASSISTANT, readCatalog } from './builtin.js';
import { MAX_ZIP, folderZip, previewImport, applyImport } from './imports.js';

const MAX_TEXT = 64 * 1024;

function resourceAllowed({ name }) {
  return !name.includes('\\') && name.split('/').every((part) => !part.startsWith('.'));
}

// Only open files enumerated by core under the selected skill. Never resolve
// model-supplied paths relative to cwd or expose absolute paths in responses.
async function resourceText(action, name) {
  const item = action.resources.find((file) => file.name === name && resourceAllowed(file));
  if (!item || item.bytes > MAX_TEXT) throw new Error('资源不可用');
  const file = path.join(action.dir, item.name);
  if (path.relative(await fs.realpath(action.dir), await fs.realpath(file)).split(path.sep).join('/') !== item.name) {
    throw new Error('资源不可用');
  }
  const data = await fs.readFile(file);
  if (data.length > MAX_TEXT || data.includes(0)) throw new Error('资源不可用');
  return { name: action.name, path: item.name, text: new TextDecoder('utf-8', { fatal: true }).decode(data) };
}

async function scopedCatalog(store, projects, meta, ui) {
  const [data, project] = await Promise.all([readCatalog(store), projects.resolve(meta, ui)]);
  // A saved, empty scope is an explicit choice. Detached threads never
  // inherit a new project's default group.
  if (project.id && !project.configured && data.state.defaultGroup) {
    project.scope.groups = [data.state.defaultGroup];
  }
  return { ...data, project };
}

async function available(store, projects, meta, ui) {
  const { actions, state, project } = await scopedCatalog(store, projects, meta, ui);
  return actions.filter((action) => actionAvailable(action, project.scope, state.groups));
}

// No project selector, directory or usage data crosses into this API. A fresh
// read is necessary even when the user just discovered the skill by name.
export async function skillTool(store, projects, meta, op, input) {
  const actions = await available(store, projects, meta);
  const skills = actions.filter((entry) => entry.mode === 'skill');
  if (op === 'list') {
    const query = (input.query ?? '').trim().toLowerCase();
    return {
      skills: sortActions(skills)
        .filter((item) => (item.name + ' ' + item.description).toLowerCase().includes(query))
        .map(({ name, description, argsHint }) => ({ name, description, argsHint })),
    };
  }
  const action = skills.find((entry) => entry.name === input.name);
  if (!action) throw new Error('Skill 不可用');
  if (op === 'resource') return resourceText(action, input.path);
  const content = expandPrompt(action.prompt, { args: input.args });
  await store.touch(action.name);
  return {
    name: action.name, description: action.description, content,
    resources: action.resources.filter(resourceAllowed),
  };
}

function summary({ id, name, mode, description, prompt, argsHint, pinned, groups, usage, resources, builtin,
  createdAt = 0, updatedAt = 0 }) {
  return { id, name, mode, description, prompt, argsHint, pinned, groups, usage, resources, builtin, createdAt, updatedAt };
}

function paletteGroups(groups, scope, actions) {
  // A visible Action can also belong to a disabled group. Only traverse
  // granted branches, keeping parents with visible descendants.
  const granted = selectedGroupIds(scope, groups);
  const blocked = blockedGroupIds(scope, groups);
  const enabled = groups.filter(({ id }) => granted.has(id) && !blocked.has(id));
  const members = new Set(actions.flatMap((item) => item.groups).filter((id) => granted.has(id) && !blocked.has(id)));
  const visible = enabled.filter(({ id }) => [...expandGroupIds(enabled, [id])].some((group) => members.has(group)));
  const ids = new Set(visible.map((group) => group.id));
  return visible.map((group) => ({ ...group, includes: group.includes.filter((id) => ids.has(id)) }));
}

async function snapshot(store, projects, meta, input) {
  const management = input.surface === 'management';
  const [data, choices] = await Promise.all([
    scopedCatalog(store, projects, meta, input), projects.list(management),
  ]);
  const { project } = data;
  const { groups, defaultGroup } = data.state;
  // The shared order puts built-ins last. An explicit pin must still move
  // the assistant above unpinned actions in both desktop views.
  const ordered = sortActions(data.actions).sort((a, b) => Number(b.pinned) - Number(a.pinned));
  const actions = ordered.flatMap((action) => {
    const available = actionAvailable(action, project.scope, groups);
    if (!management && !available) return [];
    return [{ ...summary(action), available }];
  });
  if (management && project.id && !choices.some(({ id }) => id === project.id)) {
    choices.push({ id: project.id, label: project.label, scope: project.configured ? project.scope : null });
  }
  const label = choices.find(({ id }) => id === project.id)?.label ?? project.label;
  return {
    actions, groups: management ? groups : paletteGroups(groups, project.scope, actions),
    project: { ...project, label }, projects: choices, usagePeriods: currentUsagePeriods(),
    ...(management && { defaultGroup, dataDir: store.dataDir, invalid: data.invalid }),
  };
}

async function zip(store, input) {
  if (input.op === 'exportZip') {
    if (input.name && input.names) throw new Error('请使用单选或多选中的一种导出方式');
    const { buffer, filename } = await exportZipBuffer(store, store.dataDir, input.names ?? input.name, [ASSISTANT]);
    if (buffer.length > MAX_ZIP) throw new Error('ZIP 超过 16 MiB，请单独导出 Action');
    if (input.saveLocally) {
      const dir = path.join(store.dataDir, 'exports');
      await fs.mkdir(dir, { recursive: true });
      const savedTo = path.join(dir, Date.now() + '-' + filename);
      await fs.writeFile(savedTo, buffer, { flag: 'wx', mode: 0o600 });
      return { savedTo };
    }
    return { base64: buffer.toString('base64'), filename };
  }
  const buffer = input.files ? folderZip(input.files) : Buffer.from(input.base64, 'base64');
  const items = await previewImport(store, buffer);
  if (input.op === 'previewZip' || input.op === 'previewFolder') {
    return { items: items.map(({ key, name, description, status, modes, defaultMode, resourceCount }) =>
      ({ key, name, description, status, modes, defaultMode, resourceCount })) };
  }
  return applyImport(store, buffer, items, input.decisions);
}

// Invoked only through the app-visible tool. Management can edit the whole
// library, while insertion is scoped independently on every request.
export async function appTool(store, projects, meta, input) {
  const { op, name, projectId } = input;
  if ((op === 'create' && input.action.name === ASSISTANT)
      || (name === ASSISTANT && ['update', 'remove', 'setMode', 'exportZip'].includes(op))
      || (op === 'exportZip' && input.names?.includes(ASSISTANT))) {
    throw new Error('内置 Command 只读，不能覆盖、删除或导出。');
  }
  switch (op) {
    case 'snapshot': return snapshot(store, projects, meta, input);
    case 'detail': {
      const item = (await readCatalog(store)).actions.find((entry) => entry.name === name);
      if (!item) throw new Error('找不到 Action，请刷新');
      return summary(item);
    }
    case 'template':
    case 'expand':
    case 'touch': {
      const actions = await available(store, projects, meta, input);
      const item = actions.find((entry) => entry.name === name);
      if (!item) throw new Error('当前范围内没有此 Action，请刷新');
      if (op === 'template') return { text: item.prompt };
      if (op === 'expand') {
        // Material being imported may itself contain date and argument tokens.
        return { text: item.builtin ? item.prompt.replace('{{args}}', () => input.args ?? '')
          : expandPrompt(item.prompt, { args: input.args }) };
      }
      await store.touch(name);
      break;
    }
    case 'create': await store.create(input.action); break;
    case 'update': await store.update(name, { ...input.action, name }); break;
    case 'remove':
      await store.remove(name);
      await projects.removeReferences('action', name);
      break;
    case 'setMode':
      if (!(await store.readLibrary()).skills.some((entry) => entry.name === name)) throw new Error('找不到 Action，请刷新');
      await store.setMode(name, input.mode);
      break;
    case 'pin':
      if (name === ASSISTANT) await store.setPinned(name, input.pinned);
      else await store.update(name, { pinned: input.pinned });
      break;
    case 'setBuiltinGroups':
      if (name !== ASSISTANT) throw new Error('未找到此内置 Command');
      await store.setActionGroups(name, input.groups);
      break;
    case 'saveGroup': {
      const group = await store.saveGroup(input, [ASSISTANT]);
      return { id: group.id };
    }
    case 'deleteGroup':
      await store.deleteGroup(input.id);
      await projects.removeReferences('group', input.id);
      break;
    case 'setDefaultGroup': await store.setDefaultGroup(input.id); break;
    case 'saveScope': await projects.save(projectId, input.scope); break;
    case 'clearScope': await projects.clear(projectId); break;
    case 'exportZip':
    case 'previewFolder':
    case 'importFolder':
    case 'previewZip':
    case 'importZip': return zip(store, input);
    default: throw new Error('不支持此操作');
  }
  return {};
}
