import { atzFileUrl, type AtzPathAdapter } from './atzPathResolver.ts';

export type WindowsAtzProbe = Pick<AtzPathAdapter, 'inspectFile' | 'canonicalDirectory' | 'checkReadability'>;

export function createWindowsAtzPathAdapter(probe: WindowsAtzProbe): AtzPathAdapter {
    return {
        platform: 'windows',
        inspectFile: path => probe.inspectFile(path),
        canonicalDirectory: path => probe.canonicalDirectory(path),
        checkReadability: path => probe.checkReadability(path),
        toPlaybackUrl: path => atzFileUrl(path, 'windows')
    };
}
