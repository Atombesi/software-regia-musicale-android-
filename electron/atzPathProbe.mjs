import { constants } from 'node:fs';
import { open, realpath, stat } from 'node:fs/promises';
import path from 'node:path';

function isWindowsFilePath(value) {
    if (typeof value !== 'string') return false;
    const normalized = value.replace(/\\/g, '/');
    const match = /^(?:[a-z]:\/|\/\/([^/]+)\/([^/]+)(?:\/|$))/i.exec(normalized);
    if (!match) return false;
    const parts = [...match.slice(1).filter(Boolean), ...normalized.slice(match[0].length).split('/').filter(Boolean)];
    return parts.every(part => !/[\u0000-\u001f:*?"<>|]/.test(part) && !/[. ]$/.test(part)
        && !/^(?:con|conin\$|conout\$|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:[ .]|$)/i.test(part));
}

/** @param {unknown} error @returns {'missing' | 'unreadable'} */
function ioIssue(error) {
    const code = /** @type {NodeJS.ErrnoException | undefined} */ (error)?.code;
    return code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'unreadable';
}

// Keep native operations runnable under Electron's embedded Node and packaged under electron/.
export const windowsAtzPathProbe = {
    /** @param {string} physicalPath @returns {Promise<import('../utils/atzPathResolver').AtzFileProbe>} */
    async inspectFile(physicalPath) {
        if (!isWindowsFilePath(physicalPath)) return { status: 'unsupported' };
        try {
            const canonicalPath = await realpath(physicalPath);
            return (await stat(canonicalPath)).isFile()
                ? { status: 'found', canonicalPath }
                : { status: 'unsupported' };
        } catch (error) {
            return { status: ioIssue(error) };
        }
    },
    /** @param {string} physicalPath */
    async canonicalDirectory(physicalPath) {
        if (!isWindowsFilePath(physicalPath)) return null;
        const canonicalPath = await realpath(physicalPath);
        return (await stat(canonicalPath)).isDirectory() ? canonicalPath : null;
    },
    /** @param {string} physicalPath @returns {Promise<import('../utils/atzPathResolver').AtzReadability>} */
    async checkReadability(physicalPath) {
        if (!isWindowsFilePath(physicalPath)) return 'unreadable';
        try {
            // Confirm the supplied canonical path still identifies the same path before opening it.
            if (path.win32.normalize(await realpath(physicalPath)) !== path.win32.normalize(physicalPath)) {
                return 'unreadable';
            }
            if (!(await stat(physicalPath)).isFile()) return 'unreadable';
            const file = await open(physicalPath, constants.O_RDONLY);
            try {
                return (await file.stat()).isFile() ? 'verified' : 'unreadable';
            } finally {
                await file.close();
            }
        } catch (error) {
            return ioIssue(error);
        }
    }
};

/** @param {unknown} operation @param {string} physicalPath */
export function dispatchWindowsAtzProbe(operation, physicalPath) {
    switch (operation) {
        case 'inspectFile': return windowsAtzPathProbe.inspectFile(physicalPath);
        case 'canonicalDirectory': return windowsAtzPathProbe.canonicalDirectory(physicalPath);
        case 'checkReadability': return windowsAtzPathProbe.checkReadability(physicalPath);
        default: throw new Error('Unsupported ATZ probe operation');
    }
}
