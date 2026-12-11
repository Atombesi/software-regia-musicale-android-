import { constants } from 'node:fs';
import { open, realpath, stat } from 'node:fs/promises';
import { atzFileUrl, type AtzPathAdapter } from './atzPathResolver.ts';

function ioIssue(error: unknown): 'missing' | 'unreadable' {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    return code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'unreadable';
}

/** For the Electron main process. No IPC handler is registered by this module. */
export function createWindowsAtzPathAdapter(): AtzPathAdapter {
    return {
        platform: 'windows',
        async inspectFile(path) {
            try {
                const canonicalPath = await realpath(path);
                return (await stat(canonicalPath)).isFile()
                    ? { status: 'found', canonicalPath }
                    : { status: 'unsupported' };
            } catch (error) {
                return { status: ioIssue(error) };
            }
        },
        async canonicalDirectory(path) {
            const canonicalPath = await realpath(path);
            return (await stat(canonicalPath)).isDirectory() ? canonicalPath : null;
        },
        async checkReadability(path) {
            try {
                const file = await open(path, constants.O_RDONLY);
                try {
                    return (await file.stat()).isFile() ? 'verified' : 'unreadable';
                } finally {
                    await file.close();
                }
            } catch (error) {
                return ioIssue(error);
            }
        },
        toPlaybackUrl: path => atzFileUrl(path, 'windows')
    };
}
