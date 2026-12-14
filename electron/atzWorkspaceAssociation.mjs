import { randomUUID } from 'node:crypto';
import { readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { extname, isAbsolute } from 'node:path';

const saveFirst = 'Salva prima la scaletta nel formato ATZ JSON, poi associa il Workspace.';

export function updateAtzWorkspace(text, workspace) {
    const input = text.replace(/^\uFEFF/, '');
    if (!input.trimStart().startsWith('{')) throw Error(saveFirst);
    const document = JSON.parse(input);
    if (document.format !== 'ATZ' || document.version !== 1) throw Error(saveFirst);
    if (workspace !== undefined && (typeof workspace !== 'string' || !workspace.trim())) {
        throw Error('Nome del Workspace non valido.');
    }

    // Work on the original JSON tokens so unknown data, numeric literals and formatting survive.
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    const body = text.slice(start + 1, end);
    const parts = [];
    let depth = 0;
    let offset = 0;
    for (const token of body.matchAll(/"(?:\\.|[^"\\])*"|[{}\[\],]/gs)) {
        const value = token[0];
        if (value === ',' && depth === 0) {
            parts.push(body.slice(offset, token.index));
            offset = token.index + 1;
        }
        if (value === '{' || value === '[') depth++;
        if (value === '}' || value === ']') depth--;
    }
    parts.push(body.slice(offset));

    let found = false;
    const updated = parts.flatMap(part => {
        const header = /^\s*("(?:\\.|[^"\\])*")\s*:\s*/s.exec(part);
        if (!header || JSON.parse(header[1]) !== 'workspace') return [part];
        found = true;
        if (workspace === undefined) return [];
        const trailing = /\s*$/.exec(part)[0];
        return [header[0] + JSON.stringify(workspace) + trailing];
    });
    if (!found && workspace !== undefined) {
        const indent = /^\s*/.exec(body)[0];
        updated.unshift(indent + '"workspace": ' + JSON.stringify(workspace));
    }
    return text.slice(0, start + 1) + updated.join(',') + text.slice(end);
}

export async function writeAtzWorkspace(file, workspace) {
    if (typeof file !== 'string' || !isAbsolute(file) || extname(file).toLowerCase() !== '.atz') {
        throw Error(saveFirst);
    }
    const target = await realpath(file);
    const info = await stat(target);
    if (!info.isFile()) throw Error('La scaletta ATZ non è un file.');
    const original = await readFile(target, 'utf8');
    const updated = updateAtzWorkspace(original, workspace);
    if (updated === original) return;
    const temporary = target + '.' + randomUUID() + '.tmp';
    try {
        await writeFile(temporary, updated, { encoding: 'utf8', mode: info.mode, flag: 'wx' });
        if (await readFile(target, 'utf8') !== original) throw Error('La scaletta è cambiata durante la scrittura. Riprova.');
        await rename(temporary, target);
    } finally {
        await unlink(temporary).catch(() => {});
    }
}
