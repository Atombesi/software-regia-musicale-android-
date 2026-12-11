import { useEffect, useRef, useState, type ChangeEvent, type CSSProperties, type FormEvent } from 'react';
import { AnnotationEditorType, AnnotationMode, PDFWorker, getDocument, type PDFDocumentLoadingTask } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { EventBus, PDFViewer } from 'pdfjs-dist/legacy/web/pdf_viewer.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import 'pdfjs-dist/legacy/web/pdf_viewer.css';
import './PdfScriptPanel.css';

type PdfLoad = { task: PDFDocumentLoadingTask; worker: PDFWorker; port: Worker };

function releaseLoad(load: PdfLoad | undefined) {
    if (!load) return;
    void load.task.destroy().catch(() => {}).finally(() => {
        load.worker.destroy();
        load.port.terminate();
    });
}

const control = 'rounded border border-slate-600 bg-slate-800 px-3 py-1.5 text-sm font-semibold text-slate-100 hover:bg-slate-700 disabled:opacity-40';
function resetViewer(viewer: PDFViewer) {
    // @ts-expect-error PDFViewer supports null at runtime to release its current document.
    viewer.setDocument(null);
}

const contrastLevels = ['Originale', 'Minimo', 'Leggero', 'Medio', 'Elevato'];
const contrastExponents = [0.9, 0.8, 0.7, 0.6];
const nightBlack = 18 / 255;
const nightRange = 1 - nightBlack;

const assetUrl = (directory: string) => new URL('./pdf-assets/' + directory + '/', window.location.href).href;

export default function PdfScriptPanel() {
    const container = useRef<HTMLDivElement>(null);
    const pages = useRef<HTMLDivElement>(null);
    const selection = useRef<HTMLInputElement>(null);
    const viewer = useRef<PDFViewer | null>(null);
    const task = useRef<PdfLoad>();
    const loadId = useRef(0);
    const autoFit = useRef(true);
    const widestPage = useRef(0);
    const fitWidth = useRef(() => {});

    const [page, setPage] = useState(1);
    const [pageEntry, setPageEntry] = useState('1');
    const [count, setCount] = useState(0);
    const [scale, setScale] = useState(1);
    const [fitted, setFitted] = useState(true);
    const [ready, setReady] = useState(false);
    const [busy, setBusy] = useState(false);
    const [name, setName] = useState('');
    const [error, setError] = useState('');
    const [displayMode, setDisplayMode] = useState<'normal' | 'night' | 'dimmed'>('normal');
    const [brightness, setBrightness] = useState(65);
    const nightMode = displayMode === 'night';
    const [nightContrast, setNightContrast] = useState(0);

    useEffect(() => {
        const viewport = container.current!;
        const eventBus = new EventBus();
        const abort = new AbortController();
        const viewerOptions = {
            container: viewport,
            viewer: pages.current!,
            eventBus,
            abortSignal: abort.signal,
            removePageBorders: true,
            textLayerMode: 0,
            annotationMode: AnnotationMode.DISABLE,
            annotationEditorMode: AnnotationEditorType.DISABLE,
            // No PDF scripting manager is created, even if a document contains actions.
            scriptingManager: undefined,
        };
        const pdfViewer = new PDFViewer(viewerOptions);
        viewer.current = pdfViewer;

        const updateFit = () => {
            if (!autoFit.current || !pdfViewer.pdfDocument || !widestPage.current || !viewport.clientWidth) return;
            const nextScale = (viewport.clientWidth - 16) / widestPage.current;
            if (nextScale > 0 && Math.abs(nextScale - pdfViewer.currentScale) > 0.001) {
                pdfViewer.currentScale = nextScale;
            }
        };
        fitWidth.current = updateFit;
        const measurePage = (index: number) => {
            const view = pdfViewer.getPageView(index);
            if (view?.pdfPage) widestPage.current = Math.max(widestPage.current, view.width / view.scale);
        };

        eventBus.on('pagesinit', () => {
            measurePage(0);
            updateFit();
            setReady(true);
            setBusy(false);
        }, { signal: abort.signal });
        eventBus.on('pagesloaded', () => {
            for (let index = 0; index < pdfViewer.pagesCount; index++) measurePage(index);
            updateFit();
        }, { signal: abort.signal });
        eventBus.on('pagerendered', ({ pageNumber, error: renderError }: { pageNumber: number; error?: unknown }) => {
            if (renderError) {
                setError('Impossibile disegnare la pagina ' + pageNumber + '.');
                return;
            }
            // Very long documents initialize some page sizes lazily.
            measurePage(pageNumber - 1);
            updateFit();
        }, { signal: abort.signal });
        eventBus.on('pagechanging', ({ pageNumber }: { pageNumber: number }) => {
            setPage(pageNumber);
            setPageEntry(String(pageNumber));
        }, { signal: abort.signal });
        eventBus.on('scalechanging', ({ scale: nextScale }: { scale: number }) => setScale(nextScale), { signal: abort.signal });

        const resize = new ResizeObserver(updateFit);
        resize.observe(viewport);
        return () => {
            resize.disconnect();
            resetViewer(pdfViewer);
            abort.abort();
            viewer.current = null;
            loadId.current++;
            releaseLoad(task.current);
        };
    }, []);

    async function openPdf(event: ChangeEvent<HTMLInputElement>) {
        const input = event.currentTarget;
        const file = input.files?.[0];
        if (!file || !viewer.current) return;
        input.value = '';
        const id = ++loadId.current;
        resetViewer(viewer.current);
        releaseLoad(task.current);
        task.current = undefined;
        widestPage.current = 0;
        autoFit.current = true;
        setFitted(true);
        setError('');
        setBusy(true);
        setReady(false);
        setPage(1);
        setPageEntry('1');
        setCount(0);
        setName(file.name);
        try {
            const data = new Uint8Array(await file.arrayBuffer());
            if (id !== loadId.current) return;
            // Use an explicit local module worker. PDF.js must not substitute a main-thread worker.
            const port = new Worker(new URL(workerUrl, window.location.href), { type: 'module', name: 'Attozero PDF' });
            const worker: PDFWorker = PDFWorker.fromPort({ port });
            const workerError = new Promise<never>((_, reject) => {
                port.addEventListener('error', () => reject(new Error('Worker PDF locale non avviato')), { once: true });
            });
            const loading = getDocument({
                data,
                worker,
                isEvalSupported: false,
                enableXfa: false,
                cMapUrl: assetUrl('cmaps'),
                cMapPacked: true,
                standardFontDataUrl: assetUrl('standard_fonts'),
                useWorkerFetch: false,
            });
            task.current = { task: loading, worker, port };
            const document = await Promise.race([loading.promise, workerError]);
            if (id !== loadId.current) return;
            // Validate the first page before handing control to the viewer's rendering queue.
            await document.getPage(1);
            if (id !== loadId.current) return;
            setCount(document.numPages);
            viewer.current?.setDocument(document);
        } catch (reason) {
            if (id !== loadId.current) return;
            releaseLoad(task.current);
            task.current = undefined;
            setBusy(false);
            setCount(0);
            setError(reason instanceof Error && reason.name === 'PasswordException'
                ? 'Il PDF è protetto da password.'
                : 'Impossibile aprire il PDF selezionato.');
        }
    }

    function changeZoom(direction: -1 | 1) {
        const pdfViewer = viewer.current;
        if (!pdfViewer || !ready) return;
        autoFit.current = false;
        setFitted(false);
        const zoom = pdfViewer.currentScale;
        pdfViewer.currentScale = Math.min(4, Math.max(0.1, direction > 0 ? zoom * 1.2 : zoom / 1.2));
    }

    function goToPage(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const target = Number(pageEntry);
        if (ready && viewer.current && Number.isInteger(target) && target >= 1 && target <= count) {
            viewer.current.scrollPageIntoView({ pageNumber: target });
        }
        setPageEntry(String(viewer.current?.currentPageNumber ?? page));
    }

    return (
        <main className="flex h-screen flex-col overflow-hidden bg-slate-950 text-slate-100">
            <svg width="0" height="0" className="absolute pointer-events-none" aria-hidden="true">
                <defs>
                    {contrastExponents.map((exponent, index) => (
                        <filter key={exponent} id={`pdf-night-contrast-${index + 1}`} colorInterpolationFilters="sRGB">
                            <feComponentTransfer>
                                <feFuncR type="linear" slope={1 / nightRange} intercept={-nightBlack / nightRange} />
                                <feFuncG type="linear" slope={1 / nightRange} intercept={-nightBlack / nightRange} />
                                <feFuncB type="linear" slope={1 / nightRange} intercept={-nightBlack / nightRange} />
                            </feComponentTransfer>
                            <feComponentTransfer>
                                <feFuncR type="gamma" amplitude={nightRange} exponent={exponent} offset={nightBlack} />
                                <feFuncG type="gamma" amplitude={nightRange} exponent={exponent} offset={nightBlack} />
                                <feFuncB type="gamma" amplitude={nightRange} exponent={exponent} offset={nightBlack} />
                            </feComponentTransfer>
                        </filter>
                    ))}
                </defs>
            </svg>
            <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-slate-700 bg-slate-900 p-2">
                <input ref={selection} type="file" accept=".pdf,application/pdf" hidden onChange={openPdf} />
                <button type="button" className={control} onClick={() => selection.current?.click()}>Apri PDF</button>
                <form className="flex items-center gap-2" onSubmit={goToPage}>
                    <label className="text-sm" htmlFor="pdf-page">Pagina</label>
                    <input id="pdf-page" type="number" min={1} max={count || 1} value={pageEntry} disabled={!ready}
                        onChange={event => setPageEntry(event.currentTarget.value)}
                        className="w-16 rounded border border-slate-600 bg-slate-950 px-2 py-1 text-right text-sm tabular-nums" />
                    <span className="text-sm tabular-nums">/ {count || '—'}</span>
                    <button className={control} disabled={!ready}>Vai</button>
                </form>
                <div className="flex items-center gap-1">
                    <button type="button" aria-label="Riduci zoom" className={control} disabled={!ready || scale <= 0.1} onClick={() => changeZoom(-1)}>−</button>
                    <output aria-label="Zoom" className="w-14 text-center text-sm tabular-nums">{ready ? Math.round(scale * 100) + '%' : '—'}</output>
                    <button type="button" aria-label="Aumenta zoom" className={control} disabled={!ready || scale >= 4} onClick={() => changeZoom(1)}>+</button>
                    <button type="button" aria-pressed={fitted} className={control + (fitted ? ' border-indigo-400' : '')} disabled={!ready}
                        onClick={() => { autoFit.current = true; setFitted(true); fitWidth.current(); }}>Adatta alla larghezza</button>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                    <select className={control + ' w-36'} aria-label="Modalità di visualizzazione"
                        value={displayMode} onChange={event => {
                            const mode = event.currentTarget.value;
                            if (mode === 'normal' || mode === 'night' || mode === 'dimmed') setDisplayMode(mode);
                        }}>
                        <option value="normal">Normale</option>
                        <option value="night">Notturna</option>
                        <option value="dimmed">Luce attenuata</option>
                    </select>
                    {/* Reserve the same space in every mode so wrapping cannot move the PDF viewport. */}
                    <div className="flex h-9 w-36 items-center justify-between gap-2">
                        {nightMode && (
                            <select className={control + ' w-full'} aria-label="Contrasto sperimentale" value={nightContrast}
                                onChange={event => setNightContrast(Number(event.currentTarget.value))}>
                                {contrastLevels.map((label, index) => (
                                    <option key={label} value={index}>{index} - {label}</option>
                                ))}
                            </select>
                        )}
                        {displayMode === 'dimmed' && (
                            <>
                                <input className="min-w-0 flex-1 accent-indigo-400" type="range" min={30} max={100} step={5}
                                    id="pdf-brightness" aria-label="Luminosità" value={brightness}
                                    onChange={event => setBrightness(event.currentTarget.valueAsNumber)} />
                                <output htmlFor="pdf-brightness" className="w-10 shrink-0 text-right text-sm tabular-nums">{brightness}%</output>
                            </>
                        )}
                    </div>
                </div>
                {name && <span className="min-w-0 flex-1 truncate text-sm text-slate-300" title={name}>{name}</span>}
            </header>
            <div className="relative min-h-0 flex-1">
                <div ref={container} className="absolute inset-0 overflow-auto" data-pdf-theme={displayMode}
                    style={displayMode === 'dimmed' ? { '--pdf-brightness': brightness / 100 } as CSSProperties : undefined} data-night-contrast={nightMode ? nightContrast : undefined} aria-label="Pagine del PDF">
                    <div ref={pages} className="pdfViewer" style={{ minWidth: 'max-content' }} />
                </div>
                {(busy || error || !name) && (
                    <p role={error ? 'alert' : 'status'} className="pointer-events-none absolute inset-x-0 top-6 mx-auto w-fit max-w-full rounded bg-slate-900 px-4 py-2 text-sm text-slate-200">
                        {error || (busy ? 'Apertura PDF…' : 'Seleziona un PDF locale.')}
                    </p>
                )}
            </div>
        </main>
    );
}
