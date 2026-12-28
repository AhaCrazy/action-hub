import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';

export const preferenceFields = {
  closeAfterInsert: z.boolean(),
  showQuickLaunch: z.boolean(),
  showGroupBar: z.boolean(),
};

const file = path.resolve(process.env.CODEX_HOME?.trim() || path.join(os.homedir(), '.codex'),
  'action-hub', 'preferences.json');

export async function readPreferences() {
  const defaults = { closeAfterInsert: true, showQuickLaunch: true, showGroupBar: true };
  try {
    const data = JSON.parse(await fs.readFile(file, 'utf8'));
    for (const key of Object.keys(defaults)) if (typeof data?.[key] === 'boolean') defaults[key] = data[key];
  } catch (error) {
    // Broken preferences must not prevent access to the library.
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  }
  return defaults;
}

export async function savePreferences(preferences) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    await fs.writeFile(temp, JSON.stringify(preferences, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    await fs.rename(temp, file);
  } finally {
    await fs.rm(temp, { force: true });
  }
  return preferences;
}
