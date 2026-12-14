import path from 'node:path';
import { constants } from 'node:fs';
import { access, mkdtemp, readFile, rmdir, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { parseWorkspaces } from './windowsWorkspaces.mjs';

export const initialIni = `; Regia Musiche Attozero
; Configurazione generale

[INTERFACCIA]
MinWidthScaletta = 20
MaxWidthScaletta = 50
MinWidthSFX = 40
MinWidthNote = 15

[COPIONE]
Modalita = Dark
Luminosita = 55
VelocitaGobbo = 1.3
`;

export function configurationPath({ packaged, appPath, executable, portableDirectory }) {
    const directory = !packaged ? appPath
        : portableDirectory && path.isAbsolute(portableDirectory) ? portableDirectory : path.dirname(executable);
    return path.join(directory, 'Attozero.ini');
}

export function parseConfiguration(text) {
    const values = new Map();
    let section = '';
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.split(/[;#]/, 1)[0].trim();
        if (!line) continue;
        const header = /^\[([^\]]+)\]$/.exec(line);
        if (header) { section = header[1].trim().toLowerCase(); continue; }
        const assignment = /^([^=]+)=(.*)$/.exec(line);
        if (assignment) values.set(section + '.' + assignment[1].trim().toLowerCase(), assignment[2].trim());
    }
    function number(key, fallback, min, max) {
        const raw = values.get(key);
        if (!raw || !/^\d+(?:[.,]\d+)?$/.test(raw)) return fallback;
        const value = Number(raw.replace(',', '.'));
        return value >= min && value <= max ? value : fallback;
    }
    let columns = {
        minWidthScaletta: number('interfaccia.minwidthscaletta', 20, 1, 100),
        maxWidthScaletta: number('interfaccia.maxwidthscaletta', 50, 1, 100),
        minWidthSfx: number('interfaccia.minwidthsfx', 40, 1, 100),
        minWidthNote: number('interfaccia.minwidthnote', 15, 1, 100),
    };
    if (columns.minWidthScaletta > columns.maxWidthScaletta
        || columns.minWidthScaletta + columns.minWidthSfx + columns.minWidthNote > 100) {
        columns = { minWidthScaletta: 20, maxWidthScaletta: 50, minWidthSfx: 40, minWidthNote: 15 };
    }
    return {
        workspaces: parseWorkspaces(text),
        columns,
        script: {
            mode: values.get('copione.modalita')?.toLowerCase() === 'light' ? 'light' : 'night',
            brightness: number('copione.luminosita', 55, 30, 100),
            gobboSpeed: number('copione.velocitagobbo', 1.3, 0.1, 10),
        },
    };
}

async function ensureConfiguration(file) {
    // Check an existing file first so an ordinary startup never opens it for writing.
    try {
        await access(file, constants.F_OK);
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        await writeFile(file, initialIni, { encoding: 'utf8', flag: 'wx' }).catch(reason => {
            if (reason.code !== 'EEXIST') throw reason;
        });
    }
}

async function readConfiguration(file) {
    return parseConfiguration(await readFile(file, 'utf8'));
}

export async function loadConfiguration(file) {
    try {
        const probe = await mkdtemp(path.join(path.dirname(file), '.attozero-write-'));
        await rmdir(probe);
        await ensureConfiguration(file);
        return { values: await readConfiguration(file) };
    } catch (error) {
        return { values: parseConfiguration(initialIni), error };
    }
}

export async function reloadConfiguration(file, previous) {
    try {
        return { values: await readConfiguration(file) };
    } catch (error) {
        return { values: previous, error };
    }
}

export async function openConfiguration(file, launch = spawn) {
    await ensureConfiguration(file);
    const notepad = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'notepad.exe');
    await new Promise((resolve, reject) => {
        const child = launch(notepad, [file], { detached: true, stdio: 'ignore' });
        child.once('error', reject);
        child.once('spawn', () => { child.unref(); resolve(); });
    });
}
