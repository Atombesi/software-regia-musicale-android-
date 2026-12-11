import type { SfxItem, Song } from '../types';

export function trackIsPlayable(song?: Song | null): boolean {
    return !!song && song.type !== 'separator' && /^(?:file:|blob:|https?:)/i.test(song.url);
}

export function sfxIsPlayable(item?: SfxItem | null): boolean {
    return !!item?.url;
}

export function sfxFileIsMissing(item?: SfxItem | null): boolean {
    // A label alone is an editable placeholder, with no file reference to report as missing.
    return !!item && !sfxIsPlayable(item) && !!(item.path || item.originalFileName);
}
