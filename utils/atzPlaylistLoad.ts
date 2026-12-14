import { Directory, Filesystem } from '@capacitor/filesystem';
import type { Song, SfxItem } from '../types';
import { ATZ_PATH_KIND, fileReference, type AtzFile, type AtzScript, type ParsedAtz } from './atzFormat.ts';
import { createAndroidAtzPathAdapter } from './atzAndroidPathAdapter.ts';
import { createWindowsAtzPathAdapter } from './atzWindowsPathAdapter.ts';
import { atzReferencePath, resolveAtzPath, type AtzPathAdapter, type AtzPathResolution, type AtzResolutionContext } from './atzPathResolver.ts';
import { atzReferenceKey, inferManualAtzRelocation, manualAtzCandidate, planLegacyRelocation, type AtzManualRelocation } from './atzLegacyRelocation.ts';

export const ATZ_RESOLUTION = Symbol('atzResolution');
export type AtzLoadResolution = AtzPathResolution & { relocated?: boolean };
type Resolved<T> = T & { [ATZ_RESOLUTION]?: AtzLoadResolution };
export type ResolvedAtzScript = Resolved<AtzScript>;
export type AtzLoadTarget = { type: 'song' | 'sfx'; index: number } | { type: 'script' };
export interface AtzLoadIssue {
    target: AtzLoadTarget;
    result: Exclude<AtzPathResolution, { status: 'found' }>;
}

function mediaReference(item: Song | SfxItem, android: boolean): AtzFile {
    const path = item.path ?? item.originalFileName ?? item.url;
    return { kind: item[ATZ_PATH_KIND] ?? fileReference(path, android).kind, path };
}

export function getAtzLoadAdapter(android: boolean): AtzPathAdapter | undefined {
    if (android) return createAndroidAtzPathAdapter();
    const probe = window.electronAPI?.atzPathProbe;
    return probe && createWindowsAtzPathAdapter(probe);
}

const isAbsolute = (path: string) => /^(?:file:\/\/|[a-z]:[/\\]|[/\\])/i.test(path);

export async function getAtzLoadContext(
    android: boolean, atzPath?: string, directory = Directory.ExternalStorage
): Promise<AtzResolutionContext> {
    let androidStorageRoot: string | undefined;
    if (android) {
        try {
            androidStorageRoot = (await Filesystem.getUri({ path: '', directory: Directory.ExternalStorage })).uri;
        } catch { /* References requiring this root will be reported as unsupported. */ }
        if (atzPath && !isAbsolute(atzPath)) {
            try {
                atzPath = (await Filesystem.getUri({ path: atzPath, directory })).uri;
            } catch {
                atzPath = undefined;
            }
        }
    }
    const split = atzPath ? Math.max(atzPath.lastIndexOf('/'), atzPath.lastIndexOf('\\')) : -1;
    const legacyRoots = atzPath && isAbsolute(atzPath) && split >= 0 ? [atzPath.slice(0, split + 1)] : [];
    return { atzPath, androidStorageRoot, legacyRoots };
}

export async function resolvePlaylistForLoad(
    parsed: ParsedAtz, context: AtzResolutionContext, adapter?: AtzPathAdapter, move?: AtzManualRelocation,
    { skipScript = false } = {}
) {
    const issues: AtzLoadIssue[] = [];
    const referenceOf = (item: Song | SfxItem) => mediaReference(item, adapter?.platform === 'android');
    const relocated = parsed.sourceFormat === 'csv' && adapter && !move
        ? await planLegacyRelocation([
            ...parsed.songs.filter(item => item.type !== 'separator').map(referenceOf),
            ...parsed.sfx.filter(Boolean).map(referenceOf),
            ...(parsed.script && !skipScript ? [parsed.script.file] : [])
        ], context, adapter)
        : undefined;
    const verify = async (reference: AtzFile, target: AtzLoadTarget): Promise<AtzLoadResolution> => {
        const candidate = move ? manualAtzCandidate(reference, context, move) : undefined;
        const result = candidate && adapter && move
            ? { ...await resolveAtzPath(candidate, { atzPath: move.destinationAtzPath }, adapter), reference }
            : relocated?.get(atzReferenceKey(reference))
                ?? (adapter ? await resolveAtzPath(reference, context, adapter) : { status: 'unsupported' as const, reference });
        if (result.status !== 'found') issues.push({ target, result });
        else if (result.readability !== 'verified') {
            const failure = { status: 'unreadable' as const, reference, physicalPath: result.physicalPath };
            issues.push({ target, result: failure });
            return failure;
        }
        if (result.status === 'found' && adapter && (candidate || relocated?.has(atzReferenceKey(reference)))
            && result.physicalPath !== atzReferencePath(reference, context, adapter.platform)) {
            return { ...result, relocated: true };
        }
        return result;
    };
    const verifyMedia = async <T extends Song | SfxItem>(item: T, target: AtzLoadTarget): Promise<T> => {
        const result = await verify(referenceOf(item), target);
        return { ...item, url: result.status === 'found' ? result.playbackUrl : '', [ATZ_RESOLUTION]: result };
    };
    const songs: Song[] = [];
    const sfx: SfxItem[] = [];
    // Sequential checks keep native disk access bounded and issues in scaletta order.
    for (const [index, item] of parsed.songs.entries()) {
        songs.push(item.type === 'separator' ? item : await verifyMedia(item, { type: 'song', index }));
    }
    for (const [index, item] of parsed.sfx.entries()) {
        sfx.push(item ? await verifyMedia(item, { type: 'sfx', index }) : item);
    }
    const script: ResolvedAtzScript | null = skipScript ? parsed.script : parsed.script && {
        ...parsed.script, [ATZ_RESOLUTION]: await verify(parsed.script.file, { type: 'script' })
    };
    return { songs, sfx, script, issues, ...(parsed.workspace !== undefined && { workspace: parsed.workspace }) };
}

type ResolvedPlaylist = Awaited<ReturnType<typeof resolvePlaylistForLoad>>;
export interface PendingAtzRelink {
    parsed: ParsedAtz;
    resolved: ResolvedPlaylist;
    displayName: string;
    scriptOnly: boolean;
    skipScript?: boolean;
}

export async function beginAtzOpen(
    parsed: ParsedAtz, context: AtzResolutionContext, adapter: AtzPathAdapter | undefined,
    finish: (resolved: ResolvedPlaylist) => void | Promise<void>, requestRelink: (pending: PendingAtzRelink) => void,
    { skipScript = false } = {}
) {
    const resolved = await resolvePlaylistForLoad(parsed, context, adapter, undefined, { skipScript });
    const first = resolved.songs.find(song => song.type !== 'separator');
    if (!first || first.url) {
        await finish(resolved);
        return;
    }
    const path = first.originalFileName || first.path || first.url;
    requestRelink({ parsed, resolved, displayName: path.split(/[/\\]/).pop() || '', scriptOnly: false, ...(skipScript && { skipScript }) });
}

export async function finishAtzRelink(
    pending: PendingAtzRelink, selectedPath: string, context: AtzResolutionContext, adapter: AtzPathAdapter | undefined,
    finish: (resolved: ResolvedPlaylist) => void | Promise<void>
) {
    if (!adapter) {
        await finish(pending.resolved);
        return;
    }
    const selected = await resolveAtzPath({ kind: 'absolute', path: selectedPath }, context, adapter);
    const tracks = pending.parsed.songs.filter(song => song.type !== 'separator');
    const media = tracks.length ? tracks : pending.parsed.sfx.filter(Boolean);
    const references = media.length ? media.map(item => mediaReference(item, adapter.platform === 'android'))
        : pending.parsed.script && !pending.skipScript ? [pending.parsed.script.file] : [];
    const moves = new Map<string, AtzManualRelocation>();
    if (selected.status === 'found' && selected.readability === 'verified') {
        for (const reference of references) {
            const move = inferManualAtzRelocation(reference, selectedPath, context, adapter.platform);
            if (move) moves.set(JSON.stringify(move), move);
        }
    }
    const move = moves.size === 1 ? moves.values().next().value : undefined;
    await finish(move ? await resolvePlaylistForLoad(pending.parsed, context, adapter, move, { skipScript: pending.skipScript }) : pending.resolved);
}

export function resolvedAtzFile(item: Song | SfxItem | AtzScript | null | undefined) {
    return (item as Resolved<Song | SfxItem | AtzScript> | null | undefined)?.[ATZ_RESOLUTION];
}

export function describeAtzLoadIssue({ result }: AtzLoadIssue): string {
    const status = { missing: 'Mancante', unreadable: 'Non leggibile', ambiguous: 'Ambiguo', unsupported: 'Non supportato' };
    const candidates = result.status === 'ambiguous' ? ` (${result.candidates.join(' / ')})` : '';
    return `${status[result.status]}: ${result.reference.path}${candidates}`;
}
