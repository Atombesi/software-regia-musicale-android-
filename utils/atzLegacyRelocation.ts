import type { AtzFile } from './atzFormat.ts';
import { readAtzAbsolutePath, resolveAtzPath, type AtzPathAdapter, type AtzPathResolution, type AtzResolutionContext } from './atzPathResolver.ts';

export const atzReferenceKey = (reference: AtzFile) => JSON.stringify([reference.kind, reference.path]);

function originalPath(reference: AtzFile, context: AtzResolutionContext) {
    if (reference.kind === 'atz-relative' && context.atzPath) {
        const base = readAtzAbsolutePath(context.atzPath, 'windows') ?? readAtzAbsolutePath(context.atzPath, 'android');
        const suffix = reference.path.replace(/\\/g, '/');
        if (!base || /^(?:\/|[a-z][a-z\d+.-]*:)/i.test(suffix)
            || suffix.split('/').some(part => !part || part === '.' || part === '..')) return null;
        const platform = base.root === '/' ? 'android' : 'windows';
        return readAtzAbsolutePath(base.root + [...base.parts.slice(0, -1), suffix].join('/'), platform);
    }
    if (reference.kind === 'absolute' || reference.kind === 'legacy') {
        return readAtzAbsolutePath(reference.path, 'windows') ?? readAtzAbsolutePath(reference.path, 'android');
    }
    if (reference.kind !== 'android-storage-relative' || !context.androidStorageRoot) return null;
    if (/^(?:[/\\]|[a-z][a-z\d+.-]*:)/i.test(reference.path)) return null;
    const root = readAtzAbsolutePath(context.androidStorageRoot, 'android');
    return root && readAtzAbsolutePath(root.root + [...root.parts, ...reference.path.replace(/\\/g, '/').split('/')].join('/'), 'android');
}

interface LegacyCandidate {
    reference: AtzFile;
    suffix: string;
}

export interface AtzManualRelocation {
    originalRoot: string;
    originalParts: readonly string[];
    destinationAtzPath: string;
}

function isShowRoot(root: string, parts: readonly string[]): boolean {
    if (!parts.length) return false;
    return root !== '/' || !(parts[0] === 'sdcard' && parts.length === 1
        || parts[0] === 'storage' && parts.length <= (parts[1] === 'emulated' ? 3 : 2));
}

export function inferManualAtzRelocation(
    originalReference: AtzFile, selectedPath: string, context: AtzResolutionContext, platform: AtzPathAdapter['platform']
): AtzManualRelocation | undefined {
    const original = originalPath(originalReference, context);
    const selected = readAtzAbsolutePath(selectedPath, platform);
    if (!original || !selected?.parts.length) return;

    const samePart = (left: string, right: string) => platform === 'windows'
        ? left.toLowerCase() === right.toLowerCase() : left === right;
    const atz = context.atzPath ? readAtzAbsolutePath(context.atzPath, platform) : null;
    const atzFolder = atz ? atz.parts.slice(0, -1) : [];
    let suffixLength = 0;
    if (atz && samePart(atz.root, selected.root) && selected.parts.length > atzFolder.length
        && atzFolder.every((part, index) => samePart(part, selected.parts[index]))) {
        // The opened ATZ is a stronger anchor than the longest common tail.
        // It identifies the whole show even when the show directory kept its name.
        suffixLength = selected.parts.length - atzFolder.length;
        if (suffixLength > original.parts.length || !selected.parts.slice(-suffixLength)
            .every((part, index) => samePart(part, original.parts[original.parts.length - suffixLength + index]))) return;
    } else {
        while (suffixLength < Math.min(original.parts.length, selected.parts.length)
            && samePart(original.parts[original.parts.length - 1 - suffixLength], selected.parts[selected.parts.length - 1 - suffixLength])) {
            suffixLength++;
        }
    }

    if (!suffixLength) return;
    const originalParts = original.parts.slice(0, -suffixLength);
    const destinationParts = selected.parts.slice(0, -suffixLength);
    if (!isShowRoot(original.root, originalParts) || !isShowRoot(selected.root, destinationParts)) return;
    return {
        originalRoot: original.root,
        originalParts,
        // The resolver uses only the parent of this path as the containment boundary.
        destinationAtzPath: selected.root + [...destinationParts, atz?.parts[atz.parts.length - 1] ?? 'playlist.ATZ'].join('/')
    };
}

export function manualAtzCandidate(
    reference: AtzFile, context: AtzResolutionContext, move: AtzManualRelocation
): AtzFile | undefined {
    if (reference.kind === 'atz-relative') return reference;
    const original = originalPath(reference, context);
    if (!original || original.root !== move.originalRoot || original.parts.length <= move.originalParts.length
        || !move.originalParts.every((part, index) => original.parts[index] === part)) return;
    return { kind: 'atz-relative', path: original.parts.slice(move.originalParts.length).join('/') };
}

/**
 * Infer a move only from corroborating files in the newly opened show tree.
 * The chosen root applies even when a particular file is missing in the new copy.
 */
export async function planLegacyRelocation(
    references: readonly AtzFile[], context: AtzResolutionContext, adapter: AtzPathAdapter
): Promise<Map<string, AtzPathResolution>> {
    const relocated = new Map<string, AtzPathResolution>();
    if (!context.atzPath || !readAtzAbsolutePath(context.atzPath, adapter.platform)?.parts.length) return relocated;

    const roots = new Map<string, Map<string, LegacyCandidate>>();
    for (const reference of references) {
        const original = originalPath(reference, context);
        if (!original) continue;
        const { root, parts } = original;
        for (let depth = 1; depth < parts.length; depth++) {
            // A volume or storage root could also contain unrelated external resources.
            if (!isShowRoot(root, parts.slice(0, depth))) continue;
            const prefix = root + parts.slice(0, depth).join('/');
            const group = roots.get(prefix) ?? new Map<string, LegacyCandidate>();
            group.set(atzReferenceKey(reference), { reference, suffix: parts.slice(depth).join('/') });
            roots.set(prefix, group);
        }
    }

    const checks = new Map<string, Promise<AtzPathResolution>>();
    const probe = (suffix: string) => {
        let result = checks.get(suffix);
        if (!result) {
            result = resolveAtzPath({ kind: 'atz-relative', path: suffix }, context, adapter);
            checks.set(suffix, result);
        }
        return result;
    };

    const plausible: Map<string, LegacyCandidate>[] = [];
    for (const group of roots.values()) {
        const suffixes = [...new Set([...group.values()].map(item => item.suffix))];
        if (suffixes.length < 2 || !suffixes.some(suffix => suffix.includes('/'))) continue;
        const found = new Set<string>();
        let nested = false;
        for (const suffix of suffixes) {
            const result = await probe(suffix);
            if (result.status !== 'found' || result.readability !== 'verified') continue;
            found.add(result.physicalPath);
            nested ||= suffix.includes('/');
            if (found.size >= 2 && nested) {
                plausible.push(group);
                break;
            }
        }
    }

    const choices = new Map<string, LegacyCandidate[]>();
    for (const group of plausible) {
        for (const [key, candidate] of group) {
            const options = choices.get(key) ?? [];
            options.push(candidate);
            choices.set(key, options);
        }
    }
    for (const [key, options] of choices) {
        const { reference, suffix } = options[0];
        if (plausible.length > 1) {
            // A legacy scaletta gives us one possible show root, not permission to combine copies.
            relocated.set(key, { status: 'ambiguous', reference, candidates: options.map(option => option.suffix) });
        } else {
            relocated.set(key, { ...await probe(suffix), reference });
        }
    }
    return relocated;
}
