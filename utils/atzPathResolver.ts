import type { AtzFile } from './atzFormat';

export type AtzHost = 'windows' | 'android';
export type AtzPathIssue = 'missing' | 'unreadable' | 'unsupported';

export type AtzFileProbe =
    | { status: 'found'; canonicalPath?: string }
    | { status: AtzPathIssue };

export type AtzReadability = 'verified' | 'unknown' | 'missing' | 'unreadable';

export interface AtzPathAdapter {
    platform: AtzHost;
    inspectFile(physicalPath: string): Promise<AtzFileProbe>;
    canonicalDirectory(physicalPath: string): Promise<string | null>;
    checkReadability(physicalPath: string): Promise<AtzReadability>;
    toPlaybackUrl(physicalPath: string): string;
}

export interface AtzResolutionContext {
    atzPath?: string;
    androidStorageRoot?: string;
    legacyRoots?: readonly string[];
}

export type AtzPathResolution =
    | { status: 'found'; reference: AtzFile; physicalPath: string; playbackUrl: string; readability: 'verified' | 'unknown' }
    | { status: 'ambiguous'; reference: AtzFile; candidates: readonly string[] }
    | { status: AtzPathIssue; reference: AtzFile; physicalPath?: string };

interface AbsolutePath {
    root: string;
    parts: string[];
}

interface Candidate {
    physicalPath: string;
    confinedTo?: string;
}

function validPart(part: string, platform: AtzHost): boolean {
    if (!part || /[\u0000-\u001f]/.test(part)) return false;
    if (platform === 'android') return !part.includes('/');
    // Keep Windows device names and Win32 aliases out of ordinary file lookups.
    return !/[\\/:*?"<>|]/.test(part) && !/[. ]$/.test(part)
        && !/^(?:con|conin\$|conout\$|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:[ .]|$)/i.test(part);
}

function absolutePath(value: string, platform: AtzHost): AbsolutePath | null {
    const path = platform === 'windows' ? value.replace(/\\/g, '/') : value;
    if (platform === 'android') {
        if (!path.startsWith('/') || path.startsWith('//')) return null;
        const parts = path.slice(1).split('/').filter(Boolean);
        return parts.every(part => part !== '.' && part !== '..' && validPart(part, platform)) ? { root: '/', parts } : null;
    }

    const drive = /^[a-z]:\//i.exec(path);
    const unc = /^\/\/([^/]+)\/([^/]+)(?:\/|$)/.exec(path);
    const prefix = drive?.[0] ?? unc?.[0];
    if (!prefix) return null;
    if (unc && (!validPart(unc[1], platform) || !validPart(unc[2], platform))) return null;
    const root = drive ? drive[0] : `//${unc![1]}/${unc![2]}/`;
    const parts = path.slice(prefix.length).split('/').filter(Boolean);
    return parts.every(part => validPart(part, platform)) ? { root, parts } : null;
}

function decodeFileUri(value: string, platform: AtzHost): string | null {
    // Parse before decoding so encoded separators and encoded dots cannot change path structure.
    const match = /^file:\/\/([^/]*)(\/[^?#]*)$/i.exec(value);
    if (!match || /[\\%?#\s]/.test(match[1])) return null;
    const [, authority, pathname] = match;
    const local = !authority || authority.toLowerCase() === 'localhost';
    if (!local && platform !== 'windows') return null;

    try {
        const parts = pathname.split('/').map(segment => decodeURIComponent(segment));
        if (parts.some(part => part === '.' || part === '..' || /[/\\]/.test(part))) return null;
        const decoded = parts.join('/');
        if (!local) return `//${authority}${decoded}`;
        return platform === 'windows' && /^\/[a-z]:\//i.test(decoded) ? decoded.slice(1) : decoded;
    } catch {
        return null;
    }
}

export function readAtzAbsolutePath(value: string, platform: AtzHost): AbsolutePath | null {
    const path = /^file:/i.test(value) ? decodeFileUri(value, platform) : value;
    return path === null ? null : absolutePath(path, platform);
}

function relativeParts(value: string, platform: AtzHost): string[] | null {
    if (/^(?:[/\\]|[a-z][a-z\d+.-]*:)/i.test(value)) return null;
    const parts = value.replace(/\\/g, '/').split('/');
    return parts.every(part => part !== '.' && part !== '..' && validPart(part, platform)) ? parts : null;
}

function formatPath(path: AbsolutePath): string {
    return path.root + path.parts.join('/');
}

export function atzFileUrl(physicalPath: string, platform: AtzHost): string {
    const path = absolutePath(physicalPath, platform);
    if (!path) throw new Error('Invalid local path');
    const parts = path.parts.map(part => encodeURIComponent(part)).join('/');
    if (platform === 'android') return 'file:///' + parts;
    if (!path.root.startsWith('//')) return 'file:///' + path.root + parts;
    const [host, share] = path.root.slice(2).split('/');
    return `file://${host}/${encodeURIComponent(share)}/${parts}`;
}

function getCandidates(reference: AtzFile, context: AtzResolutionContext, platform: AtzHost): Candidate[] {
    const { kind, path } = reference;
    if (kind === 'absolute' || kind === 'legacy') {
        const absolute = readAtzAbsolutePath(path, platform);
        if (absolute?.parts.length) return [{ physicalPath: formatPath(absolute) }];
        if (kind === 'absolute') return [];
    }

    const parts = relativeParts(path, platform);
    if (!parts) return [];
    if (kind === 'atz-relative') {
        const atz = context.atzPath && readAtzAbsolutePath(context.atzPath, platform);
        if (!atz || !atz.parts.length) return [];
        const directory = { root: atz.root, parts: atz.parts.slice(0, -1) };
        return [{
            physicalPath: formatPath({ root: directory.root, parts: [...directory.parts, ...parts] }),
            confinedTo: formatPath(directory)
        }];
    }

    const roots = kind === 'android-storage-relative'
        ? platform === 'android' && context.androidStorageRoot ? [context.androidStorageRoot] : []
        : context.legacyRoots ?? [];
    const candidates = new Set<string>();
    for (const root of roots) {
        const directory = readAtzAbsolutePath(root, platform);
        if (directory) candidates.add(formatPath({ root: directory.root, parts: [...directory.parts, ...parts] }));
    }
    return [...candidates].map(physicalPath => ({ physicalPath }));
}

export function atzReferencePath(reference: AtzFile, context: AtzResolutionContext, platform: AtzHost): string | undefined {
    const candidates = getCandidates(reference, context, platform);
    return candidates.length === 1 ? candidates[0].physicalPath : undefined;
}

function isWithin(directory: AbsolutePath, file: AbsolutePath): boolean {
    // Compare canonical paths exactly, including case-sensitive Windows directories.
    return directory.root === file.root && file.parts.length > directory.parts.length
        && directory.parts.every((part, index) => part === file.parts[index]);
}

async function checkCandidate(
    candidate: Candidate, reference: AtzFile, adapter: AtzPathAdapter
): Promise<Exclude<AtzPathResolution, { status: 'ambiguous' }>> {
    let physicalPath = candidate.physicalPath;
    try {
        const probe = await adapter.inspectFile(physicalPath);
        if (probe.status !== 'found') return { status: probe.status, reference, physicalPath };
        if (probe.canonicalPath !== undefined) {
            const canonical = absolutePath(probe.canonicalPath, adapter.platform);
            if (!canonical?.parts.length) return { status: 'unsupported', reference, physicalPath };
            if (candidate.confinedTo !== undefined) {
                const root = await adapter.canonicalDirectory(candidate.confinedTo);
                const directory = root && absolutePath(root, adapter.platform);
                if (!directory || !isWithin(directory, canonical)) return { status: 'unsupported', reference, physicalPath };
            }
            physicalPath = formatPath(canonical);
        } else if (candidate.confinedTo !== undefined) {
            return { status: 'unsupported', reference, physicalPath };
        }
        const readability = await adapter.checkReadability(physicalPath);
        if (readability === 'missing' || readability === 'unreadable') {
            return { status: readability, reference, physicalPath };
        }
        return { status: 'found', reference, physicalPath, playbackUrl: adapter.toPlaybackUrl(physicalPath), readability };
    } catch {
        return { status: 'unreadable', reference, physicalPath };
    }
}

export async function resolveAtzPath(
    reference: AtzFile,
    context: AtzResolutionContext,
    adapter: AtzPathAdapter
): Promise<AtzPathResolution> {
    const candidates = getCandidates(reference, context, adapter.platform);
    if (!candidates.length) return { status: 'unsupported', reference };
    const matches = [];
    for (const candidate of candidates) {
        const result = await checkCandidate(candidate, reference, adapter);
        if (result.status !== 'missing') matches.push({ candidate, result });
    }
    if (matches.length > 1) {
        return { status: 'ambiguous', reference, candidates: matches.map(match => match.candidate.physicalPath) };
    }
    return matches[0]?.result ?? { status: 'missing', reference, physicalPath: candidates.length === 1 ? candidates[0].physicalPath : undefined };
}
