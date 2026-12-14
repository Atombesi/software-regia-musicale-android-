import { randomUUID } from 'node:crypto';
import { readFile, rename, unlink, writeFile } from 'node:fs/promises';

const mainWindowStates = ['normal', 'maximized', 'fullscreen'];
const pdfWindowStates = ['visible', 'minimized', 'closed'];

const percent = value => Number.isFinite(value) && value >= 0 && value <= 100;
export const validWindowBounds = value => value && [value.x, value.y, value.width, value.height].every(Number.isSafeInteger)
    && Math.abs(value.x) <= 100000 && Math.abs(value.y) <= 100000
    && value.width > 0 && value.height > 0 && value.width <= 20000 && value.height <= 20000;

export function workspaceName(value) {
    const name = typeof value === 'string' ? value.trim() : '';
    if (!name || name.length > 64 || /[\[\];#\x00-\x1f\x7f]/.test(name)) {
        throw Error('Inserisci un nome da 1 a 64 caratteri, senza parentesi quadre, punto e virgola o cancelletto.');
    }
    return name;
}

const keyOf = name => name.toLowerCase();
const field = /^([ \t]*)([^=\s]+)([ \t]*=[ \t]*)([^;#]*?)([ \t]*(?:[;#].*)?)(\r?\n)?$/;
function sections(lines) {
    const result = [];
    for (const [index, line] of lines.entries()) {
        const heading = /^\[([^\]]+)\]\s*(?:[;#].*)?$/.exec(line.trim());
        if (!heading) continue;
        if (result.length) result.at(-1).end = index;
        result.push({ heading: heading[1], index, end: lines.length });
    }
    return result;
}

const linesOf = text => text ? text.split(/(?<=\n)/) : [];
const workspaceHeading = heading => /^workspace\.(.+)$/i.exec(heading)?.[1];
const parseNumbers = text => (text ?? '').split(',').map(value => value.trim() ? Number(value) : NaN);
function boundsFrom(text) {
    const [x, y, width, height, ...rest] = parseNumbers(text);
    const bounds = { x, y, width, height };
    return !rest.length && validWindowBounds(bounds) ? bounds : undefined;
}

function readWorkspaceFields(fields) {
    const [two, left, right] = ['colonnedue', 'scalettatre', 'notetre'].map(key => parseNumbers(fields.get(key))[0]);
    const anchored = fields.get('noteancorate');
    const mainWindow = boundsFrom(fields.get('finestraprincipale'));
    const pdfWindow = boundsFrom(fields.get('finestracopione'));
    if (![two, left, right].every(percent) || !['0', '1'].includes(anchored) || !mainWindow || !pdfWindow) return;
    const mainWindowState = fields.get('statofinestraprincipale')?.toLowerCase();
    const pdfWindowState = fields.get('statofinestracopione')?.toLowerCase();
    return {
        columns: { two, three: { left, right } }, notesPinned: anchored === '1', mainWindow, pdfWindow,
        ...(mainWindowStates.includes(mainWindowState) && { mainWindowState }),
        ...(pdfWindowStates.includes(pdfWindowState) && { pdfWindowState }),
    };
}

export function parseWorkspaces(text) {
    const lines = linesOf(text);
    const workspaces = new Map();
    for (const section of sections(lines)) {
        const rawName = workspaceHeading(section.heading);
        if (!rawName) continue;
        let name;
        try { name = workspaceName(rawName); } catch { continue; }
        const fields = new Map();
        for (const line of lines.slice(section.index + 1, section.end)) {
            const match = field.exec(line);
            if (match) fields.set(keyOf(match[2]), match[4].trim());
        }
        const workspace = readWorkspaceFields(fields);
        if (workspace) workspaces.set(keyOf(name), { name, ...workspace });
        else workspaces.delete(keyOf(name));
    }
    return [...workspaces.values()];
}

export function hasWorkspaceSection(text, name) {
    return sections(linesOf(text)).some(section => keyOf(section.heading) === 'workspace.' + keyOf(name));
}

export function serializeWorkspace(text, name, workspace) {
    name = workspaceName(name);
    const { columns, notesPinned, mainWindow, pdfWindow, mainWindowState, pdfWindowState } = workspace;
    if (![columns?.two, columns?.three?.left, columns?.three?.right].every(percent)
        || typeof notesPinned !== 'boolean' || !validWindowBounds(mainWindow) || !validWindowBounds(pdfWindow)
        || (mainWindowState !== undefined && !mainWindowStates.includes(mainWindowState))
        || (pdfWindowState !== undefined && !pdfWindowStates.includes(pdfWindowState))) {
        throw Error('Dati del Workspace non validi.');
    }
    const bounds = ({ x, y, width, height }) => [x, y, width, height].join(', ');
    const values = {
        ColonneDue: columns.two, ScalettaTre: columns.three.left, NoteTre: columns.three.right,
        NoteAncorate: Number(notesPinned), FinestraPrincipale: bounds(mainWindow), FinestraCopione: bounds(pdfWindow),
        ...(mainWindowState && { StatoFinestraPrincipale: mainWindowState }),
        ...(pdfWindowState && { StatoFinestraCopione: pdfWindowState }),
    };
    const entries = new Map(Object.entries(values).map(([key, value]) => [keyOf(key), { key, value }]));
    const lines = linesOf(text);
    const newline = text.includes('\r\n') ? '\r\n' : '\n';
    const section = sections(lines).findLast(item => keyOf(item.heading) === 'workspace.' + keyOf(name));
    if (!section) {
        const separation = !text ? '' : text.endsWith('\n') ? newline : newline + newline;
        return text + separation + '[WORKSPACE.' + name + ']' + newline
            + Object.entries(values).map(([key, value]) => key + ' = ' + value + newline).join('');
    }
    const replaced = new Set();
    for (let index = section.index + 1; index < section.end; index++) {
        const match = field.exec(lines[index]);
        const key = match && keyOf(match[2]);
        if (!entries.has(key)) continue;
        lines[index] = match[1] + match[2] + match[3] + entries.get(key).value + match[5] + (match[6] ?? '');
        replaced.add(key);
    }
    const missing = [...entries].filter(([key]) => !replaced.has(key)).map(([, entry]) => entry.key + ' = ' + entry.value + newline);
    if (missing.length && !lines[section.end - 1].endsWith('\n')) lines[section.end - 1] += newline;
    lines.splice(section.end, 0, ...missing);
    return lines.join('');
}

export async function saveWorkspaceFile(file, original, updated) {
    const temporary = file + '.' + randomUUID() + '.tmp';
    try {
        await writeFile(temporary, updated, { encoding: 'utf8', flag: 'wx' });
        if (await readFile(file, 'utf8') !== original) throw Error('Attozero.ini è cambiato durante il salvataggio. Riprova.');
        await rename(temporary, file);
    } finally {
        await unlink(temporary).catch(() => {});
    }
}

export function fitWindowBounds(bounds, { x, y, width, height }, [minWidth, minHeight] = [1, 1]) {
    const fittedWidth = Math.min(Math.max(bounds.width, minWidth), width);
    const fittedHeight = Math.min(Math.max(bounds.height, minHeight), height);
    return {
        x: Math.max(x, Math.min(bounds.x, x + width - fittedWidth)),
        y: Math.max(y, Math.min(bounds.y, y + height - fittedHeight)),
        width: fittedWidth, height: fittedHeight,
    };
}
