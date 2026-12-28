import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';
import { createStore, SKILL_NAME_RE } from 'action-hub';
import { appTool, skillTool } from './catalog.js';
import { seedAssistant } from './builtin.js';
import { importCommand } from './imports.js';
import { createProjects } from './projects.js';
import { sessionStart } from './session-start.js';
import { preferenceFields, readPreferences, savePreferences } from './preferences.js';

const pluginRoot = fileURLToPath(new URL('.', import.meta.url));
const asset = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');
const { name, version } = JSON.parse(asset('.codex-plugin/plugin.json'));
const icon = Buffer.from(asset('icon.svg')).toString('base64');
const icons = [{ src: 'data:image/svg+xml;base64,' + icon, mimeType: 'image/svg+xml' }];
const store = createStore();
const projects = createProjects({ pluginRoot });
const mimeType = 'text/html;profile=mcp-app';
const local = { openWorldHint: false, destructiveHint: false };
const skillName = z.string().regex(SKILL_NAME_RE);
const args = z.string().optional();
const ids = z.array(z.string());
const projectId = z.string();
const mode = z.enum(['command', 'skill']);
const action = z.object({
  name: skillName, description: z.string(), prompt: z.string(), mode,
  argsHint: args, groups: ids, pinned: z.boolean().optional(),
});
const scope = z.object({
  label: z.string().optional(), groups: ids, actions: ids, excludeGroups: ids, excludeActions: ids,
});
const decisions = z.array(z.object({ key: z.string(), mode: z.enum(['skip', 'create-command', 'create-skill', 'update']) }));
const files = z.array(z.strictObject({ name: z.string().min(1).max(4096), base64: z.string() })).min(1).max(2048);
const appInputs = {
  savePreferences: preferenceFields,
  snapshot: { surface: z.enum(['management', 'palette']), projectId: projectId.optional() },
  detail: { name: skillName },
  template: { name: skillName, projectId: projectId.optional() },
  expand: { name: skillName, args, projectId: projectId.optional() },
  touch: { name: skillName, projectId: projectId.optional() },
  create: { action },
  update: { name: skillName, action },
  remove: { name: skillName },
  pin: { name: skillName, pinned: z.boolean() },
  setMode: { name: skillName, mode },
  setBuiltinGroups: { name: skillName, groups: ids },
  saveGroup: {
    id: z.string().optional(), name: z.string(), global: z.boolean(), includes: ids,
    actions: z.array(skillName).optional(),
  },
  deleteGroup: { id: z.string() },
  setDefaultGroup: { id: z.string() },
  saveScope: { projectId, scope },
  clearScope: { projectId },
  exportZip: { name: skillName.optional(), names: z.array(skillName).min(1).optional(), saveLocally: z.boolean().optional() },
  previewZip: { base64: z.string() },
  importZip: { base64: z.string(), decisions },
  previewFolder: { files },
  importFolder: { files, decisions },
};

function registerApp(server, surface, type) {
  const resourceUri = 'ui://action-hub/' + surface + '-' + version + '.html';
  const ui = { csp: { connectDomains: [], resourceDomains: [] } };
  server.registerResource(surface, resourceUri, { mimeType, _meta: { ui } }, async () => ({
    contents: [{
      uri: resourceUri, mimeType, _meta: { ui },
      text: asset('app.html').replace('data-surface=""', 'data-surface="' + surface + '"'),
    }],
  }));
  // The modal is loaded by requestModal from the thread UI. It has no tool
  // of its own and the HTML contains no library or conversation data.
  if (!type) return;
  server.registerTool('action_hub_' + surface, {
    title: 'Action Hub', icons, inputSchema: z.strictObject({}),
    annotations: { ...local, readOnlyHint: true },
    _meta: {
      ui: { resourceUri, visibility: ['app'] },
      'openai/ui': { entrypoints: [{ type }] },
    },
  }, async () => ({ content: [] }));
}

function createServer() {
  const server = new McpServer({ name, version, icons }, {
    instructions: 'Use action_hub_list_skills to discover local skills relevant to the task. Read a matching skill by name before using it.',
  });
  registerApp(server, 'management', 'global');
  registerApp(server, 'palette', 'thread');
  registerApp(server, 'picker');
  server.registerTool('action_hub_ui', {
    title: '管理本地 Action 库',
    inputSchema: z.looseObject({ op: z.enum(Object.keys(appInputs)) }),
    annotations: { openWorldHint: false, readOnlyHint: false, destructiveHint: true },
    _meta: { ui: { visibility: ['app'] } },
  }, async ({ op, ...params }, ctx) => {
    // Keep user-only data, including errors, out of both model-facing channels.
    try {
      const parsed = z.strictObject(appInputs[op]).parse(params);
      const data = op === 'savePreferences' ? await savePreferences(parsed)
        : await appTool(store, projects, ctx.mcpReq._meta, { op, ...parsed });
      if (op === 'snapshot') data.preferences = await readPreferences();
      return { content: [], _meta: { data } };
    } catch (error) {
      return { isError: true, content: [], _meta: { error: error.message } };
    }
  });

  function skill(op, description, fields) {
    const tool = op === 'list' ? 'list_skills' : 'read_' + op;
    server.registerTool('action_hub_' + tool, {
      description, inputSchema: z.strictObject(fields),
      annotations: { ...local, readOnlyHint: op !== 'skill' },
      _meta: { ui: { visibility: ['model'] } },
    }, async (input, ctx) => {
      try {
        const data = await skillTool(store, projects, ctx.mcpReq._meta, op, input);
        return { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data };
      } catch {
        // Private, out-of-scope and nonexistent names must be indistinguishable.
        return { isError: true, content: [{ type: 'text', text: '当前范围内无法读取此 Skill 或资源。' }] };
      }
    });
  }
  skill('list', 'Discover available Action Hub skills in the current project. Optionally filter by name or description.', {
    query: z.string().optional(),
  });
  skill('skill', 'Read a listed skill and its resource index. Optional args fill its template. Records usage locally.', {
    name: skillName, args,
  });
  skill('resource', 'Read a UTF-8 text resource up to 64 KiB by its exact path from the skill resource index.', {
    name: skillName, path: z.string(),
  });
  return server;
}

if (process.argv[2] === 'session-start') {
  try {
    const event = JSON.parse(readFileSync(0, 'utf8'));
    console.log(JSON.stringify(await sessionStart(store, event, pluginRoot)));
  } catch {
    // Discovery is optional. Do not interrupt a turn or expose local errors.
    console.log('{}');
  }
} else if (process.argv.length > 2) {
  // Local shell only. The model-facing MCP tools cannot write to the library.
  try {
    console.log(JSON.stringify(await importCommand(store, process.argv.slice(2))));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
} else {
  await seedAssistant(store);
  process.stdin.once('end', () => projects.close());
  serveStdio(createServer, {
    // Base64 transport of a 16 MiB ZIP plus the per-skill import decisions.
    transport: new StdioServerTransport(process.stdin, process.stdout, { maxBufferSize: 24 * 1024 * 1024 }),
  });
}
