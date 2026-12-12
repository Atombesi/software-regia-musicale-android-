export type PdfPageSize = { width: number; height: number };
export const pdfPostItIconLabels = { lights: 'Luci', sfx: 'SFX', music: 'Musiche', notes: 'Note' } as const;
export type PdfPostItIcon = keyof typeof pdfPostItIconLabels;
export type PdfPostItRun = {
    text: string;
    bold?: boolean;
    italic?: boolean;
    color?: string;
};

export type PdfPostItPoint = { x: number; y: number };

export type PdfPostIt = {
    id: string;
    page: number;
    x: number;
    y: number;
    width: number;
    height: number;
    title: string;
    runs: PdfPostItRun[];
    icons: PdfPostItIcon[];
    background: string;
    opacity: number;
    fontSize: number;
    linkTarget?: PdfPostItPoint;
};

export type PdfPostItCorner = 'nw' | 'ne' | 'sw' | 'se';
const minWidth = 40;
const minHeight = 24;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

export function fitPdfPostIt(note: PdfPostIt, page: PdfPageSize): PdfPostIt {
    const width = clamp(note.width, Math.min(minWidth, page.width), page.width);
    const height = clamp(note.height, Math.min(minHeight, page.height), page.height);
    return { ...note, width, height, x: clamp(note.x, 0, page.width - width), y: clamp(note.y, 0, page.height - height) };
}

export function movePdfPostIt(note: PdfPostIt, page: PdfPageSize, dx: number, dy: number, corner?: PdfPostItCorner): PdfPostIt {
    if (!corner) return fitPdfPostIt({ ...note, x: note.x + dx, y: note.y + dy }, page);
    const right = note.x + note.width;
    const bottom = note.y + note.height;
    const west = corner.endsWith('w');
    const north = corner.startsWith('n');
    const x = west ? clamp(note.x + dx, 0, right - Math.min(minWidth, page.width)) : note.x;
    const y = north ? clamp(note.y + dy, 0, bottom - Math.min(minHeight, page.height)) : note.y;
    const width = west ? right - x : clamp(note.width + dx, Math.min(minWidth, page.width), page.width - x);
    const height = north ? bottom - y : clamp(note.height + dy, Math.min(minHeight, page.height), page.height - y);
    return { ...note, x, y, width, height };
}

type Rect = Pick<DOMRectReadOnly, 'left' | 'right' | 'top' | 'bottom'>;
type VisiblePdfPage = { number: number; rect: Rect };

export function closestVisiblePdfPage(viewport: Rect, pages: VisiblePdfPage[]) {
    const centerX = (viewport.left + viewport.right) / 2;
    const centerY = (viewport.top + viewport.bottom) / 2;
    let closest: { page: VisiblePdfPage; visible: Rect; distance: number; area: number } | undefined;
    for (const page of pages) {
        const visible = {
            left: Math.max(viewport.left, page.rect.left), right: Math.min(viewport.right, page.rect.right),
            top: Math.max(viewport.top, page.rect.top), bottom: Math.min(viewport.bottom, page.rect.bottom),
        };
        if (visible.left >= visible.right || visible.top >= visible.bottom) continue;
        const distance = Math.hypot(centerX - clamp(centerX, visible.left, visible.right),
            centerY - clamp(centerY, visible.top, visible.bottom));
        const area = (visible.right - visible.left) * (visible.bottom - visible.top);
        if (!closest || distance < closest.distance || (distance === closest.distance && area > closest.area)) {
            closest = { page, visible, distance, area };
        }
    }
    return closest;
}

export function centerPdfPostIt(note: PdfPostIt, size: PdfPageSize, page: Rect, visible: Rect) {
    const scale = (page.right - page.left) / size.width;
    const fitted = fitPdfPostIt({
        ...note,
        width: Math.min(note.width, (visible.right - visible.left) / scale),
        height: Math.min(note.height, (visible.bottom - visible.top) / scale),
    }, size);
    const center = (start: number, end: number, origin: number, length: number, limit: number) => {
        const first = (start - origin) / scale;
        const last = (end - origin) / scale;
        const desired = (first + last - length) / 2;
        return last - first >= length
            ? clamp(desired, first, last - length)
            : clamp(desired, 0, limit - length);
    };
    return {
        ...fitted,
        x: center(visible.left, visible.right, page.left, fitted.width, size.width),
        y: center(visible.top, visible.bottom, page.top, fitted.height, size.height),
    };
}

export function pdfPostItLinkStart(note: Pick<PdfPostIt, 'x' | 'y' | 'width' | 'height' | 'linkTarget'>): PdfPostItPoint | undefined {
    const target = note.linkTarget;
    if (!target) return;
    const x = clamp(target.x, note.x, note.x + note.width);
    const y = clamp(target.y, note.y, note.y + note.height);
    if (x === target.x && y === target.y) return;
    return { x, y };
}

export function pdfPostItLabel(note: Pick<PdfPostIt, 'title' | 'runs' | 'icons'>): string {
    return note.title.trim() || note.runs.map(run => run.text).join('').split(/\r?\n/)
        .map(line => line.trim()).find(Boolean) || note.icons.map(icon => pdfPostItIconLabels[icon]).join(', ') || 'Post-it';
}

export function groupPdfPostIts(notes: readonly PdfPostIt[]): Map<number, PdfPostIt[]> {
    const pages = new Map<number, PdfPostIt[]>();
    const sorted = [...notes].sort((a, b) => a.page - b.page || a.y - b.y || a.x - b.x);
    for (const note of sorted) {
        const page = pages.get(note.page);
        if (page) page.push(note);
        else pages.set(note.page, [note]);
    }
    return pages;
}
