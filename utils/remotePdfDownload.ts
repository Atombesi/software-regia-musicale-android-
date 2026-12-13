import { Directory, Filesystem } from '@capacitor/filesystem';
import type { RemoteScriptOffer } from '../hooks/useRemoteSync';
import { maxSidecarBytes } from '../electron/pdfAnnotationSchema.mjs';

export type LocalRemotePdf = { name: string; uri: string; annotationsUri?: string };

const root = 'remote-pdf';
const key = (host: string, id: string) => 'attozero-remote-pdf:' + JSON.stringify([host, id]);
const location = (path: string) => ({ path, directory: Directory.Data });
const generation = /^[a-f0-9]{64}\/[a-f0-9-]{36}$/;

function cachedFolder(host: string, id: string) {
    const value = localStorage.getItem(key(host, id));
    return value && generation.test(value) && value.startsWith(id + '/') ? root + '/' + value : undefined;
}

async function verifiedUri(path: string, expected?: number) {
    const stat = await Filesystem.stat(location(path));
    if (stat.type !== 'file' || stat.size === 0 || (expected !== undefined && stat.size !== expected)) {
        throw new Error('File locale incompleto');
    }
    return stat.uri;
}

export async function readCachedRemotePdf(host: string, offer: RemoteScriptOffer): Promise<LocalRemotePdf | undefined> {
    const folder = cachedFolder(host, offer.id);
    if (!folder) return;
    try {
        return {
            name: offer.name,
            uri: await verifiedUri(folder + '/script.pdf'),
            annotationsUri: await verifiedUri(folder + '/annotations.json').catch(() => undefined),
        };
    } catch {
        return undefined;
    }
}

async function toBase64(blob: Blob) {
    return new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1]);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
    });
}

export async function downloadRemotePdf(host: string, token: string, offer: RemoteScriptOffer, signal: AbortSignal,
    onItem: (label: string) => void, onProgress: () => void) {
    const version = offer.id + '/' + crypto.randomUUID();
    const folder = root + '/' + version;
    const previous = cachedFolder(host, offer.id);
    const fetchResource = async (file: 'pdf' | 'annotations') => {
        const endpoint = new URL('http://' + host + ':8081/pad-resource');
        endpoint.search = new URLSearchParams({ id: offer.id, file }).toString();
        const response = await fetch(endpoint, { headers: { Authorization: 'Bearer ' + token }, signal });
        if (file === 'annotations' && response.status === 404) return undefined;
        if (!response.ok) throw new Error('Risposta del master ' + response.status);
        if (file === 'annotations' && Number(response.headers.get('Content-Length')) > maxSidecarBytes) {
            throw new Error('Il JSON delle annotazioni supera 32 MiB.');
        }
        const blob = await response.blob();
        if (file === 'annotations' && blob.size > maxSidecarBytes) throw new Error('Il JSON delle annotazioni supera 32 MiB.');
        return blob;
    };
    const write = async (name: string, blob: Blob) => {
        const data = await toBase64(blob);
        if (signal.aborted) throw new Error('Download interrotto');
        const path = folder + '/' + name;
        await Filesystem.writeFile({ ...location(path), data, recursive: true });
        return verifiedUri(path, blob.size);
    };

    let published = false;
    try {
        onItem(offer.name);
        const pdf = await fetchResource('pdf');
        if (!pdf) throw new Error('PDF non disponibile');
        const uri = await write('script.pdf', pdf);
        onProgress();

        onItem(offer.name + '.annotazioni.json');
        let annotationsUri: string | undefined;
        let annotationsError: string | undefined;
        try {
            const annotations = await fetchResource('annotations');
            if (annotations) annotationsUri = await write('annotations.json', annotations);
        } catch (error) {
            annotationsError = error instanceof Error ? error.message : String(error);
            await Filesystem.deleteFile(location(folder + '/annotations.json')).catch(() => {});
        }
        onProgress();
        if (signal.aborted) throw new Error('Download interrotto');
        if (annotationsError && previous) {
            const cached = await readCachedRemotePdf(host, offer);
            if (cached?.annotationsUri) return { document: cached, annotationsError };
        }
        if (signal.aborted) throw new Error('Download interrotto');
        localStorage.setItem(key(host, offer.id), version);
        published = true;
        if (previous) void Filesystem.rmdir({ ...location(previous), recursive: true }).catch(() => {});
        return { document: { name: offer.name, uri, annotationsUri }, annotationsError };
    } finally {
        if (!published) await Filesystem.rmdir({ ...location(folder), recursive: true }).catch(() => {});
    }
}
