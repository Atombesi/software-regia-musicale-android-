import { app, BrowserWindow, ipcMain, dialog, screen } from 'electron';
import path from 'path';
import fs from 'fs/promises';
import { createReadStream, existsSync } from 'fs';
import { constants } from 'fs'; 
import { fileURLToPath, pathToFileURL } from 'url';
import { dispatchWindowsAtzProbe } from './atzPathProbe.mjs';
import { configurationPath, loadConfiguration, openConfiguration, reloadConfiguration } from './attozeroConfig.mjs';
import { readColumnWidths, saveColumnWidths } from './windowsColumnPreferences.mjs';
import { fitWindowBounds, hasWorkspaceSection, parseWorkspaces, saveWorkspaceFile, serializeWorkspace, workspaceName } from './windowsWorkspaces.mjs';
import { writeAtzWorkspace } from './atzWorkspaceAssociation.mjs';
import { registerPdfScriptWindow } from './pdfScriptWindow.mjs';
import { WebSocketServer } from 'ws';
import http from 'http';
import os from 'os';
import { createHash, randomUUID } from 'crypto';
import { canReadPadScript, canReadPlaylistMedia, canSendRemoteCommand } from './remotePadPermissions.mjs';

// Ricostruzione di __dirname in ESM
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const windowsDistDirectory = path.join(__dirname, '../dist-windows');
const windowsIndex = path.join(windowsDistDirectory, 'index.html');

let mainWindow;

// --- SERVER VARIABLES ---
let wss = null;       // WebSocket Server instance
let httpServer = null; // HTTP Server for files
let connectedClients = new Map(); // CHANGED: Set -> Map<WebSocket, ClientInfo>
const WS_PORT = 8080;
const HTTP_PORT = 8081;

// --- SECURITY VARIABLES ---
let serverPin = "";
let remoteMediaPaths = new Set();
let remoteScript;
let remotePlaylist;
const remoteStreams = new Set();
const annotationSuffix = '.annotazioni.json';
const normalizedIp = address => address?.replace('::ffff:', '');

function sendPadScript(ws) {
    const mode = connectedClients.get(ws)?.permissionMode;
    if (ws.readyState === 1 && ws.padScriptSupport) {
        ws.send(JSON.stringify({
            type: 'SYNC_PAD_SCRIPT',
            script: canReadPadScript(mode) && remoteScript ? { id: remoteScript.id, name: remoteScript.name } : null,
        }));
    }
}

function closeRevokedStreams() {
    for (const stream of remoteStreams) {
        if (!stream.allowed()) stream.close();
    }
}

async function serveRemoteFile(req, res, url) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'OPTIONS') {
        res.writeHead(204, { 'Access-Control-Allow-Headers': 'Authorization', 'Access-Control-Allow-Methods': 'GET, OPTIONS' }).end();
        return;
    }
    const token = req.headers.authorization;
    const ip = normalizedIp(req.socket.remoteAddress);
    const client = () => {
        const peers = [...connectedClients].filter(([ws, info]) => ws.readyState === 1 && info.ip === ip);
        if (token) return peers.find(([ws, info]) => info.permissionConfirmed && token === 'Bearer ' + ws.downloadToken)?.[1];
        const [legacy] = peers;
        return url.pathname === '/stream' && peers.length === 1 && legacy[1].permissionConfirmed
            && !legacy[0].authenticatedDownloads && canReadPlaylistMedia(legacy[1].permissionMode) ? legacy[1] : undefined;
    };
    const scriptRequest = url.pathname === '/pad-resource';
    const fileKind = url.searchParams.get('file');
    const script = remoteScript;
    const filePath = scriptRequest
        ? (script && (fileKind === 'pdf' || fileKind === 'annotations') && url.searchParams.get('id') === script.id
            ? script.file + (fileKind === 'annotations' ? annotationSuffix : '') : undefined)
        : url.searchParams.get('path');
    const permitted = () => {
        const mode = client()?.permissionMode;
        return scriptRequest ? canReadPadScript(mode) : canReadPlaylistMedia(mode);
    };
    const stillOffered = () => scriptRequest ? script === remoteScript : remoteMediaPaths.has(filePath);
    if (req.method !== 'GET' || !permitted()) { res.writeHead(403).end(); return; }
    if (!filePath || !stillOffered()) {
        res.writeHead(404).end();
        return;
    }
    try {
        const canonical = await fs.realpath(filePath);
        const info = await fs.stat(canonical);
        if (!info.isFile() || (!scriptRequest && /\.(pdf|json)$/i.test(canonical))
                || (scriptRequest && fileKind === 'annotations' && !(await fs.lstat(filePath)).isFile())) {
            res.writeHead(404).end();
            return;
        }
        if (!permitted() || !stillOffered()) {
            res.writeHead(403).end();
            return;
        }
        const stream = createReadStream(canonical);
        const transfer = { allowed: () => permitted() && stillOffered(), close: () => res.destroy() };
        remoteStreams.add(transfer);
        res.once('close', () => {
            remoteStreams.delete(transfer);
            stream.destroy();
        });
        stream.once('error', () => {
            if (res.headersSent) res.destroy();
            else res.writeHead(404).end();
        });
        stream.once('open', () => {
            if (res.destroyed || !permitted() || !stillOffered()) {
                stream.destroy();
                if (!res.destroyed) res.writeHead(403).end();
                return;
            }
            res.writeHead(200, {
                'Content-Type': scriptRequest ? (fileKind === 'pdf' ? 'application/pdf' : 'application/json') : 'audio/mpeg',
                'Content-Length': info.size,
            });
            stream.pipe(res);
        });
    } catch (error) {
        res.writeHead(error.code === 'ENOENT' ? 404 : 403).end();
    }
} // Stores the current session PIN

// --- UTILS ---
function getLocalIPs() {
    const ips = [];
    const interfaces = os.networkInterfaces();
    for (const name of Object.keys(interfaces)) {
        for (const iface of interfaces[name]) {
            // Salta indirizzi interni e non IPv4
            if (iface.family === 'IPv4' && !iface.internal) {
                ips.push({ name: name, address: iface.address });
            }
        }
    }
    return ips.length > 0 ? ips : [{ name: 'Loopback', address: '127.0.0.1' }];
}

function broadcastClientList() {
    if (mainWindow && !mainWindow.isDestroyed()) {
        // Convert Map values to Array
        const clients = Array.from(connectedClients.values());
        mainWindow.webContents.send('server:status', clients);
    }
}

function startServer(pin = "") {
    if (wss) return { ips: getLocalIPs(), port: WS_PORT };

    serverPin = pin; // Set the PIN for this session
    console.log('Starting remote server');

    try {
        // 1. WebSocket Server (Comandi)
        wss = new WebSocketServer({ port: WS_PORT });
        
        wss.on('connection', (ws, req) => {
            console.log('Client attempting connection...');
            
            // Assign a unique ID to this socket connection
            ws.clientId = randomUUID();
            ws.clientIp = normalizedIp(req.socket.remoteAddress) || 'Unknown';
            ws.isAuth = false;

            ws.on('message', (message) => {
                try {
                    const parsed = JSON.parse(message);
                    
                    // --- HANDSHAKE LOGIC ---
                    if (parsed.type === 'HANDSHAKE') {
                        if (ws.isAuth) return;
                        const clientPin = parsed.pin || "";
                        if (!serverPin || serverPin === clientPin) {
                            // AUTH SUCCESS
                            ws.isAuth = true;
                            ws.padScriptSupport = parsed.padScript === true;
                            ws.authenticatedDownloads = parsed.authenticatedDownloads === true;
                            ws.downloadToken = randomUUID();
                            ws.deviceName = parsed.device || "Unknown Client";
                            
                            // DEFAULT STATE: LOCKED (Solo Chat) = TRUE
                            const initialLockState = true; 
                            
                            // Store client info
                            connectedClients.set(ws, {
                                id: ws.clientId,
                                name: ws.deviceName,
                                ip: ws.clientIp,
                                locked: initialLockState, permissionMode: 'chat', permissionConfirmed: false, padScriptSupport: ws.padScriptSupport
                            });

                            console.log(`Client Authenticated: ${ws.deviceName} (${ws.clientId})`);
                            
                            // Send OK with assigned ID AND Initial Permission State
                            ws.send(JSON.stringify({ 
                                type: 'HANDSHAKE_OK', 
                                clientId: ws.clientId,
                                locked: initialLockState, permissionConfirmed: false, downloadToken: ws.downloadToken
                            }));
                            
                            // Notify Frontend of new list
                            broadcastClientList();

                        } else {
                            // AUTH FAIL
                            console.log('Client PIN Fail');
                            ws.send(JSON.stringify({ type: 'HANDSHAKE_FAIL' }));
                            ws.close(); 
                        }
                        return;
                    }

                    // --- NORMAL COMMANDS (Only if Auth) ---
                    const info = connectedClients.get(ws);
                    if (ws.isAuth && info?.permissionConfirmed && canSendRemoteCommand(info.permissionMode, parsed.type)) {
                        // Forward to React
                        if (mainWindow && !mainWindow.isDestroyed()) {
                            // Inject sender info if missing (for Chat)
                            if (parsed.type && parsed.type.startsWith('CHAT_')) {
                                parsed.senderName = ws.deviceName;
                            }
                            mainWindow.webContents.send('server:command', parsed);
                        }
                    }
                } catch (e) {
                    console.error('WS Parse Error', e);
                }
            });

            ws.on('close', () => {
                if (ws.isAuth) {
                    console.log(`Client disconnected: ${ws.deviceName}`);
                    connectedClients.delete(ws);
                    closeRevokedStreams();
                    broadcastClientList();
                }
            });
        });

        // 2. HTTP Server (Streaming Audio per Slave)
        httpServer = http.createServer((req, res) => {
            // URL atteso: /stream?path=C%3A%5CUsers%5C...
            let url;
            try {
                url = new URL(req.url, 'http://localhost');
            } catch {
                res.writeHead(400).end();
                return;
            }
            
            if (url.pathname === '/stream' || url.pathname === '/pad-resource') {
                void serveRemoteFile(req, res, url);
                return;
            }
            res.writeHead(200).end('Regia Musiche Server Active');
        });

        httpServer.listen(HTTP_PORT);

        // console.log(`Server started on ${getLocalIPs()[0].address}:${WS_PORT}`);
        return { ips: getLocalIPs(), port: WS_PORT };

    } catch (e) {
        console.error("Server Start Error", e);
        return null;
    }
}

function stopServer() {
    if (wss) {
        for (const ws of wss.clients) ws.terminate();
        wss.close();
        wss = null;
    }
    if (httpServer) {
        httpServer.close();
        httpServer = null;
    }
    connectedClients.clear();
    closeRevokedStreams();
    remoteMediaPaths.clear();
    remoteScript = undefined;
    remotePlaylist = undefined;
    serverPin = "";
    
    // Notify empty list
    broadcastClientList();
    return true;
}

function kickClient(clientId) {
    if (!wss) return false;
    let found = false;
    for (const ws of wss.clients) {
        if (ws.clientId === clientId) {
            ws.close();
            connectedClients.delete(ws);
            closeRevokedStreams();
            found = true;
            console.log(`Kicked client: ${clientId}`);
            break;
        }
    }
    if (found) broadcastClientList();
    return found;
}


function createWindow() {
  const preloadPath = path.join(__dirname, 'preload.mjs');
  
  console.log('--- ELECTRON STARTUP ---');
  console.log('Preload Path:', preloadPath);

  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false, 
      webSecurity: false 
    },
    icon: path.join(__dirname, '../icon.png'),
    autoHideMenuBar: true,
  });

  if (app.isPackaged) {
    mainWindow.loadFile(windowsIndex);
  } else {
    mainWindow.loadURL('http://localhost:5173').catch(() => {
        console.log('Localhost not found, loading file...');
        mainWindow.loadFile(windowsIndex);
    });
  }
}

function assertMainApp(event) {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents
        || !event.senderFrame || event.senderFrame !== mainWindow.webContents.mainFrame) {
      throw new Error('Untrusted ATZ probe sender');
    }
    const senderUrl = new URL(event.senderFrame.url);
    const packagedApp = pathToFileURL(windowsIndex).href;
    senderUrl.hash = '';
    if (senderUrl.href !== packagedApp && (app.isPackaged || senderUrl.href !== 'http://localhost:5173/')) {
      throw new Error('Untrusted ATZ probe origin');
    }
}

app.whenReady().then(async () => {
  const isWindows = process.platform === 'win32';
  const file = configurationPath({ packaged: app.isPackaged, appPath: app.getAppPath(),
    executable: process.execPath, portableDirectory: process.env.PORTABLE_EXECUTABLE_DIR });
  const configuration = isWindows ? await loadConfiguration(file) : undefined;
  let activeConfiguration = configuration?.values;
  let pdfWorkspace;
  if (configuration) {
    const columnPreferences = path.join(app.getPath('userData'), 'windows-column-widths.json');
    ipcMain.handle('attozero-config:get', event => {
      assertMainApp(event);
      return { ...activeConfiguration, workspaces: activeConfiguration.workspaces.map(({ name }) => name), columnWidths: readColumnWidths(columnPreferences) };
    });
    ipcMain.handle('attozero-config:reload', async event => {
      assertMainApp(event);
      const result = await reloadConfiguration(file, activeConfiguration);
      if (result.error) {
        return { error: 'Impossibile rileggere Attozero.ini. Configurazione precedente mantenuta (' + (result.error.code || result.error.message) + ').' };
      }
      activeConfiguration = result.values;
      return { columns: activeConfiguration.columns, workspaces: activeConfiguration.workspaces.map(({ name }) => name) };
    });
    ipcMain.handle('windows-workspace:associate', async (event, filePath, workspace) => {
      assertMainApp(event);
      await writeAtzWorkspace(filePath, workspace);
    });
    ipcMain.handle('windows-workspace:apply', (event, name, playlistSession) => {
      assertMainApp(event);
      const workspace = activeConfiguration.workspaces.find(item => item.name === name);
      const automatic = playlistSession !== undefined;
      if (automatic && (!workspace || !pdfWorkspace?.isCurrentPlaylist(playlistSession))) return null;
      if (!workspace) throw Error('Workspace non disponibile.');
      const bounds = fitWindowBounds(workspace.mainWindow, screen.getDisplayMatching(workspace.mainWindow).workArea, mainWindow.getMinimumSize());
      if (mainWindow.isFullScreen()) mainWindow.setFullScreen(false);
      if (mainWindow.isMaximized()) mainWindow.unmaximize();
      mainWindow.setBounds(bounds);
      if (workspace.mainWindowState === 'maximized') mainWindow.maximize();
      if (workspace.mainWindowState === 'fullscreen') mainWindow.setFullScreen(true);
      pdfWorkspace?.applyWorkspace(workspace.pdfWindow, workspace.pdfWindowState, automatic);
      return { columns: workspace.columns, notesPinned: workspace.notesPinned, limits: activeConfiguration.columns };
    });
    let savingWorkspace = false;
    ipcMain.handle('windows-workspace:save', async (event, requestedName, columns, notesPinned) => {
      assertMainApp(event);
      if (savingWorkspace) return { canceled: true };
      savingWorkspace = true;
      try {
        const name = workspaceName(requestedName);
        const original = await fs.readFile(file, 'utf8');
        if (hasWorkspaceSection(original, name)) {
          const answer = await dialog.showMessageBox(mainWindow, {
            type: 'question', message: 'Sovrascrivere il Workspace ?' + name + '??',
            buttons: ['Annulla', 'Sovrascrivi'], defaultId: 0, cancelId: 0,
          });
          if (answer.response !== 1) return { canceled: true };
        }
        const updated = serializeWorkspace(original, name, {
          columns, notesPinned, mainWindow: mainWindow.getNormalBounds(), pdfWindow: pdfWorkspace?.captureBounds(),
          mainWindowState: mainWindow.isFullScreen() ? 'fullscreen' : mainWindow.isMaximized() ? 'maximized' : 'normal',
          pdfWindowState: pdfWorkspace?.captureState(),
        });
        await saveWorkspaceFile(file, original, updated);
        const workspaces = parseWorkspaces(updated);
        activeConfiguration = { ...activeConfiguration, workspaces };
        return { workspaces: workspaces.map(item => item.name) };
      } catch (error) {
        return { error: error.message };
      } finally {
        savingWorkspace = false;
      }
    });
    ipcMain.handle('windows-columns:save', (event, widths) => {
      assertMainApp(event);
      saveColumnWidths(columnPreferences, widths);
    });
    ipcMain.handle('attozero-config:open', async event => {
      assertMainApp(event);
      try {
        await openConfiguration(file);
      } catch (error) {
        await dialog.showMessageBox(mainWindow, {
          type: 'error', message: 'Impossibile aprire Attozero.ini nel Blocco note.',
          detail: file + '\n' + error.message,
        });
      }
    });
  }

  ipcMain.handle('atz-path:probe', (event, operation, physicalPath) => {
    assertMainApp(event);
    return dispatchWindowsAtzProbe(operation, physicalPath);
  });

  // 1. Dialog Salvataggio
  ipcMain.handle('dialog:save', async (event, defaultName) => {
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: 'Salva Playlist',
      defaultPath: defaultName && path.isAbsolute(defaultName)
        ? defaultName
        : path.join(app.getPath('downloads'), defaultName || 'playlist.ATZ'),
      filters: [
        { name: 'Scalette ATZ', extensions: ['ATZ'] }
      ]
    });
    return canceled ? null : filePath;
  });

  // 1b. Dialog Selezione Cartella (NEW)
  ipcMain.handle('dialog:openDirectory', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      title: 'Seleziona Cartella di Esportazione',
      properties: ['openDirectory', 'createDirectory']
    });
    return canceled ? null : filePaths[0];
  });

  // 1c. Get Path (NEW - For default download location)
  ipcMain.handle('app:getPath', async (event, name) => {
      return app.getPath(name);
  });

  // 2. Lettura File (Node FS reale)
  ipcMain.handle('file:read', async (event, filePath) => {
    // console.log('Reading file:', filePath);
    try {
        const content = await fs.readFile(filePath, 'utf-8');
        return content;
    } catch (e) {
        // console.error('Read Error:', e);
        throw new Error(`Failed to read file: ${filePath} - ${e.message}`);
    }
  });

  // 3. Scrittura File (Node FS reale)
  ipcMain.handle('file:write', async (event, filePath, content) => {
    // console.log('Writing file:', filePath);
    try {
        await fs.writeFile(filePath, content, 'utf-8');
        return true;
    } catch (e) {
        console.error('Write Error:', e);
        throw new Error(`Failed to write file: ${filePath} - ${e.message}`);
    }
  });

  // 3b. Scrittura Binaria (NEW - PER ASSET DOWNLOAD)
  // Riceve base64 e scrive binario.
  ipcMain.handle('file:writeBinary', async (event, filePath, base64Data) => {
      try {
          await fs.writeFile(filePath, base64Data, 'base64');
          return true;
      } catch (e) {
          console.error('Write Binary Error:', e);
          throw new Error(`Failed to write binary file: ${filePath} - ${e.message}`);
      }
  });

  // 3c. Copia File (NEW)
  ipcMain.handle('file:copy', async (event, src, dest) => {
      try {
          await fs.copyFile(src, dest);
          return true;
      } catch (e) {
          console.error('Copy Error:', e);
          throw new Error(`Failed to copy file: ${src} -> ${dest} - ${e.message}`);
      }
  });

  // 3d. Crea Directory (NEW)
  ipcMain.handle('dir:create', async (event, dirPath) => {
      try {
          await fs.mkdir(dirPath, { recursive: true });
          return true;
      } catch (e) {
          console.error('Mkdir Error:', e);
          throw new Error(`Failed to create dir: ${dirPath} - ${e.message}`);
      }
  });

  // 4. Verifica Esistenza File
  ipcMain.handle('file:exists', async (event, filePath) => {
    try {
      await fs.access(filePath, constants.F_OK);
      return true;
    } catch {
      return false;
    }
  });

  // --- V2.0 SERVER HANDLERS ---
  
  // Start Server
  ipcMain.handle('server:start', async (event, pin) => {
      return startServer(pin);
  });

  // Stop Server
  ipcMain.handle('server:stop', async () => {
      return stopServer();
  });

  // Kick Client
  ipcMain.handle('server:kick', async (event, clientId) => {
      return kickClient(clientId);
  });

  // Get IP
  ipcMain.handle('server:get-ip', async () => {
      return getLocalIPs();
  });

  // Broadcast to Clients (from React -> WS Clients)
  ipcMain.handle('server:broadcast', (event, data) => {
      if (event.sender !== mainWindow?.webContents || !wss) return;
      if (data.type === 'SET_PERMISSION') {
          const mode = data.permissionMode;
          if (!['full', 'chat', 'pad', 'pad-script', 'pad-both'].includes(mode)) return;
          for (const [ws, info] of connectedClients) {
              if (info.id !== data.targetId || ws.readyState !== 1 || (canReadPadScript(mode) && !ws.padScriptSupport)) continue;
              connectedClients.set(ws, { ...info, locked: mode !== 'full', permissionMode: mode, permissionConfirmed: true });
              closeRevokedStreams();
              ws.send(JSON.stringify({ type: 'SET_PERMISSION', targetId: info.id, locked: mode !== 'full', permissionMode: mode, permissionConfirmed: true }));
              sendPadScript(ws);
              if (remotePlaylist && (mode === 'pad-script') !== (info.permissionMode === 'pad-script')) {
                  ws.send(JSON.stringify(mode === 'pad-script' ? { type: 'SYNC_PLAYLIST', songs: [], sfx: [] } : remotePlaylist));
              }
              break;
          }
          broadcastClientList();
          return;
      }

      if (data.type === 'SYNC_PLAYLIST') {
          const { scriptPath, ...playlist } = data;
          remotePlaylist = playlist;
          remoteMediaPaths = new Set([playlist.masterPath, ...playlist.songs.map(item => item?.path),
              ...playlist.sfx.map(item => item?.path)].filter(file => typeof file === 'string' && path.isAbsolute(file)));
          const previousId = remoteScript?.id;
          const offeredScript = typeof scriptPath === 'string' && path.isAbsolute(scriptPath) && /\.pdf$/i.test(scriptPath)
              ? { file: scriptPath, name: path.basename(scriptPath),
                  id: createHash('sha256').update(JSON.stringify([playlist.masterPath ?? null, scriptPath])).digest('hex') }
              : undefined;
          if (offeredScript?.id !== previousId) remoteScript = offeredScript;
          closeRevokedStreams();
          for (const [ws, info] of connectedClients) {
              if (ws.readyState !== 1) continue;
              const message = info.permissionMode === 'pad-script'
                  ? { type: 'SYNC_PLAYLIST', songs: [], sfx: [] } : playlist;
              ws.send(JSON.stringify(message));
              if (remoteScript?.id !== previousId) sendPadScript(ws);
          }
          return;
      }

      const msg = JSON.stringify(data);
      for (const [ws] of connectedClients) {
          if (ws.readyState === 1) ws.send(msg);
      }
  });

  ipcMain.handle('window:maximize', () => {
      if (mainWindow && !mainWindow.isMaximized()) {
          mainWindow.maximize();
      }
  });

  createWindow();
  pdfWorkspace = registerPdfScriptWindow(windowsDistDirectory, mainWindow, () => activeConfiguration?.script);
  if (configuration?.error) {
    void dialog.showMessageBox(mainWindow, {
      type: 'warning', message: 'Configurazione Attozero.ini non disponibile. Verranno usati i valori predefiniti.',
      detail: file + '\n' + configuration.error.message,
    });
  }

  app.on('activate', function () {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', function () {
    stopServer(); 
    if (process.platform !== 'darwin') app.quit();
});
