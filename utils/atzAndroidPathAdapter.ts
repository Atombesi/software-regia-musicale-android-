import { Capacitor } from '@capacitor/core';
import { Filesystem } from '@capacitor/filesystem';
import { atzFileUrl, type AtzPathAdapter } from './atzPathResolver.ts';

export type AndroidAtzProbe = Pick<AtzPathAdapter, 'inspectFile' | 'canonicalDirectory' | 'checkReadability'>;

/** A future native bridge can supply all three checks using AtzNativePathProbe. */
export function createAndroidAtzPathAdapter(nativeProbe?: AndroidAtzProbe): AtzPathAdapter {
    return {
        platform: 'android',
        async inspectFile(path) {
            if (nativeProbe) return nativeProbe.inspectFile(path);
            try {
                const info = await Filesystem.stat({ path });
                return { status: info.type === 'file' ? 'found' : 'unsupported' };
            } catch (error) {
                const code = (error as { code?: string } | undefined)?.code;
                return { status: code === 'OS-PLUG-FILE-0008' ? 'missing' : 'unreadable' };
            }
        },
        async canonicalDirectory(path) {
            if (!nativeProbe) return null;
            return nativeProbe.canonicalDirectory(path);
        },
        async checkReadability(path) {
            if (!nativeProbe) return 'unknown';
            return nativeProbe.checkReadability(path);
        },
        toPlaybackUrl: path => Capacitor.convertFileSrc(atzFileUrl(path, 'android'))
    };
}
