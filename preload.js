// 渲染进程与主进程之间的安全桥
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('mdr', {
  // 文件
  openFileDialog: () => ipcRenderer.invoke('dialog:open-file'),
  readFile: (p) => ipcRenderer.invoke('file:read', p),
  saveFileDialog: (defaultPath) => ipcRenderer.invoke('dialog:save-file', defaultPath),
  saveFile: (p, content, force) => ipcRenderer.invoke('file:save', p, content, !!force),
  syncBaseline: (p) => ipcRenderer.invoke('file:sync-baseline', p),
  pathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },

  // 状态
  setActive: (name, dirty) => ipcRenderer.send('state:set-active', { name, dirty }),
  setPrefs: (prefs) => ipcRenderer.send('state:set-prefs', prefs),
  getRecents: () => ipcRenderer.invoke('recents:get'),
  getSession: () => ipcRenderer.invoke('session:get'),
  setSession: (s) => ipcRenderer.send('session:set', s),
  releaseWatch: (p) => ipcRenderer.send('watch:release', p),
  askCloseTab: (name) => ipcRenderer.invoke('ask:close-tab', name),
  writeClipboard: (text) => ipcRenderer.invoke('clipboard:write', text),
  openExternal: (url) => ipcRenderer.invoke('shell:open-external', url),

  // 主进程推来的事件
  onFileLoaded: (cb) => ipcRenderer.on('file-loaded', (_e, r) => cb(r)),
  onMenuAction: (cb) => ipcRenderer.on('menu:action', (_e, action) => cb(action)),
  onExternalChanged: (cb) => ipcRenderer.on('file:external-changed', (_e, d) => cb(d)),
});
