import { BrowserWindow, ipcMain, net, protocol, screen, session } from 'electron';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { configurePdfAnnotations } from './pdfAnnotationsBridge.mjs';
import { fitWindowBounds } from './windowsWorkspaces.mjs';

const scheme = 'atz-pdf';
const viewerUrl = scheme + '://viewer/pdf-script.html';
const minimumSize = [420, 300];

if (process.platform === 'win32') {
    protocol.registerSchemesAsPrivileged([{
        scheme,
        privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
    }]);
}

export function registerPdfScriptWindow(distDirectory, mainWindow, getScriptDefaults) {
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
    let playlistSession = 0;
    let changingPlaylist = false;
    let workspaceBounds;
    let lastBounds;
    let pendingRestore = false;
    let workspaceVisibility;
    const annotations = configurePdfAnnotations(() => pdfWindow, file => {
        if (!mainWindow.isDestroyed()) mainWindow.webContents.send('pdf-script:opened', file, playlistSession);
    }, () => changingPlaylist, getScriptDefaults, () => workspaceBounds);
    let closingPdf = false;
    let allowPdfClose = false;
    let closingMain = false;
    const isPaused = () => workspaceVisibility !== 'closed'
        && (workspaceVisibility === 'minimized' || (!!pdfWindow && !pdfWindow.isDestroyed()
            && (pdfWindow.isMinimized() || !pdfWindow.isVisible())));
    const publishPaused = () => {
        if (!mainWindow.isDestroyed()) mainWindow.webContents.send('pdf-script:paused-changed', isPaused());
    };

    async function closePdf(playlistOwner) {
        const window = pdfWindow;
        if (!window || window.isDestroyed()) return true;
        if (closingPdf) return false;
        closingPdf = true;
        try {
            if (!await annotations.close(window, playlistOwner)) return false;
            if (!window.isDestroyed()) {
                const closed = new Promise(resolve => window.once('closed', resolve));
                lastBounds = window.getNormalBounds();
                allowPdfClose = true;
                window.close();
                await closed;
            }
            return true;
        } finally {
            closingPdf = false;
        }
    }

    mainWindow.on('close', event => {
        if (!pdfWindow || pdfWindow.isDestroyed()) return;
        event.preventDefault();
        if (closingMain) return;
        closingMain = true;
        void closePdf().then(closed => {
            if (closed && !mainWindow.isDestroyed()) mainWindow.close();
        }).catch(console.error).finally(() => { closingMain = false; });
    });
    const open = () => {
        if (changingPlaylist) return;
        workspaceVisibility = undefined;
        if (pdfWindow && !pdfWindow.isDestroyed()) {
            if (pdfWindow.isMinimized()) pdfWindow.restore();
            if (!pdfWindow.isVisible()) pdfWindow.show();
            pdfWindow.focus();
            publishPaused();
            return;
        }
        pdfWindow = new BrowserWindow({
            parent: mainWindow,
            modal: false,
            width: 900,
            height: 760,
            ...(workspaceBounds && fitWindowBounds(workspaceBounds, screen.getDisplayMatching(workspaceBounds).workArea, minimumSize)),
            minWidth: minimumSize[0],
            minHeight: minimumSize[1],
            title: 'Copione PDF',
            autoHideMenuBar: true,
            webPreferences: {
                session: viewerSession,
                preload: fileURLToPath(new URL('./pdfAnnotationsPreload.cjs', import.meta.url)),
                sandbox: true,
                contextIsolation: true,
                nodeIntegration: false,
                webSecurity: true,
            },
        });
        pdfWindow.removeMenu();
        annotations.attach(pdfWindow);
        allowPdfClose = false;
        pdfWindow.on('close', event => {
            if (allowPdfClose) return;
            event.preventDefault();
            void closePdf().catch(console.error);
        });
        pdfWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        pdfWindow.webContents.on('will-navigate', event => event.preventDefault());
        for (const event of ['show', 'hide', 'minimize', 'restore']) pdfWindow.on(event, publishPaused);
        pdfWindow.on('restore', () => {
            if (!pendingRestore) return;
            pendingRestore = false;
            annotations.applyBounds(pdfWindow, workspaceBounds);
        });
        pdfWindow.on('closed', () => { pdfWindow = undefined; pendingRestore = false; workspaceVisibility = undefined; publishPaused(); });
        void pdfWindow.loadURL(viewerUrl).catch(error => console.error('Apertura visualizzatore PDF:', error));
    };

    function assertMainFrame(event) {
        const frame = event.senderFrame;
        if (mainWindow.isDestroyed() || event.sender !== mainWindow.webContents || !frame || frame.parent) {
            throw Error('Apertura copione non autorizzata.');
        }
        const appFile = pathToFileURL(path.join(distDirectory, 'index.html')).href;
        if (frame.url !== appFile && frame.url !== 'http://localhost:5173/') {
            throw Error('Apertura copione non autorizzata.');
        }
    }

    ipcMain.handle('pdf-script:show', event => {
        assertMainFrame(event);
        open();
    });
    ipcMain.handle('pdf-script:new-playlist', async event => {
        assertMainFrame(event);
        if (changingPlaylist || closingMain) return null;
        changingPlaylist = true;
        try {
            if (!await closePdf(mainWindow)) return null;
            annotations.reset();
            workspaceVisibility = undefined;
            publishPaused();
            return ++playlistSession;
        } finally {
            changingPlaylist = false;
        }
    });
    ipcMain.handle('pdf-script:open-associated', (event, file, sessionId) => {
        assertMainFrame(event);
        if (sessionId !== playlistSession || changingPlaylist) return;
        if (typeof file !== 'string' || !path.isAbsolute(file) || !/\.pdf$/i.test(file)) {
            throw Error('Riferimento PDF non valido.');
        }
        if (pdfWindow && !pdfWindow.isDestroyed()) return;
        annotations.reset(file);
        if (workspaceVisibility !== 'closed' && workspaceVisibility !== 'minimized') open();
    });
    ipcMain.handle('pdf-script:paused', event => {
        assertMainFrame(event);
        return isPaused();
    });
    ipcMain.handle('pdf-script:suspend', event => {
        const window = pdfWindow;
        const frame = event.senderFrame;
        if (!window || window.isDestroyed() || event.sender !== window.webContents
            || !frame || frame.parent || frame.url !== viewerUrl) {
            throw Error('Sospensione copione non autorizzata.');
        }
        workspaceVisibility = undefined;
        window.hide();
    });
    return {
        captureBounds() {
            if (pdfWindow && !pdfWindow.isDestroyed() && !pendingRestore) return pdfWindow.getNormalBounds();
            if (workspaceBounds || lastBounds) return lastBounds ?? workspaceBounds;
            const main = mainWindow.getNormalBounds();
            return { x: Math.round(main.x + (main.width - 900) / 2), y: Math.round(main.y + (main.height - 760) / 2), width: 900, height: 760 };
        },
        captureState() {
            if (workspaceVisibility === 'closed') return 'closed';
            if (isPaused()) return 'minimized';
            return pdfWindow && !pdfWindow.isDestroyed() ? 'visible' : 'closed';
        },
        isCurrentPlaylist(sessionId) {
            return sessionId === playlistSession && !changingPlaylist;
        },
        applyWorkspace(bounds, visibility, automatic = false) {
            workspaceBounds = bounds;
            lastBounds = bounds;
            const window = pdfWindow;
            if (window && !window.isDestroyed()) {
                if (window.isMinimized()) pendingRestore = true;
                else annotations.applyBounds(window, bounds, true);
            }
            if (automatic) {
                // Register the visibility before handing the associated document to the viewer.
                workspaceVisibility = visibility === 'closed' || visibility === 'minimized' ? visibility : undefined;
                publishPaused();
                return;
            }
            if (visibility === 'visible') {
                open();
            } else if (visibility) {
                // Keep a hidden viewer alive so reopening preserves the document and its reading position.
                workspaceVisibility = visibility;
                if (window && !window.isDestroyed()) window.hide();
                publishPaused();
            }
        },
    };
}
