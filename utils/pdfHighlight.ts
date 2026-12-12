import type { PdfPageSize, PdfPostItPoint } from './pdfPostIt';

export type PdfHighlight = {
    id: string;
    page: number;
    start: PdfPostItPoint;
    end: PdfPostItPoint;
    thickness: number;
    color: string;
    opacity: number;
};

export type PdfHighlightPage = { element: HTMLElement; size: PdfPageSize };

export function pdfHighlightPoint(page: PdfHighlightPage, clientX: number, clientY: number): PdfPostItPoint | undefined {
    const rect = page.element.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    return {
        x: Math.max(0, Math.min(page.size.width, (clientX - rect.left) * page.size.width / rect.width)),
        y: Math.max(0, Math.min(page.size.height, (clientY - rect.top) * page.size.height / rect.height)),
    };
}

export function finishPdfHighlight(stroke: PdfHighlight, x: number): PdfHighlight {
    return { ...stroke, end: { x, y: stroke.start.y } };
}
