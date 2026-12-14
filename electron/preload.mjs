import { contextBridge, ipcRenderer } from 'electron';

console.log('--- PRELOAD SCRIPT STARTING ---');

try {
  contextBridge.exposeInMainWorld('electronAPI', {
    atzPathProbe: {
      inspectFile: (path) => ipcRenderer.invoke('atz-path:probe', 'inspectFile', path),
      canonicalDirectory: (path) => ipcRenderer.invoke('atz-path:probe', 'canonicalDirectory', path),
      checkReadability: (path) => ipcRenderer.invoke('atz-path:probe', 'checkReadability', path)
    },
    // FILESYSTEM
    saveDialog: (defaultName) => ipcRenderer.invoke('dialog:save', defaultName),
    selectFolder: () => ipcRenderer.invoke('dialog:openDirectory'),
    getPath: (name) => ipcRenderer.invoke('app:getPath', name), // NEW: Get System Path
    readFile: (path) => ipcRenderer.invoke('file:read', path),
    writeFile: (path, content) => ipcRenderer.invoke('file:write', path, content),
    writeBinary: (path, base64) => ipcRenderer.invoke('file:writeBinary', path, base64), 
    copyFile: (src, dest) => ipcRenderer.invoke('file:copy', src, dest),
    createDir: (path) => ipcRenderer.invoke('dir:create', path),
    exists: (path) => ipcRenderer.invoke('file:exists', path),
    maximize: () => ipcRenderer.invoke('window:maximize'),
    saveColumnWidths: widths => ipcRenderer.invoke('windows-columns:save', widths),
    getConfiguration: () => ipcRenderer.invoke('attozero-config:get'),
    associateWorkspace: (path, workspace) => ipcRenderer.invoke('windows-workspace:associate', path, workspace),
    applyWorkspace: (name, playlistSession) => ipcRenderer.invoke('windows-workspace:apply', name, playlistSession),
    saveWorkspace: (name, columns, notesPinned) => ipcRenderer.invoke('windows-workspace:save', name, columns, notesPinned),
    reloadConfiguration: () => ipcRenderer.invoke('attozero-config:reload'),
    openConfiguration: () => ipcRenderer.invoke('attozero-config:open'),
    showPdfScript: () => ipcRenderer.invoke('pdf-script:show'),
    newPdfPlaylist: () => ipcRenderer.invoke('pdf-script:new-playlist'),
    openAssociatedPdf: (file, sessionId) => ipcRenderer.invoke('pdf-script:open-associated', file, sessionId),
    onPdfScriptOpened: callback => {
      const listener = (_event, file, sessionId) => callback(file, sessionId);
      ipcRenderer.on('pdf-script:opened', listener);
      return () => { ipcRenderer.removeListener('pdf-script:opened', listener); };
    },
    isPdfScriptPaused: () => ipcRenderer.invoke('pdf-script:paused'),
    onPdfScriptPaused: callback => {
      const listener = (_event, paused) => callback(paused);
      ipcRenderer.on('pdf-script:paused-changed', listener);
      return () => { ipcRenderer.removeListener('pdf-script:paused-changed', listener); };
    },
    
    // SERVER (V2.0)
    server: {
        start: (pin) => ipcRenderer.invoke('server:start', pin),
        stop: () => ipcRenderer.invoke('server:stop'),
        getIP: () => ipcRenderer.invoke('server:get-ip'),
        send: (data) => ipcRenderer.invoke('server:broadcast', data),
        kick: (clientId) => ipcRenderer.invoke('server:kick', clientId),
        
        // Listeners (from Main to Renderer)
        onClientMessage: (callback) => {
            ipcRenderer.removeAllListeners('server:command');
            ipcRenderer.on('server:command', (_event, value) => callback(value));
        },
        onClientStatus: (callback) => {
            ipcRenderer.removeAllListeners('server:status');
            ipcRenderer.on('server:status', (_event, value) => callback(value));
        }
    }
  });
  console.log('--- PRELOAD SUCCESS: electronAPI exposed ---');
} catch (error) {
  console.error('--- PRELOAD ERROR ---', error);
}
