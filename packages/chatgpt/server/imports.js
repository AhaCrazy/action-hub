import { promises as fs } from 'node:fs';
import path from 'node:path';
import { applyZipPlan, createZip, listFiles, MAX_DESCRIPTION, previewZipBuffer, SKILL_FILE } from 'action-hub';
import { ASSISTANT } from './builtin.js';

export const MAX_ZIP = 16 * 1024 * 1024;

// Browser-selected files carry relative paths, never host filesystem paths.
// Reject ambiguous paths before the ZIP reader can normalize or merge them.
export function folderZip(files) {
  const names = new Set();
  let remaining = MAX_ZIP;
  return createZip(files.map(({ name, base64 }) => {
    const parts = name.split('/');
    if (parts.some((part) => !part || part.startsWith('.') || /[. ]$/u.test(part)
      || /[\\:"<>|?*\p{Cc}]/u.test(part) || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/iu.test(part))) {
      throw new Error('目录中包含无效的相对路径');
    }
    const key = name.normalize('NFC').toLowerCase();
    if (names.has(key)) throw new Error('目录中存在重复文件名');
    names.add(key);
    if (Buffer.byteLength(base64, 'base64') > remaining) throw new Error('目录超过 16 MiB');
    const data = Buffer.from(base64, 'base64');
    if (data.toString('base64') !== base64) throw new Error('目录文件编码无效');
    remaining -= data.length;
    return { name, data };
  }));
}

// Both the management UI and the local import command use this policy.
export async function previewImport(store, buffer) {
  if (buffer.length > MAX_ZIP) throw new Error('ZIP 超过 16 MiB');
  const { items } = await previewZipBuffer(store, store.dataDir, buffer);
  return items.map(({ key, name, description, status, resources, fingerprint }) => {
    if (name === ASSISTANT) status = 'conflict';
    // Reject before any replacement. The store would truncate the frontmatter.
    if (status !== 'conflict' && description.length > MAX_DESCRIPTION) {
      throw new Error(name + ' 的描述超过 ' + MAX_DESCRIPTION + ' 字符，请缩短后再导入。');
    }
    const modes = status === 'new' ? ['create-command', 'create-skill', 'skip']
      : status === 'update' ? ['skip', 'update'] : ['skip'];
    return { key, name, description, status, modes, defaultMode: modes[0], fingerprint, resourceCount: resources.length };
  });
}

export async function applyImport(store, buffer, items, decisions) {
  const seen = new Set();
  for (const { key, mode } of decisions) {
    const item = items.find((entry) => entry.key === key);
    if (seen.has(key) || !item?.modes.includes(mode)) throw new Error('导入选项无效或内容有变化，请重新预览');
    seen.add(key);
  }
  return applyZipPlan(store, store.dataDir, buffer, decisions, [ASSISTANT]);
}

// Snapshot only the portable files. In particular, selecting a single
// SKILL.md must never copy its siblings or the user's whole working tree.
async function sourceZip(source) {
  const stat = await fs.lstat(source);
  if (stat.isFile() && path.extname(source).toLowerCase() === '.zip') {
    if (stat.size > MAX_ZIP) throw new Error('ZIP 超过 16 MiB');
    return fs.readFile(source);
  }
  const folder = stat.isDirectory();
  if (!folder && (!stat.isFile() || path.basename(source) !== SKILL_FILE)) {
    throw new Error('请选择标准 Skill 目录、单独的 SKILL.md 或 ZIP');
  }
  const entries = [];
  let size = 0;
  async function add(name, file) {
    const info = await fs.lstat(file);
    if (!info.isFile()) throw new Error('仅支持普通文件');
    size += info.size;
    if (size > 128 * 1024 * 1024 || entries.length >= 2048) throw new Error('Skill 目录过大');
    entries.push({ name, data: await fs.readFile(file) });
  }
  await add(SKILL_FILE, folder ? path.join(source, SKILL_FILE) : source);
  if (folder) {
    for (const name of await listFiles(source)) await add(name, path.join(source, name));
  }
  return createZip(entries);
}

export async function importCommand(store, [command, source, ...args]) {
  const preview = command === 'import-preview';
  if (!source || !path.isAbsolute(source) || (preview ? args.length : command !== 'import-apply' || !args.length)) {
    throw new Error('用法：import-preview <绝对路径> 或 import-apply <绝对路径> <key>=<操作> ...');
  }
  const buffer = await sourceZip(source);
  const items = await previewImport(store, buffer);
  if (preview) return { items };
  const decisions = args.map((arg) => {
    const [key, mode, ...extra] = arg.split('=');
    if (extra.length) throw new Error('请按 key=操作 传入导入选项');
    return { key, mode };
  });
  const result = await applyImport(store, buffer, items, decisions);
  const { actions } = await store.read();
  const verified = [];
  for (const { key, mode } of decisions) {
    if (mode === 'skip') continue;
    const item = items.find((entry) => entry.key === key);
    const saved = actions.find((action) => action.name === item.name);
    if (!saved || saved.fingerprint !== item.fingerprint
        || (mode !== 'update' && mode !== 'create-' + saved.mode)) {
      throw new Error('导入后核对失败，请检查共享库中的 ' + item.name);
    }
    verified.push({ name: saved.name, mode: saved.mode, groups: saved.groups });
  }
  if (result.conflicts || result.imported + result.updated !== verified.length) {
    throw new Error('部分条目导入失败，请重新预览并核对已导入的条目。');
  }
  return { ...result, verified };
}
