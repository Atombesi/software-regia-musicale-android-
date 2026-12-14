import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, open, readFile, rename, unlink } from 'node:fs/promises';

import { matches, maxSidecarBytes, parsePdfAnnotationSidecar, validPdfAnnotations } from './pdfAnnotationSchema.mjs';
export { validPdfAnnotations } from './pdfAnnotationSchema.mjs';

export const digest = bytes => createHash('sha256').update(bytes).digest('hex');

async function hashFile(file) {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    return hash.digest('hex');
}

async function readSidecar(file, allowMissingDisplaySettings) {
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
    const parsed = parsePdfAnnotationSidecar(content.toString('utf8'), allowMissingDisplaySettings);
    if (parsed.status === 'blocked') return parsed;
    if (parsed.status === 'corrupt') return { ...parsed, revision };
    return { ...parsed, revision, content };
}

export function pdfAnnotationStore(pdfPath, identity, { allowMissingDisplaySettings = false } = {}) {
    const file = pdfPath + '.annotazioni.json';
    const backup = file + '.bak';
    let original;
    let writable = false;
    let recovered = false;
    let queue = Promise.resolve();

    async function load() {
        original = await readSidecar(file, allowMissingDisplaySettings);
        writable = original.status === 'missing' || (original.status === 'valid' && matches(original.data, identity));
        if (writable) return { status: original.status, data: original.data };
        if (original.status === 'valid') return { status: 'mismatch' };
        if (original.status === 'corrupt') {
            const previous = await readSidecar(backup, allowMissingDisplaySettings);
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
        const current = await readSidecar(file, allowMissingDisplaySettings);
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
