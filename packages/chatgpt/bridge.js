import { App } from '@modelcontextprotocol/ext-apps';
import { mount } from './ui/main.js';
import { mountPicker } from './ui/picker.js';

export async function requestPicker(host, version, params) {
  if (typeof host?.requestModal !== 'function' || host.view?.mode === 'modal') return false;
  try {
    const result = await host.requestModal({
      title: '选择 Action', template: 'ui://action-hub/picker-' + version + '.html', params,
    });
    // Some hosts return nothing on success or when the user dismisses the modal.
    return result !== false && !result?.isError;
  } catch {
    return false;
  }
}

export function bridge(app) {
  async function call(op, params = {}) {
    const result = await app.callServerTool({ name: 'action_hub_ui', arguments: { op, ...params } });
    if (result.isError || !result._meta?.data) {
      throw new Error(result._meta?.error || '无法读取本地插件返回的数据，请检查宿主版本和插件权限。');
    }
    return result._meta.data;
  }
  return {
    call,
    async downloadZip(selection) {
      const saveLocally = !app.getHostCapabilities()?.downloadFile;
      const filter = Array.isArray(selection) ? { names: selection } : { name: selection };
      const result = await call('exportZip', { ...filter, saveLocally });
      if (saveLocally) return result.savedTo;
      const download = await app.downloadFile({
        contents: [{ type: 'resource', resource: {
          uri: 'file:///' + result.filename, mimeType: 'application/zip', blob: result.base64,
        } }],
      });
      if (download.isError) throw new Error('下载已取消或被宿主拒绝。');
    },
    async appendDraft(text, title, send = false) {
      // Plain ui/message defaults to immediate send. Never fall back to it.
      if (!app.getHostCapabilities()?.experimental?.['openai/message']) {
        throw new Error('当前宿主不支持插入可编辑草稿。');
      }
      // A missing title would paste the entire prompt into the composer.
      if (!title?.trim()) throw new Error('缺少 Action 名称，无法插入附件。');
      const result = await app.sendMessage({
        role: 'user', content: [{ type: 'text', text, _meta: { 'openai/title': title } }],
        _meta: { 'openai/message': { target: 'active', send: send === true } },
      });
      if (result.isError) throw new Error(send === true ? '宿主未能确认发送。' : '宿主未能插入草稿。');
    },
  };
}

export async function start(version) {
  const app = new App({ name: 'Action Hub', version }, {}, { autoResize: false });
  const theme = (context) => {
    if (context?.theme) document.documentElement.style.colorScheme = context.theme;
  };
  app.onhostcontextchanged = theme;
  await app.connect();
  theme(app.getHostContext());
  const surface = document.body.dataset.surface;
  const api = bridge(app);
  if (surface === 'picker') {
    const root = document.getElementById('app');
    const params = window.openai?.view?.params ?? {};
    const dismiss = async (message) => {
      root.replaceChildren(document.createTextNode(message || '可以关闭此窗口。'));
      try {
        if (typeof window.openai?.requestClose === 'function') await window.openai.requestClose();
        else await app.requestTeardown();
      } catch {
        // Leave the completion message visible for hosts with a manual close button.
      }
    };
    // A separate host modal has its own frame. Switch views inside that
    // frame, without asking the host to open another modal or another tab.
    const returnToPicker = () => mountPicker(root, { ...api, openManagement }, params, dismiss);
    function openManagement(initialTab) {
      root.onkeydown = null;
      return mount({ surface: 'management', ...api, version, returnToPicker,
        initialProject: typeof params.projectId === 'string' ? params.projectId : undefined, initialTab });
    }
    await returnToPicker();
    return;
  }
  await mount({ surface, version, ...api, openPicker: (params) => requestPicker(window.openai, version, params) });
}
