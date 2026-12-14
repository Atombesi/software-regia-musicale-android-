import type { Song, SfxItem } from '../types';

export const ATZ_SLOT_COUNT = 9;
export const ATZ_PATH_KIND = Symbol('atzPathKind');
export type AtzPathKind = 'absolute' | 'android-storage-relative' | 'atz-relative' | 'legacy';
export interface AtzFile {
    kind: AtzPathKind;
    path: string;
}
export interface AtzScript {
    file: AtzFile;
    window?: { x: number; y: number; width: number; height: number };
}
export interface ParsedAtz {
    songs: Song[];
    sfx: SfxItem[];
    script: AtzScript | null;
    workspace?: string;
    sourceFormat?: 'csv';
}

export function assertSupportedAtzPaths({ songs, sfx, script }: ParsedAtz): void {
    const usesAtzRelative = (item: Song | SfxItem) => item?.[ATZ_PATH_KIND] === 'atz-relative';
    if (songs.some(usesAtzRelative) || sfx.some(usesAtzRelative) || script?.file.kind === 'atz-relative') {
        throw new Error('ATZ: i percorsi relativi alla cartella della scaletta non sono ancora supportati.');
    }
}

export const isPlaylistFileName = (name: string) => /\.(atz|txt)$/i.test(name);
export const atzSaveName = (name: string) => {
    const trimmed = name.trim();
    const baseName = trimmed.replace(/(?:\.(?:atz|txt|csv|json))+$/i, '');
    const suffix = trimmed.slice(baseName.length);
    return baseName && /^\.atz$/i.test(suffix) ? trimmed : (baseName.trim() || 'playlist') + '.ATZ';
};
export const atzSavePath = (path: string) => {
    const start = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1;
    return path.slice(0, start) + atzSaveName(path.slice(start));
};

// Keep the exact name of a file already opened as ATZ, including case on Android.
export const atzCurrentSavePath = (path: string) => /\.atz$/i.test(path) ? path : atzSavePath(path);

interface AtzAudio {
    file: AtzFile;
    markInSeconds: number;
    markOutSeconds: number;
    gain: number;
    fadeOut: { enabled: boolean; durationSeconds: number };
}
type AtzTrack = { type: 'separator'; title: string } |
    (AtzAudio & { type: 'audio'; title: string; note: string; artist?: string });
type AtzSfx = AtzAudio & { label: string; color?: string };
interface AtzDocument {
    format: 'ATZ';
    version: 1;
    tracks: AtzTrack[];
    sfx: (AtzSfx | null)[];
    script: AtzScript | null;
    workspace?: string;
}

export function fileReference(path: string, android: boolean): AtzFile {
    const absolute = /^(?:[a-z][a-z\d+.-]*:|[/\\])/i.test(path);
    return { kind: absolute ? 'absolute' : android ? 'android-storage-relative' : 'legacy', path };
}

function mediaFields(item: Song | SfxItem, android: boolean): AtzAudio {
    const path = item.path || item.originalFileName || item.url;
    return {
        file: item[ATZ_PATH_KIND] ? { kind: item[ATZ_PATH_KIND], path } : fileReference(path, android),
        markInSeconds: item.trimStart ?? 0,
        markOutSeconds: item.trimEnd ?? 0,
        gain: item.customGain ?? 1,
        fadeOut: { enabled: item.hasFadeOut ?? false, durationSeconds: item.fadeOutDuration ?? 5 }
    };
}

export function serializeAtz(songs: Song[], sfx: SfxItem[], script: AtzScript | null, android: boolean, workspace?: string): string {
    const document: AtzDocument = {
        format: 'ATZ',
        version: 1,
        workspace,
        tracks: songs.map(song => song.type === 'separator'
            ? { type: 'separator', title: song.title }
            : { type: 'audio', title: song.title, ...mediaFields(song, android), note: song.note ?? '', artist: song.artist }),
        sfx: Array.from({ length: ATZ_SLOT_COUNT }, (_, index) => {
            const item = sfx[index];
            return item ? { label: item.label, ...mediaFields(item, android), color: item.color } : null;
        }),
        script: script && {
            file: { kind: script.file.kind, path: script.file.path },
            window: script.window && {
                x: script.window.x, y: script.window.y, width: script.window.width, height: script.window.height
            }
        }
    };
    return JSON.stringify(document, null, 2) + '\n';
}

function invalid(field: string): never {
    throw new Error(`ATZ: campo non valido (${field}).`);
}

function object(value: unknown, field: string): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(field);
    return value as Record<string, unknown>;
}

function string(value: unknown, field: string): string {
    if (typeof value !== 'string') invalid(field);
    return value;
}

function number(value: unknown, field: string, min = 0, max = Infinity): number {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) invalid(field);
    return value;
}

function readFile(value: unknown): AtzFile {
    const { kind, path } = object(value, 'file');
    if (kind !== 'absolute' && kind !== 'android-storage-relative' && kind !== 'atz-relative' && kind !== 'legacy') invalid('file.kind');
    if (typeof path !== 'string' || !path.trim()) invalid('file.path');
    return { kind, path };
}

function referenceFields(file: AtzFile) {
    let name = file.path;
    try { name = decodeURIComponent(name); } catch { /* Retain the literal name. */ }
    return {
        path: file.path, url: file.path, [ATZ_PATH_KIND]: file.kind,
        originalFileName: name.replace(/['"]/g, '').replace(/^.*[\\/]/, '').trim()
    };
}

function readAudio(item: Record<string, unknown>) {
    const fade = object(item.fadeOut, 'fadeOut');
    if (typeof fade.enabled !== 'boolean') invalid('fadeOut.enabled');
    return {
        ...referenceFields(readFile(item.file)),
        trimStart: number(item.markInSeconds, 'markInSeconds'),
        trimEnd: number(item.markOutSeconds, 'markOutSeconds'),
        customGain: number(item.gain, 'gain', 0, 1),
        hasFadeOut: fade.enabled,
        fadeOutDuration: number(fade.durationSeconds, 'fadeOut.durationSeconds')
    };
}

function readScript(value: unknown): AtzScript | null {
    if (value === null) return null;
    const script = object(value, 'script');
    const file = readFile(script.file);
    if (script.window === undefined) return { file };
    const window = object(script.window, 'script.window');
    return { file, window: {
        x: number(window.x, 'x', -Infinity), y: number(window.y, 'y', -Infinity),
        width: number(window.width, 'width', 1), height: number(window.height, 'height', 1)
    } };
}

let nextSession = 0;

function parseJson(content: string, id: string): ParsedAtz {
    const document = object(JSON.parse(content), 'document');
    if (document.format !== 'ATZ') invalid('format');
    if (document.version !== 1) throw new Error('ATZ: versione del formato non supportata.');
    if (!Array.isArray(document.tracks)) invalid('tracks');
    if (!Array.isArray(document.sfx) || document.sfx.length !== ATZ_SLOT_COUNT) invalid('sfx');
    const songs = document.tracks.map((value, index): Song => {
        const track = object(value, `tracks[${index}]`);
        const title = string(track.title, 'title');
        if (track.type === 'separator') return { id: `${id}-track-${index}`, type: 'separator', title, url: '' };
        if (track.type !== 'audio') invalid('type');
        return {
            id: `${id}-track-${index}`, type: 'audio', title, ...readAudio(track),
            note: string(track.note, 'note'), artist: track.artist === undefined ? undefined : string(track.artist, 'artist')
        };
    });
    const sfx: SfxItem[] = new Array(ATZ_SLOT_COUNT).fill(undefined);
    document.sfx.forEach((value, index) => {
        if (value === null) return;
        const item = object(value, `sfx[${index}]`);
        sfx[index] = {
            id: `${id}-sfx-${index}`, label: string(item.label, 'label'), ...readAudio(item),
            color: item.color === undefined ? undefined : string(item.color, 'color')
        };
    });
    const workspace = document.workspace === undefined ? undefined : string(document.workspace, 'workspace');
    if (workspace !== undefined && !workspace.trim()) invalid('workspace');
    return { songs, sfx, script: readScript(document.script), ...(workspace !== undefined && { workspace }) };
}

function legacyNumber(value: string | undefined, fallback: number): number {
    const parsed = parseFloat(value ?? '');
    return Number.isFinite(parsed) ? parsed : fallback;
}

function legacyAudio(parts: string[], android: boolean) {
    const [path, start, end, fade, gain] = parts;
    const fadeDuration = legacyNumber(fade, 0);
    return {
        ...referenceFields(fileReference(path, android)),
        trimStart: Math.max(0, legacyNumber(start, 0)),
        trimEnd: Math.max(0, legacyNumber(end, 0)),
        customGain: Math.max(0, Math.min(1, legacyNumber(gain, 1))),
        hasFadeOut: fadeDuration > 0,
        fadeOutDuration: fade === '1' || fadeDuration <= 0 ? 5 : fadeDuration
    };
}

function legacyScript(value: string, android: boolean): AtzScript | null {
    const match = /^(.*);(-?\d+);(-?\d+);(-?\d+);(-?\d+)$/.exec(value);
    const path = (match?.[1] ?? value).trim();
    if (!path) return null;
    const file = fileReference(path, android);
    if (!match) return { file };
    const [width, height, x, y] = match.slice(2).map(Number);
    return [width, height, x, y].every(Number.isFinite) && width > 0 && height > 0
        ? { file, window: { x, y, width, height } } : { file };
}

function parseLegacy(content: string, android: boolean, id: string): ParsedAtz {
    const songs: Song[] = [];
    const sfx: SfxItem[] = new Array(ATZ_SLOT_COUNT).fill(undefined);
    const notes = new Map<string, string>();
    let script: AtzScript | null = null;
    let noteKey: string | undefined;
    let noteLines: string[] = [];
    const finishNote = () => {
        if (noteKey === undefined) return;
        if (noteLines[noteLines.length - 1] === '') noteLines.pop();
        notes.set(noteKey, noteLines.join('\n'));
    };

    content.split(/\r?\n/).forEach((line, index) => {
        const trimmed = line.trim();
        if (/^\[NOTE_\d+\]$/.test(trimmed)) {
            finishNote();
            noteKey = trimmed;
            noteLines = [];
        } else if (noteKey !== undefined) {
            noteLines.push(line);
        } else if (trimmed.startsWith('SCRIPT_PATH;')) {
            script = legacyScript(trimmed.slice(12), android);
        } else if (trimmed) {
            const parts = line.split(';');
            if (parts[0] === 'SFX') {
                const slot = parseInt(parts[1], 10);
                if (slot >= 0 && slot < ATZ_SLOT_COUNT && parts[3]?.trim()) {
                    sfx[slot] = { id: `${id}-sfx-${slot}`, label: parts[2], ...legacyAudio(parts.slice(3), android) };
                }
            } else if (parts[0] === 'SEPARATOR') {
                songs.push({ id: `${id}-track-${index}`, type: 'separator', title: parts.slice(1).join(';'), url: '' });
            } else if (parts[1]?.trim()) {
                songs.push({
                    id: `${id}-track-${index}`, type: 'audio', title: parts[0],
                    ...legacyAudio(parts.slice(1), android), note: parts.slice(6).join(';')
                });
            }
        }
    });
    finishNote();
    for (const song of songs) {
        if (song.note && /^\[NOTE_\d+\]$/.test(song.note)) song.note = notes.get(song.note) ?? '';
    }
    if (content.trim() && !songs.length && !sfx.some(Boolean) && !script) {
        throw new Error('ATZ: nessuna riga di scaletta valida.');
    }
    return { songs, sfx, script, sourceFormat: 'csv' };
}

export function parseAtz(content: string, android: boolean): ParsedAtz {
    const input = content.replace(/^\uFEFF/, '');
    const id = `atz-${Date.now()}-${++nextSession}`;
    const start = input.trimStart();
    const legacyBracketTitle = /^\[[^\r\n;]*\][^\r\n;]*;/.test(start);
    const json = start.startsWith('{') || (start.startsWith('[') && !legacyBracketTitle);
    if (!json) return parseLegacy(input, android, id);
    return parseJson(input, id);
}
