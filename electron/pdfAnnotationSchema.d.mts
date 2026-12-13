import type { PdfAnnotationData } from '../utils/pdfAnnotations';

type PdfIdentity = { sha256: string; pages: number };
type Sidecar = PdfAnnotationData & { pdf: PdfIdentity };

export const maxSidecarBytes: number;
export function validPdfAnnotations(data: unknown, pages: number): data is PdfAnnotationData;
export function matches(document: Sidecar, identity: PdfIdentity): boolean;
export function parsePdfAnnotationSidecar(text: string):
    | { status: 'valid'; data: Sidecar }
    | { status: 'blocked' | 'corrupt' };
