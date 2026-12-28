// Embedded in the stdio command so Codex can supply the thread's working
// directory. Never resolve a script or package relative to the user's project.
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const home = process.env.CODEX_HOME?.trim() || path.join(homedir(), '.codex');
if (!path.isAbsolute(home)) throw new Error('CODEX_HOME 必须是绝对路径');
const [marketplace, name, version] = process.argv[1].split('/');
const cache = path.join(home, 'plugins', 'cache', marketplace, name);
const versioned = path.join(cache, version);
const dir = existsSync(versioned) ? versioned : path.join(cache, 'local');
const manifest = JSON.parse(readFileSync(path.join(dir, '.codex-plugin', 'plugin.json'), 'utf8'));
if (manifest.name !== name || manifest.version !== version) throw new Error('Action Hub 安装版本不匹配，请重新安装');
await import(pathToFileURL(path.join(dir, 'server.mjs')).href);
