import { BrowserWindow, Menu, MenuItem, net, protocol, session } from 'electron';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const scheme = 'atz-pdf';
const viewerUrl = scheme + '://viewer/pdf-script.html';

if (process.platform === 'win32') {
    protocol.registerSchemesAsPrivileged([{
        scheme,
        privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
    }]);
}

export function addPdfScriptMenu(distDirectory, mainWindow) {
    if (process.platform !== 'win32' || !existsSync(path.join(distDirectory, 'pdf-script.html'))) return;

    const viewerSession = session.fromPartition('atz-pdf-viewer');
    viewerSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    viewerSession.protocol.handle(scheme, async request => {
        const url = new URL(request.url);
        if (request.method !== 'GET' || url.hostname !== 'viewer') return new Response(null, { status: 404 });

        let pathname;
        try {
            pathname = decodeURIComponent(url.pathname);
        } catch {
            return new Response(null, { status: 404 });
        }
        // Only packaged viewer resources are served by this origin. PDFs are selected with a file input.
        if (pathname !== '/pdf-script.html'
            && !/^\/(?:assets|pdf-assets)\/(?:[a-z0-9_-]+\/)*[a-z0-9_-][a-z0-9_.-]*$/i.test(pathname)) {
            return new Response(null, { status: 404 });
        }
        const file = path.join(distDirectory, pathname);
        try {
            return await net.fetch(pathToFileURL(file).href);
        } catch {
            return new Response(null, { status: 404 });
        }
    });

    let pdfWindow;
    mainWindow.once('closed', () => pdfWindow?.close());
    const open = () => {
        if (pdfWindow && !pdfWindow.isDestroyed()) {
            if (pdfWindow.isMinimized()) pdfWindow.restore();
            pdfWindow.focus();
            return;
        }
        pdfWindow = new BrowserWindow({
            width: 900,
            height: 760,
            minWidth: 420,
            minHeight: 300,
            title: 'Copione PDF (sperimentale)',
            autoHideMenuBar: true,
            webPreferences: {
                session: viewerSession,
                sandbox: true,
                contextIsolation: true,
                nodeIntegration: false,
                webSecurity: true,
            },
        });
        pdfWindow.removeMenu();
        pdfWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        pdfWindow.webContents.on('will-navigate', event => event.preventDefault());
        pdfWindow.on('closed', () => { pdfWindow = undefined; });
        void pdfWindow.loadURL(viewerUrl).catch(error => console.error('Apertura visualizzatore PDF:', error));
    };

    const menu = Menu.getApplicationMenu() ?? new Menu();
    menu.append(new MenuItem({
        label: 'Sperimentale',
        submenu: [{ label: 'Copione PDF…', accelerator: 'Ctrl+Alt+P', click: open }],
    }));
    Menu.setApplicationMenu(menu);
}
