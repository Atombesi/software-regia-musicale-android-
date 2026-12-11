import { Capacitor, registerPlugin } from '@capacitor/core';
import { Filesystem } from '@capacitor/filesystem';
import { atzFileUrl, type AtzFileProbe, type AtzPathAdapter, type AtzReadability } from './atzPathResolver.ts';

export type AndroidAtzProbe = Pick<AtzPathAdapter, 'inspectFile' | 'canonicalDirectory' | 'checkReadability'>;

interface AndroidAtzPlugin {
    inspectFile(options: { path: string }): Promise<AtzFileProbe>;
    canonicalDirectory(options: { path: string }): Promise<{ canonicalPath: string | null }>;
    checkReadability(options: { path: string }): Promise<{ readability: AtzReadability }>;
}

const androidPlugin = registerPlugin<AndroidAtzPlugin>('AtzPathProbe');

export function createAndroidAtzProbe(plugin: AndroidAtzPlugin): AndroidAtzProbe {
    return {
        inspectFile: path => plugin.inspectFile({ path }),
        canonicalDirectory: async path => (await plugin.canonicalDirectory({ path })).canonicalPath,
        checkReadability: async path => (await plugin.checkReadability({ path })).readability
    };
}

export function createAndroidAtzPathAdapter(
    nativeProbe = Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('AtzPathProbe')
        ? createAndroidAtzProbe(androidPlugin) : undefined
): AtzPathAdapter {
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
