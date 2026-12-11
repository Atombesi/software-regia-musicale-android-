import type { Song, SfxItem } from '../types';

type Media = Song | SfxItem;

export function remoteAssetKey(item: Media, masterPath?: string) {
    return JSON.stringify([masterPath, item.path, item.originalFileName?.toLowerCase()]);
}

export function getRemoteAssetCollisions(items: Media[]) {
    const sourceByName = new Map<string, string>();
    const collisions = new Set<string>();
    for (const item of items) {
        if (!item.originalFileName) continue;
        const name = item.originalFileName.toLowerCase();
        const source = item.path || '';
        if (sourceByName.has(name) && sourceByName.get(name) !== source) collisions.add(name);
        sourceByName.set(name, source);
    }
    return collisions;
}

export function applyRemoteAssetUrls<T extends Media>(items: T[], masterPath: string | undefined, urls: ReadonlyMap<string, string>): T[] {
    let updated = false;
    const next = items.map(item => {
        if (!item || ('type' in item && item.type === 'separator')) return item;
        const url = urls.get(remoteAssetKey(item, masterPath));
        if (url === undefined || item.url === url) return item;
        updated = true;
        return { ...item, url };
    });
    return updated ? next : items;
}

interface DownloadOptions {
    masterPath?: string;
    owners: Map<string, string>;
    collisions: ReadonlySet<string>;
    isCurrent: () => boolean;
    download: (item: Media, fileName: string) => Promise<number>;
    verify: (fileName: string, expectedSize?: number) => Promise<string | undefined>;
    onItem: (fileName: string) => void;
    onProgress: () => void;
}

export async function downloadRemoteAssets(items: Media[], options: DownloadOptions) {
    const urls = new Map<string, string>();
    const errors: { item: Media; fileName: string; error: unknown }[] = [];

    for (const item of items) {
        if (!options.isCurrent()) break;
        const fileName = item.originalFileName;
        if (!fileName) {
            options.onProgress();
            continue;
        }
        options.onItem(fileName);
        const name = fileName.toLowerCase();
        const key = remoteAssetKey(item, options.masterPath);
        try {
            if (options.collisions.has(name)) throw new Error('Nome file remoto ambiguo');
            let url: string | undefined;
            if (options.owners.get(name) === key) {
                url = await options.verify(fileName).catch(() => undefined);
                if (!options.isCurrent()) break;
                if (!url) urls.set(key, '');
            }
            if (!url) {
                options.owners.delete(name);
                const size = await options.download(item, fileName);
                if (!options.isCurrent()) break;
                url = await options.verify(fileName, size);
                if (!options.isCurrent()) break;
                if (!url) throw new Error('File scaricato assente, incompleto o non leggibile');
            }
            options.owners.set(name, key);
            urls.set(key, url);
        } catch (error) {
            if (!options.isCurrent()) break;
            errors.push({ item, fileName, error });
        }
        options.onProgress();
    }

    return { urls, errors };
}
