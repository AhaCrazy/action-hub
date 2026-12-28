import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

// One short-lived metadata reader per MCP server. Never start or resume a
// thread here: that would also start the thread's own MCP servers.
function connect(codexHome, onClose) {
  const child = spawn('codex', ['app-server', '--stdio', '--disable', 'plugins', '-c', 'mcp_servers={}'], {
    cwd: codexHome,
    env: { ...process.env, CODEX_HOME: codexHome },
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const pending = new Map();
  let sequence = 0;
  let idle;
  let closed = false;

  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(idle);
    onClose();
    for (const { reject, timer } of pending.values()) {
      clearTimeout(timer);
      reject(new Error('无法读取 Codex 项目'));
    }
    pending.clear();
    child.stdin.end();
    if (child.pid && child.exitCode === null) {
      setTimeout(() => child.kill(), 1000).unref();
    }
  }

  child.on('error', close);
  child.on('exit', close);
  child.stdin.on('error', close);
  const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
  createInterface({ input: child.stdout }).on('error', close).on('line', (line) => {
    let reply;
    try { reply = JSON.parse(line); } catch { return; }
    if (reply?.method) {
      if (reply.id != null) send({ id: reply.id, error: { code: -32601, message: 'Unsupported' } });
      return;
    }
    const call = pending.get(reply?.id);
    if (!call) return;
    pending.delete(reply.id);
    clearTimeout(call.timer);
    if (reply.error) call.reject(new Error(reply.error.message));
    else call.resolve(reply.result);
    if (pending.size === 0) idle = setTimeout(close, 30_000).unref();
  });

  function request(method, params) {
    return new Promise((resolve, reject) => {
      if (closed) return reject(new Error('Codex 已退出'));
      clearTimeout(idle);
      const id = ++sequence;
      pending.set(id, { resolve, reject, timer: setTimeout(close, 5000) });
      send({ id, method, params });
    });
  }
  const ready = request('initialize', {
    clientInfo: { name: 'action-hub', version: '1' },
    capabilities: { experimentalApi: true },
  }).then(() => send({ method: 'initialized', params: {} }), (error) => {
    close();
    throw error;
  });
  return {
    async request(method, params) {
      await ready;
      return request(method, params);
    },
    close,
  };
}

export function createAppServer(codexHome) {
  let connection;
  return {
    request(method, params) {
      connection ??= connect(codexHome, () => { connection = undefined; });
      return connection.request(method, params);
    },
    close() { connection?.close(); },
  };
}
