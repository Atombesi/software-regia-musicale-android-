import type { Song, SfxItem } from '../types';
import { ATZ_PATH_KIND, fileReference, serializeAtz, type AtzFile, type AtzScript } from './atzFormat.ts';
import { ATZ_RESOLUTION, resolvedAtzFile, type ResolvedAtzScript } from './atzPlaylistLoad.ts';
import { atzReferencePath, readAtzAbsolutePath, resolveAtzPath, type AtzPathAdapter, type AtzResolutionContext } from './atzPathResolver.ts';

export interface AtzSaveSnapshot {
    songs: Song[];
    sfx: SfxItem[];
    script: AtzScript | null;
    workspace?: string;
}

function parent(path: string | undefined, platform: AtzPathAdapter['platform']) {
    const parsed = path && readAtzAbsolutePath(path, platform);
    return parsed && parsed.parts.length ? parsed.root + parsed.parts.slice(0, -1).join('/') : undefined;
}

function below(physical: string, directory: string | undefined, platform: AtzPathAdapter['platform']) {
    const root = directory && readAtzAbsolutePath(directory, platform);
    const file = readAtzAbsolutePath(physical, platform);
    if (!root || !file || file.root !== root.root || file.parts.length <= root.parts.length
        || !root.parts.every((part, index) => part === file.parts[index])) return undefined;
    const suffix = file.parts.slice(root.parts.length).join('/');
    // A drive-like first segment or a literal backslash cannot be recovered as a portable ATZ suffix.
    return /^[a-z][a-z\d+.-]*:/i.test(suffix) || suffix.includes('\\') ? undefined : suffix;
}

export async function prepareAtzSave(
    snapshot: AtzSaveSnapshot, source: AtzResolutionContext, destination: AtzResolutionContext,
    adapter: AtzPathAdapter | undefined, android: boolean
) {
    if (!adapter) return { snapshot, content: serializeAtz(snapshot.songs, snapshot.sfx, snapshot.script, android, snapshot.workspace) };
    const { platform } = adapter;
    const sourceFolder = parent(source.atzPath, platform);
    const targetFolder = parent(destination.atzPath, platform);
    const canonical = async (directory: string | undefined) => {
        try { return directory ? await adapter.canonicalDirectory(directory) ?? undefined : undefined; }
        catch { return undefined; }
    };
    const targetCanonical = await canonical(targetFolder);
    const storage = android && destination.androidStorageRoot
        ? readAtzAbsolutePath(destination.androidStorageRoot, platform) : null;
    const storageCanonical = await canonical(storage ? storage.root + storage.parts.join('/') : undefined);
    const represent = (path: string, directory?: string, storage?: string): AtzFile => {
        const relative = below(path, directory, platform);
        if (relative) return { kind: 'atz-relative', path: relative };
        const storageRelative = below(path, storage, platform);
        return storageRelative ? { kind: 'android-storage-relative', path: storageRelative } : { kind: 'absolute', path };
    };
    const project = async (item: Song | SfxItem | AtzScript, original: AtzFile) => {
        const result = resolvedAtzFile(item) ?? await resolveAtzPath(original, source, adapter);
        let file = original;
        if (result.status === 'found' && result.readability === 'verified') {
            file = represent(result.physicalPath, targetCanonical, storageCanonical);
        } else if (sourceFolder && targetFolder && sourceFolder !== targetFolder
            && (original.kind === 'atz-relative' || original.kind === 'legacy')) {
            // Use the original lexical target, not a failed/ambiguous relocation candidate.
            const intended = atzReferencePath(original, source, platform);
            if (intended && !readAtzAbsolutePath(original.path, platform)) file = represent(intended, targetFolder);
        }
        return { file, result: { ...result, reference: file, relocated: false } };
    };
    const media = async <T extends Song | SfxItem>(item: T): Promise<T> => {
        const path = item.path || item.originalFileName || item.url;
        const original = item[ATZ_PATH_KIND] ? { kind: item[ATZ_PATH_KIND], path } : fileReference(path, android);
        const { file, result } = await project(item, original);
        return { ...item, path: file.path, [ATZ_PATH_KIND]: file.kind, [ATZ_RESOLUTION]: result };
    };
    const songs: Song[] = [];
    for (const item of snapshot.songs) songs.push(item.type === 'separator' ? item : await media(item));
    const sfx: SfxItem[] = [];
    for (const item of snapshot.sfx) sfx.push(item ? await media(item) : item);
    const script = snapshot.script;
    let savedScript: ResolvedAtzScript | null = script;
    if (script && !android) {
        const projected = await project(script, script.file);
        savedScript = { ...script, file: projected.file, [ATZ_RESOLUTION]: projected.result };
    } else if (script && sourceFolder && targetFolder && sourceFolder !== targetFolder
        && (script.file.kind === 'atz-relative' || script.file.kind === 'legacy')) {
        // Keep the intended target on Save As without opening the script on Android.
        const intended = atzReferencePath(script.file, source, platform);
        if (intended && !readAtzAbsolutePath(script.file.path, platform)) {
            savedScript = { ...script, file: represent(intended, targetFolder) };
        }
    }
    return { snapshot: { ...snapshot, songs, sfx, script: savedScript }, content: serializeAtz(songs, sfx, savedScript, android, snapshot.workspace) };
}

export function mergeSavedAtzMedia<T extends Song | SfxItem>(current: T[], before: T[], after: T[]): T[] {
    const indices = new Map(before.flatMap((item, index) => item ? [[item.id, index] as const] : []));
    return current.map(item => {
        if (!item) return item;
        const index = indices.get(item.id);
        if (index === undefined) return item;
        const previous = before[index];
        const saved = after[index];
        if (!saved || item.path !== previous.path || item[ATZ_PATH_KIND] !== previous[ATZ_PATH_KIND]
            || item.url !== previous.url || resolvedAtzFile(item) !== resolvedAtzFile(previous)) return item;
        return { ...item, path: saved.path, [ATZ_PATH_KIND]: saved[ATZ_PATH_KIND], [ATZ_RESOLUTION]: resolvedAtzFile(saved) };
    });
}

export function mergeSavedAtzScript(current: AtzScript | null, before: AtzScript | null, after: AtzScript | null): ResolvedAtzScript | null {
    if (!current || !before || !after || current.file.path !== before.file.path || current.file.kind !== before.file.kind
        || resolvedAtzFile(current) !== resolvedAtzFile(before)) return current;
    return { ...current, file: after.file, [ATZ_RESOLUTION]: resolvedAtzFile(after) };
}
