// Optional end-to-end smoke test for a built plugin, with codex on PATH.
// Codex installs and launches the real plugin without using a desktop window.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { promises as fs } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createStore, writeProjectScope } from 'action-hub';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'smoke-codex-'));
const home = path.join(root, 'home');
const codexHome = path.join(root, 'codex');
const cwd = path.join(root, 'project');
const store = createStore({ dataDir: path.join(root, 'library') });
const marketplace = '.agents/plugins/marketplace.json';
const plugin = 'packages/chatgpt/dist';
const server = 'action-hub';
const assistant = 'action-import-assistant';

// The loopback Responses endpoint requests one tool call and captures its output.
let modelTools;
let startupContext;
let output;
let sequence = 0;
const provider = createServer(async (req, res) => {
  if (!req.url.endsWith('/responses')) return res.writeHead(404).end();
  let body = '';
  for await (const chunk of req) body += chunk;
  const { tools, input } = JSON.parse(body);
  const namespace = tools.find(t => t.tools?.some(tool => tool.name === 'action_hub_list_skills'));
  const id = 'probe' + (++sequence);
  let item;
  if (sequence === 1) {
    startupContext = input.filter(item => item.role === 'developer')
      .flatMap(item => item.content).find(part => part.text?.includes('Action Hub skills available'))?.text;
    modelTools = namespace?.tools.map(tool => tool.name).sort();
    item = { type: 'function_call', namespace: namespace?.name, name: 'action_hub_list_skills', arguments: '{}', call_id: id };
  } else {
    output = JSON.stringify(input.findLast(t => t.type === 'function_call_output')?.output);
    item = { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Done' }] };
  }
  Object.assign(item, { id, status: 'completed' });
  res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'close' });
  function emit(type, event) {
    res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...event })}\n\n`);
  }
  emit('response.created', { response: { id, status: 'in_progress', output: [] } });
  emit('response.output_item.added', { output_index: 0, item: { ...item, status: 'in_progress' } });
  emit('response.output_item.done', { output_index: 0, item });
  emit('response.completed', { response: { id, status: 'completed', output: [item] } });
  res.end();
});

async function check(child) {
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const send = data => child.stdin.write(JSON.stringify(data) + '\n');
  let seq = 0;
  async function receive(predicate) {
    while (true) {
      const line = await lines.next();
      assert(!line.done, 'Codex exited unexpectedly');
      const message = JSON.parse(line.value);
      if (message.method && message.id != null) send({ id: message.id, error: { code: -32601, message: 'Unsupported' } });
      if (predicate(message)) return message;
    }
  }
  async function request(method, params) {
    const id = ++seq;
    send({ id, method, params });
    const reply = await receive(m => !m.method && m.id === id);
    if (reply.error) throw new Error(method + ': ' + reply.error.message);
    return reply.result;
  }

  const init = await request('initialize', { clientInfo: { name: 'hub-smoke', version: '1' }, capabilities: { experimentalApi: true } });
  send({ method: 'initialized' });
  console.log(init.userAgent);
  assert.equal(await fs.realpath(init.codexHome), await fs.realpath(codexHome), 'Expected isolated CODEX_HOME');
  await request('plugin/list', { cwds: [cwd], marketplaceKinds: ['local'] });
  await request('plugin/install', { marketplacePath: path.join(home, marketplace), pluginName: server });
  // Trust only this fixture's installed hook in the disposable CODEX_HOME.
  const { data: [inventory] } = await request('hooks/list', { cwds: [cwd] });
  const hook = inventory.hooks.find(h => h.pluginId === 'action-hub@action-hub-local' && h.eventName === 'sessionStart');
  assert.ok(hook, 'Missing Action Hub SessionStart');
  assert.equal(hook.matcher, '^startup$');
  const [commandHash, contentHash] = hook.currentHash.split('/');
  assert.ok(commandHash && contentHash);
  await fs.appendFile(path.join(codexHome, 'config.toml'), '\n[hooks.state.' + JSON.stringify(hook.key)
    + ']\ntrusted_hash = ' + JSON.stringify(commandHash) + '\ntrusted_content_hash = ' + JSON.stringify(contentHash) + '\n');
  const projects = [];
  for (const name of ['alpha', 'beta']) {
    const dir = path.join(cwd, name);
    await fs.mkdir(dir);
    const { project } = await request('project/create', { name, roots: [{ path: dir }], idempotencyKey: name });
    projects.push(project);
    await store.create({ name, mode: 'skill', description: name, prompt: 'Body of ' + name });
    await writeProjectScope(path.join(codexHome, 'action-hub', 'projects', project.id + '.json'), {
      actions: [name], excludeActions: name === 'beta' ? [assistant] : [],
    });
  }
  await store.create({ name: 'ui-only', mode: 'command', description: 'Command', prompt: 'Private', groups: ['common'] });
  // Opening an extension on a blank draft uses a shared thread with no cwd
  // argument. A separate app-server cannot read that thread.
  const { thread: extension } = await request('thread/start', {
    ephemeral: true, permissions: ':read-only', threadSource: 'mcp_extension_host',
  });
  const draft = async (args) => (await request('mcpServer/tool/call', {
    threadId: extension.id, server, tool: 'action_hub_ui', arguments: args,
  }))._meta.data;
  const panel = { op: 'snapshot', surface: 'palette' };
  assert.equal((await draft(panel)).project.source, 'unresolved');
  for (const { id, name } of projects) {
    const snapshot = await draft({ ...panel, projectId: id });
    assert.deepEqual(snapshot.actions.filter((item) => item.mode === 'skill').map((item) => item.name), [name]);
    assert.equal((await draft({ op: 'expand', projectId: id, name })).text, 'Body of ' + name);
  }
  assert.equal((await draft(panel)).project.source, 'unresolved');

  // Desktop creates chats under a workspace without setting a project ID.
  const { thread } = await request('thread/start', {
    cwd: path.join(cwd, 'alpha'), sandbox: 'read-only', approvalPolicy: 'never',
  });
  const threadId = thread.id;
  const call = (tool, args) => request('mcpServer/tool/call', { threadId, server, tool, arguments: args });
  const auto = async () => {
    const result = await call('action_hub_ui', { op: 'snapshot', surface: 'palette' });
    assert.equal(result._meta.data.project.source, 'cwd');
    assert.equal(result._meta.data.project.id, projects[0].id);
    assert.deepEqual(result._meta.data.actions.map(a => a.name).sort(), [assistant, 'alpha', 'ui-only']);
  };
  const { data } = await request('mcpServerStatus/list', { threadId });
  const hub = data.find(s => s.name === server);
  assert(hub?.tools.action_hub_ui, 'Missing Action Hub UI');
  assert.equal(hub.tools.action_hub_picker, undefined);
  for (const [surface, type] of [['management', 'global'], ['palette', 'thread']]) {
    const meta = hub.tools['action_hub_' + surface]._meta;
    assert.equal(meta['openai/ui'].entrypoints[0].type, type);
    const { resourceUri } = meta.ui;
    const { contents } = await request('mcpServer/resource/read', { threadId, server, uri: resourceUri });
    assert(contents[0].text.includes(`data-surface="${surface}"`));
  }
  const uri = hub.tools.action_hub_palette._meta.ui.resourceUri.replace('/palette-', '/picker-');
  const { contents: [picker] } = await request('mcpServer/resource/read', { threadId, server, uri });
  assert.equal(picker.uri, uri);
  assert.equal(picker.mimeType, 'text/html;profile=mcp-app');
  assert.match(picker.text, /<body\b[^>]*data-surface="picker"/u);
  await auto();
  await request('turn/start', { threadId, input: [{ type: 'text', text: 'Check skills' }] });
  const { params } = await receive(m => m.method === 'turn/completed');
  assert.equal(params.turn.status, 'completed');
  assert.match(startupContext, /alpha/u);
  assert.doesNotMatch(startupContext, /beta|ui-only|action-import-assistant|Body of/u);
  assert.deepEqual(modelTools, ['action_hub_list_skills', 'action_hub_read_resource', 'action_hub_read_skill']);
  assert.match(output, /alpha/u);
  assert.doesNotMatch(output, /beta|ui-only|action-import-assistant/u);
  assert.equal((await request('thread/read', { threadId, includeTurns: false })).thread.projectId, null);
  await auto();

  // Moving the thread leaves its cwd pointing to alpha.
  await request('thread/metadata/update', { threadId, projectId: projects[1].id });
  const palette = await call('action_hub_ui', { op: 'snapshot', surface: 'palette' });
  assert.equal(palette._meta.data.project.id, projects[1].id);
  assert.deepEqual(palette._meta.data.actions.map(a => a.name).sort(), ['beta', 'ui-only']);
  assert.equal((await call('action_hub_ui', { op: 'template', name: assistant })).isError, true);
  assert.equal((await call('action_hub_read_skill', { name: 'alpha' })).isError, true);
  assert.equal((await call('action_hub_read_skill', { name: 'beta' })).structuredContent.name, 'beta');
  await store.setMode('beta', 'command');
  assert.equal((await call('action_hub_read_skill', { name: 'beta' })).isError, true);
  await request('thread/metadata/update', { threadId, projectId: '' });
  const global = await call('action_hub_ui', { op: 'snapshot', surface: 'palette' });
  assert.deepEqual(global._meta.data.actions.map(a => a.name), ['ui-only', assistant]);
  assert.equal(global._meta.data.actions[1].builtin, true);
  assert.match((await call('action_hub_ui', { op: 'template', name: assistant }))._meta.data.text, /Codex/u);
  assert.equal((await call('action_hub_read_skill', { name: assistant })).isError, true);
  console.log('PASS marketplace install, panel and picker, scoped SessionStart before first model request, model visibility, move and detach, live Skill → Command');
}

let child;
try {
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  await fs.cp(path.join(repo, marketplace), path.join(home, marketplace));
  await fs.cp(path.join(repo, plugin), path.join(home, plugin), {
    recursive: true, filter: (file) => path.basename(file) !== 'ComposerProject.exe',
  });
  await fs.mkdir(cwd);
  await fs.mkdir(codexHome);
  await fs.writeFile(path.join(codexHome, 'config.toml'), `model_provider = "smoke"
model = "local-check"
[model_providers.smoke]
name = "Mock"
base_url = "http://127.0.0.1:${provider.address().port}/v1"
wire_api = "responses"
[analytics]
enabled = false
[features]
plugins = true
[projects.${JSON.stringify(cwd)}]
trust_level = "trusted"
`);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(ComSpec|Path|PathExt|SystemRoot|windir|TEMP|TMP|SystemDrive|OS|ProgramFiles.*|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE)$/iu.test(key)));
  Object.assign(env, {
    CODEX_HOME: codexHome, ACTION_HUB_HOME: store.dataDir, USERPROFILE: home, HOME: home,
    APPDATA: path.join(home, 'Roaming'), LOCALAPPDATA: path.join(home, 'Local'), NO_PROXY: '127.0.0.1,localhost',
  });
  child = spawn('codex', ['app-server', '--stdio'], { cwd: root, env, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
  await once(child, 'spawn');
  setTimeout(() => child.kill(), 45_000).unref();
  await check(child);
} finally {
  provider.close();
  if (child?.pid && child.exitCode == null && !child.signalCode) {
    child.stdin.end();
    setTimeout(() => child.kill(), 1500).unref();
    await once(child, 'exit');
  }
  await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
}
