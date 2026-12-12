const { contextBridge, ipcRenderer, webUtils } = require('electron');
contextBridge.exposeInMainWorld('pdfAnnotations', {
    open: file => ipcRenderer.invoke('pdf-annotations:open', webUtils.getPathForFile(file)),
    suspend: () => ipcRenderer.invoke('pdf-script:suspend'),
    resume: () => ipcRenderer.invoke('pdf-annotations:resume'),
    load: (id, pages) => ipcRenderer.invoke('pdf-annotations:load', id, pages),
    commit: id => ipcRenderer.invoke('pdf-annotations:commit', id),
    discard: id => ipcRenderer.invoke('pdf-annotations:discard', id),
    save: (id, data) => ipcRenderer.invoke('pdf-annotations:save', id, data),
    restoreWindow: id => ipcRenderer.invoke('pdf-annotations:restore-window', id),
    onWindowChanged: callback => {
        const listener = () => callback();
        ipcRenderer.on('pdf-annotations:window-changed', listener);
        return () => { ipcRenderer.removeListener('pdf-annotations:window-changed', listener); };
    },
    onMinimize: callback => {
        const listener = () => callback();
        ipcRenderer.on('pdf-annotations:minimize', listener);
        return () => { ipcRenderer.removeListener('pdf-annotations:minimize', listener); };
    },
    onClose: callback => {
        const listener = (_, key) => callback(key);
        ipcRenderer.on('pdf-annotations:close', listener);
        return () => { ipcRenderer.removeListener('pdf-annotations:close', listener); };
    },
    closeResult: (key, result) => ipcRenderer.send('pdf-annotations:close-result', key, result),
});
