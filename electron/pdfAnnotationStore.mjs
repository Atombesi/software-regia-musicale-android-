import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, open, readFile, rename, unlink } from 'node:fs/promises';

const finite = (value, min, max) => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
const color = value => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const str = (value, max) => typeof value === 'string' && value.length <= max;
const point = value => object(value) && finite(value.x, 0, 1e7) && finite(value.y, 0, 1e7);
const colors = (value, count) => Array.isArray(value) && value.length === count && value.every(color);
const rect = value => object(value) && Number.isInteger(value.x) && finite(value.x, -100000, 100000)
    && Number.isInteger(value.y) && finite(value.y, -100000, 100000)
    && Number.isInteger(value.width) && finite(value.width, 420, 20000)
    && Number.isInteger(value.height) && finite(value.height, 300, 20000);

export const digest = bytes => createHash('sha256').update(bytes).digest('hex');

async function hashFile(file) {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    return hash.digest('hex');
}

export function validPdfAnnotations(data, pages) {
    if (!object(data) || !object(data.settings)) return false;
    const { postIts, highlights, settings } = data;
    const ids = new Set();
    function entry(value) {
        if (!object(value) || !str(value.id, 128) || !value.id || ids.has(value.id)
            || !Number.isInteger(value.page) || !finite(value.page, 1, pages)) return false;
        ids.add(value.id);
        return true;
    }
    const notesValid = Array.isArray(postIts) && postIts.length <= 10000 && postIts.every(note =>
        entry(note) && point(note) && finite(note.width, 0.001, 1e7) && finite(note.height, 0.001, 1e7)
        && str(note.title, 50000) && Array.isArray(note.runs) && note.runs.length <= 50000
        && note.runs.every(run => object(run) && str(run.text, 500000)
            && (run.bold === undefined || typeof run.bold === 'boolean')
            && (run.italic === undefined || typeof run.italic === 'boolean')
            && (run.color === undefined || color(run.color)))
        && Array.isArray(note.icons) && note.icons.length <= 4 && new Set(note.icons).size === note.icons.length
        && note.icons.every(icon => ['lights', 'sfx', 'music', 'notes'].includes(icon))
        && finite(note.fontSize, 6, 96) && color(note.background) && finite(note.opacity, 0, 100)
        && (note.linkTarget === undefined || point(note.linkTarget)));
    const strokesValid = Array.isArray(highlights) && highlights.length <= 50000 && highlights.every(stroke =>
        entry(stroke) && point(stroke.start) && point(stroke.end) && stroke.start.y === stroke.end.y
        && Math.abs(stroke.start.x - stroke.end.x) >= 1 && color(stroke.color)
        && finite(stroke.thickness, 6, 28) && finite(stroke.opacity, 0, 1));
    return notesValid && strokesValid
        && ['light', 'night'].includes(settings.mode) && finite(settings.brightness, 30, 100)
        && finite(settings.zoom, 0.01, 100) && typeof settings.fitWidth === 'boolean'
        && rect(settings.window) && object(settings.palettes)
        && colors(settings.palettes.background, 4) && colors(settings.palettes.ink, 3) && colors(settings.palettes.highlight, 4)
        && finite(settings.highlightThickness, 6, 28)
        && (settings.teleprompter === undefined || (object(settings.teleprompter)
            && (settings.teleprompter.speed === undefined || finite(settings.teleprompter.speed, 0.01, 100))));
}

const maxSidecarBytes = 32 * 1024 * 1024;
const matches = (document, identity) => document.pdf.sha256 === identity.sha256 && document.pdf.pages === identity.pages;

async function readSidecar(file) {
    let content;
    try {
        const info = await lstat(file);
        if (!info.isFile() || info.size > maxSidecarBytes) return { status: 'blocked' };
        content = await readFile(file);
    } catch (error) {
        if (error.code === 'ENOENT') return { status: 'missing' };
        return { status: 'blocked' };
    }
    const revision = digest(content);
    try {
        const parsed = JSON.parse(content.toString('utf8'));
        if (parsed?.format === 'attozero-pdf-annotations' && parsed.version !== 1) return { status: 'blocked' };
        if (parsed?.format !== 'attozero-pdf-annotations' || !object(parsed.pdf)
            || typeof parsed.pdf.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(parsed.pdf.sha256)
            || !Number.isInteger(parsed.pdf.pages) || !finite(parsed.pdf.pages, 1, 1000000)
            || !validPdfAnnotations(parsed, parsed.pdf.pages)) return { status: 'corrupt', revision };
        return { status: 'valid', data: parsed, revision, content };
    } catch {
        return { status: 'corrupt', revision };
    }
}

export function pdfAnnotationStore(pdfPath, identity) {
    const file = pdfPath + '.annotazioni.json';
    const backup = file + '.bak';
    let original;
    let writable = false;
    let recovered = false;
    let queue = Promise.resolve();

    async function load() {
        original = await readSidecar(file);
        writable = original.status === 'missing' || (original.status === 'valid' && matches(original.data, identity));
        if (writable) return { status: original.status, data: original.data };
        if (original.status === 'valid') return { status: 'mismatch' };
        if (original.status === 'corrupt') {
            const previous = await readSidecar(backup);
            if (previous.status === 'valid' && matches(previous.data, identity)) return { status: 'recoverable', data: previous.data };
        }
        return { status: original.status };
    }

    async function save(data) {
        if (!writable && !recovered) throw Error('Il JSON esistente e protetto da sovrascrittura.');
        if (!validPdfAnnotations(data, identity.pages)) throw Error('Dati delle annotazioni non validi.');
        const bytes = Buffer.from(JSON.stringify({ format: 'attozero-pdf-annotations', version: 1, pdf: identity,
            postIts: data.postIts, highlights: data.highlights, settings: data.settings }, null, 2) + '\n');
        if (bytes.length > maxSidecarBytes) throw Error('Il file delle annotazioni supera il limite consentito.');
        if (await hashFile(pdfPath) !== identity.sha256) throw Error('Il PDF su disco e cambiato. JSON protetto.');
        const current = await readSidecar(file);
        if (current.status !== original.status || current.revision !== original.revision) {
            throw Error('Il JSON su disco e cambiato. Nessuna sovrascrittura.');
        }
        if (current.status === 'valid') await atomicWrite(backup, current.content);
        await atomicWrite(file, bytes);
        original = { status: 'valid', revision: digest(bytes) };
    }

    return {
        load,
        allowRecovery() { if (original?.status === 'corrupt') recovered = true; },
        save(data) {
            const operation = queue.then(() => save(data));
            queue = operation.catch(() => {});
            return operation;
        },
    };
}

async function atomicWrite(file, bytes) {
    const temporary = file + '.' + randomUUID() + '.tmp';
    const handle = await open(temporary, 'wx');
    try {
        try {
            await handle.writeFile(bytes);
            await handle.sync();
        } finally {
            await handle.close();
        }
        await rename(temporary, file);
    } finally {
        await unlink(temporary).catch(() => {});
    }
}
