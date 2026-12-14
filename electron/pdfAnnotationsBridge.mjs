import { dialog, ipcMain, screen } from 'electron';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { digest, pdfAnnotationStore } from './pdfAnnotationStore.mjs';

const channel = suffix => 'pdf-annotations:' + suffix;
const positionValid = value => value && [value.left, value.top].every(n => Number.isFinite(n) && n >= 0);
const viewerOrigin = 'atz-pdf://viewer/pdf-script.html';

export function configurePdfAnnotations(getWindow, onManualOpen, switchingPlaylist, scriptDefaults) {
    let current;
    let candidate;
    let last;
    let nextFile;
    let closeRequest;

    function trusted(event) {
        const window = getWindow();
        const frame = event.senderFrame;
        if (!window || window.isDestroyed() || event.sender !== window.webContents
            || !frame || frame.parent || frame.url !== viewerOrigin) throw Error('Richiesta PDF non autorizzata.');
        return window;
    }

    async function openFile(file, source, window) {
        if (typeof file !== 'string' || !path.isAbsolute(file) || path.extname(file).toLowerCase() !== '.pdf') {
            throw Error('Selezionare un PDF locale.');
        }
        const bytes = await readFile(file);
        const sha256 = digest(bytes);
        if (getWindow() !== window || window.isDestroyed()) throw Error('La finestra PDF e stata chiusa.');
        candidate = { id: randomUUID(), file, sha256, source };
        const position = source === 'resume' && last?.sha256 === sha256 ? last.position : undefined;
        return { id: candidate.id, name: path.basename(file), bytes: new Uint8Array(bytes), position };
    }

    function getDocument(id) {
        if (!current || current.id !== id) throw Error('Il documento PDF non e piu aperto.');
        return current;
    }

    ipcMain.handle(channel('open'), (event, file) => {
        return openFile(file, 'manual', trusted(event));
    });
    ipcMain.handle(channel('resume'), async event => {
        const window = trusted(event);
        const initial = nextFile;
        nextFile = undefined;
        if (initial) return openFile(initial, 'playlist', window);
        if (last) return openFile(last.file, 'resume', window);
    });
    ipcMain.handle(channel('load'), async (event, id, pages) => {
        const window = trusted(event);
        const document = candidate;
        if (!document || document.id !== id) throw Error('Selezione PDF superata.');
        if (!Number.isInteger(pages) || pages < 1 || pages > 1000000) throw Error('Numero di pagine non valido.');
        document.store = pdfAnnotationStore(document.file, { sha256: document.sha256, pages }, { allowMissingDisplaySettings: !!scriptDefaults });
        const result = await document.store.load();
        if (result.status === 'recoverable') {
            const answer = await dialog.showMessageBox(window, {
                type: 'warning', message: 'Il JSON delle annotazioni non e leggibile.',
                detail: 'Esiste un backup valido per questo PDF. Vuoi recuperarlo? Il JSON verra sostituito soltanto al prossimo salvataggio.',
                buttons: ['Ignora', 'Recupera backup'], defaultId: 0, cancelId: 0,
            });
            if (answer.response !== 1) return { status: 'corrupt', defaults: scriptDefaults };
            document.store.allowRecovery();
            result.status = 'recovered';
        }
        document.bounds = result.data?.settings.window;
        return { ...result, defaults: scriptDefaults };
    });

    ipcMain.handle(channel('commit'), (event, id) => {
        trusted(event);
        if (switchingPlaylist() || closeRequest || candidate?.id !== id || !candidate.store) throw Error('Apertura PDF non piu disponibile.');
        current = candidate;
        candidate = undefined;
        last = { file: current.file, sha256: current.sha256 };
        if (current.source === 'manual') onManualOpen(current.file);
    });

    ipcMain.handle(channel('discard'), (event, id) => {
        trusted(event);
        if (candidate?.id === id) candidate = undefined;
    });

    let observedBounds;
    function rememberBounds(window) {
        observedBounds = JSON.stringify(window.getNormalBounds());
    }

    ipcMain.handle(channel('restore-window'), (event, id) => {
        const window = trusted(event);
        const bounds = getDocument(id).bounds;
        if (!bounds) return;
        const { workArea } = screen.getDisplayMatching(bounds);
        const width = Math.min(bounds.width, workArea.width);
        const height = Math.min(bounds.height, workArea.height);
        const next = {
            width, height,
            x: Math.max(workArea.x, Math.min(bounds.x, workArea.x + workArea.width - width)),
            y: Math.max(workArea.y, Math.min(bounds.y, workArea.y + workArea.height - height)),
        };
        observedBounds = JSON.stringify(next);
        window.setBounds(next);
        rememberBounds(window);
    });
    ipcMain.handle(channel('save'), async (event, id, data) => {
        const window = trusted(event);
        const document = getDocument(id);
        if (!document.store) throw Error('File delle annotazioni non inizializzato.');
        await document.store.save({ ...data, settings: { ...data.settings, window: window.getNormalBounds() } });
    });
    ipcMain.on(channel('close-result'), (event, key, result) => {
        try { trusted(event); } catch { return; }
        if (closeRequest?.key !== key) return;
        closeRequest.resolve(result);
    });

    return {
        reset(file) {
            current = undefined;
            candidate = undefined;
            last = undefined;
            nextFile = file;
        },
        attach(window) {
            current = undefined;
            candidate = undefined;
            rememberBounds(window);
            const boundsChanged = () => {
                const bounds = JSON.stringify(window.getNormalBounds());
                if (bounds === observedBounds) return;
                observedBounds = bounds;
                if (current?.store) window.webContents.send(channel('window-changed'));
            };
            const pauseGobbo = () => window.webContents.send(channel('minimize'));
            window.on('minimize', pauseGobbo);
            window.on('hide', pauseGobbo);
            window.on('move', boundsChanged);
            window.on('resize', boundsChanged);
        },
        async close(window, playlistOwner) {
            if (!current?.store) return true;
            let result;
            do {
                const key = randomUUID();
                result = await new Promise(resolve => {
                    const timer = setTimeout(() => resolve({ saved: false }), 60000);
                    closeRequest = { key, resolve: value => { clearTimeout(timer); resolve(value); } };
                    window.webContents.send(channel('close'), key);
                });
                closeRequest = undefined;
                if (!result?.saved && playlistOwner) {
                    const answer = await dialog.showMessageBox(playlistOwner, {
                        type: 'warning',
                        message: 'Impossibile completare il salvataggio del copione.',
                        detail: 'Riprova il salvataggio oppure annulla il cambio e mantieni la scaletta corrente.',
                        buttons: ['Annulla cambio', 'Riprova'], defaultId: 1, cancelId: 0,
                    });
                    if (answer.response !== 1) return false;
                }
            } while (playlistOwner && !result?.saved);
            if (!result?.saved) {
                const answer = await dialog.showMessageBox(window, {
                    type: 'warning', message: 'Modifiche alle annotazioni non salvate.',
                    detail: 'Resta nel visualizzatore per riprovare oppure chiudi e scarta le modifiche.',
                    buttons: ['Resta', 'Scarta e chiudi'], defaultId: 0, cancelId: 0,
                });
                if (answer.response !== 1) return false;
            }
            last = { file: current.file, sha256: current.sha256, position: positionValid(result?.position) ? result.position : undefined };
            return true;
        },
    };
}
