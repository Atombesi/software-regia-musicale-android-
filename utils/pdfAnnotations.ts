import type { PdfHighlight } from './pdfHighlight';
import type { PdfPostIt } from './pdfPostIt';

export const defaultPdfPalettes = {
    background: ['#fde68a', '#bfdbfe', '#bbf7d0', '#fbcfe8'],
    ink: ['#000000', '#ff0000', '#0000ff'],
    highlight: ['#facc15', '#4ade80', '#38bdf8', '#f472b6'],
};

export type PdfPalettes = typeof defaultPdfPalettes;
export type PdfAnnotationSettings = {
    mode: 'light' | 'night';
    brightness: number;
    zoom: number;
    fitWidth: boolean;
    palettes: PdfPalettes;
    highlightThickness: number;
    teleprompter?: { speed?: number };
};

export type PdfAnnotationData = {
    postIts: PdfPostIt[];
    highlights: PdfHighlight[];
    settings: PdfAnnotationSettings;
};

export type PdfScriptDefaults = { mode: 'light' | 'night'; brightness: number; gobboSpeed: number };

export function resolvePdfScriptPreferences(settings?: Partial<PdfAnnotationSettings>, defaults?: PdfScriptDefaults): PdfScriptDefaults {
    return {
        mode: settings?.mode ?? defaults?.mode ?? 'light',
        brightness: settings?.brightness ?? defaults?.brightness ?? 55,
        gobboSpeed: settings?.teleprompter?.speed ?? defaults?.gobboSpeed ?? 1,
    };
}

export type PdfAnnotationPosition = { left: number; top: number };
export type OpenedPdf = { id: string; name: string; bytes: Uint8Array; position?: PdfAnnotationPosition };

declare global {
    interface Window {
        pdfAnnotations?: {
            open(file: File): Promise<OpenedPdf>;
            suspend(): Promise<void>;
            resume(): Promise<OpenedPdf | undefined>;
            load(id: string, pages: number): Promise<{ status: string; data?: PdfAnnotationData; defaults?: PdfScriptDefaults }>;
            commit(id: string): Promise<void>;
            discard(id: string): Promise<void>;
            save(id: string, data: PdfAnnotationData): Promise<void>;
            restoreWindow(id: string): Promise<void>;
            onWindowChanged(callback: () => void): () => void;
            onMinimize(callback: () => void): () => void;
            onClose(callback: (key: string) => void): () => void;
            closeResult(key: string, result: { saved: boolean; position?: PdfAnnotationPosition }): void;
        };
    }
}
