import { useCallback, useEffect, useRef, useState, type ChangeEvent, type CSSProperties } from 'react';
import { Anchor, Crosshair, FolderOpen, Minimize2, Minus, Moon, MoveHorizontal, Pause, Play, Plus, Sun } from 'lucide-react';
import { AnnotationEditorType, AnnotationMode, PDFWorker, getDocument, type PDFDocumentLoadingTask } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { EventBus, PDFViewer } from 'pdfjs-dist/legacy/web/pdf_viewer.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import 'pdfjs-dist/legacy/web/pdf_viewer.css';
import './PdfScriptPanel.css';
import { resolvePdfScriptPreferences, type OpenedPdf, type PdfAnnotationData, type PdfAnnotationPosition, type PdfAnnotationSettings } from '../utils/pdfAnnotations';
import { usePdfGobbo } from './usePdfGobbo';
import { maxGobboSpeed, minGobboSpeed } from '../utils/pdfGobbo';
import PdfPageGrid from './PdfPageGrid';
import PdfPostIts, { type PdfPostItControls } from './PdfPostIts';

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

const nightBlack = 18 / 255;
const nightRange = 1 - nightBlack;

const assetUrl = (directory: string) => new URL('./pdf-assets/' + directory + '/', window.location.href).href;

export default function PdfScriptPanel() {
    const shell = useRef<HTMLElement>(null);
    const container = useRef<HTMLDivElement>(null);
    const pages = useRef<HTMLDivElement>(null);
    const selection = useRef<HTMLInputElement>(null);
    const brightnessPanel = useRef<HTMLDivElement>(null);
    const zoomControl = useRef<HTMLButtonElement>(null);
    const viewer = useRef<PDFViewer | null>(null);
    const postIts = useRef<PdfPostItControls>(null);
    const task = useRef<PdfLoad>();
    const loadId = useRef(0);
    const autoFit = useRef(true);
    const widestPage = useRef(0);
    const fitWidth = useRef(() => {});
    const documentId = useRef<string>();
    const opening = useRef(false);
    const openingSettings = useRef<PdfAnnotationSettings>();
    const resumePosition = useRef<PdfAnnotationPosition>();
    const revision = useRef(0);
    const savedRevision = useRef(0);
    const saveTimer = useRef<number>();
    const saveQueue = useRef(Promise.resolve(true));
    const capture = useRef<() => PdfAnnotationData | undefined>();
    const loadPdf = useRef<(pdf: OpenedPdf) => Promise<void>>();

    const gobbo = usePdfGobbo(container, pages);
    const [editing, setEditing] = useState(false);
    const [page, setPage] = useState(1);
    const pageGridAnchor = useRef<HTMLButtonElement>(null);
    const [pageGridOpen, setPageGridOpen] = useState(false);
    const closePageGrid = useCallback(() => {
        if (document.getElementById('pdf-page-grid')?.contains(document.activeElement)) {
            pageGridAnchor.current?.focus({ preventScroll: true });
        }
        setPageGridOpen(false);
    }, []);
    const [count, setCount] = useState(0);
    const [scale, setScale] = useState(1);
    const [zoomActive, setZoomActive] = useState(false);
    const [fitted, setFitted] = useState(true);
    const [ready, setReady] = useState(false);
    const [busy, setBusy] = useState(false);
    const [name, setName] = useState('');
    const [saveError, setSaveError] = useState('');
    const [persistenceNotice, setPersistenceNotice] = useState('');
    const [error, setError] = useState('');
    const [displayMode, setDisplayMode] = useState<'light' | 'night'>('light');
    const [brightness, setBrightness] = useState(55);
    const nightMode = displayMode === 'night';
    const dimmed = !nightMode && brightness < 100;

    capture.current = () => {
        const annotations = postIts.current?.snapshot();
        if (!annotations) return;
        return {
            postIts: annotations.postIts, highlights: annotations.highlights,
            settings: { mode: displayMode, brightness, zoom: viewer.current?.currentScale || scale,
                fitWidth: autoFit.current, palettes: annotations.palettes, highlightThickness: annotations.highlightThickness,
                teleprompter: { speed: gobbo.speed } },
        };
    };

    const flush = useCallback(() => {
        window.clearTimeout(saveTimer.current);
        const operation = saveQueue.current.then(async () => {
            const id = documentId.current;
            if (!id || revision.current === savedRevision.current) return true;
            const data = capture.current?.();
            const bridge = window.pdfAnnotations;
            if (!data || !bridge) return false;
            const savingRevision = revision.current;
            try {
                await bridge.save(id, data);
                savedRevision.current = savingRevision;
                setSaveError('');
                return true;
            } catch (reason) {
                setSaveError(reason instanceof Error ? reason.message : String(reason));
                return false;
            }
        });
        saveQueue.current = operation;
        return operation;
    }, []);

    const changed = useCallback(() => {
        if (!documentId.current) return;
        revision.current++;
        window.clearTimeout(saveTimer.current);
        saveTimer.current = window.setTimeout(() => { void flush(); }, 450);
    }, [flush]);

    useEffect(() => {
        const bridge = window.pdfAnnotations;
        if (!bridge) return;
        const stopBounds = bridge.onWindowChanged(() => { if (!opening.current) changed(); });
        const stopClose = bridge.onClose(async key => {
            gobbo.pause();
            let saved = await flush();
            while (saved && documentId.current && revision.current !== savedRevision.current) saved = await flush();
            const viewport = container.current;
            bridge.closeResult(key, {
                saved: saved && !postIts.current?.hasDraft(),
                position: viewport ? { left: viewport.scrollLeft, top: viewport.scrollTop } : undefined,
            });
        });
        let subscribed = true;
        void bridge.resume().then(pdf => {
            if (subscribed && pdf && !opening.current) void loadPdf.current?.(pdf);
        }).catch(() => { if (subscribed) setError('Impossibile aprire il copione PDF. Puoi selezionare un altro PDF.'); });
        return () => {
            subscribed = false;
            stopBounds();
            stopClose();
            window.clearTimeout(saveTimer.current);
        };
    }, [changed, flush, gobbo.pause]);

    const preparePage = useCallback(async (number: number) => {
        const pdfViewer = viewer.current;
        const view = pdfViewer?.getPageView(number - 1);
        const document = pdfViewer?.pdfDocument;
        if (!view || view.pdfPage || !document) return;
        const page = await document.getPage(number);
        if (pdfViewer.pdfDocument === document && !view.pdfPage) view.setPdfPage(page);
    }, []);

    const readPostItPage = useCallback((number: number) => {
        const view = viewer.current?.getPageView(number - 1);
        if (!view?.pdfPage) return;
        return { element: view.div as HTMLElement, size: view.pdfPage.getViewport({ scale: 1 }) };
    }, []);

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
                gobbo.geometryChanged();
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
            if (autoFit.current) updateFit();
            else if (openingSettings.current) pdfViewer.currentScale = openingSettings.current.zoom;
            const position = resumePosition.current;
            if (position) viewport.scrollTo(position.left, position.top);
            setReady(true);
            setBusy(false);
        }, { signal: abort.signal });
        eventBus.on('pagesloaded', () => {
            for (let index = 0; index < pdfViewer.pagesCount; index++) measurePage(index);
            updateFit();
            const position = resumePosition.current;
            resumePosition.current = undefined;
            if (position) viewport.scrollTo(position.left, position.top);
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
        }, { signal: abort.signal });
        eventBus.on('scalechanging', ({ scale: nextScale }: { scale: number }) => {
            gobbo.geometryChanged();
            setScale(nextScale);
        }, { signal: abort.signal });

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
        const bridge = window.pdfAnnotations;
        if (!file || !viewer.current || !bridge || opening.current) return;
        input.value = '';
        gobbo.pause();
        opening.current = true;
        if (shell.current) shell.current.inert = true;
        try {
            let saved = await flush();
            while (saved && documentId.current && revision.current !== savedRevision.current) saved = await flush();
            while (!saved) {
                if (!window.confirm('Salvataggio del copione non riuscito. Riprovare? Annulla mantiene il PDF corrente.')) return;
                saved = await flush();
            }
            if (postIts.current?.hasDraft()) return;
            await loadPdf.current?.(await bridge.open(file));
        } catch {
            setError('Impossibile leggere il PDF selezionato.');
        } finally {
            opening.current = false;
            if (shell.current) shell.current.inert = false;
        }
    }

    loadPdf.current = async file => {
        const bridge = window.pdfAnnotations;
        if (!bridge || !viewer.current) return;
        gobbo.pause();
        const wasOpening = opening.current;
        opening.current = true;
        const id = ++loadId.current;
        let pendingLoad: PdfLoad | undefined;
        setError('');
        setBusy(true);
        try {
            const data = file.bytes;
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
            pendingLoad = { task: loading, worker, port };
            const document = await Promise.race([loading.promise, workerError]);
            if (id !== loadId.current) return;
            // Validate the first page before handing control to the viewer's rendering queue.
            await document.getPage(1);
            if (id !== loadId.current) return;
            const result = await bridge.load(file.id, document.numPages);
            if (id !== loadId.current) return;
            await bridge.commit(file.id);
            if (id !== loadId.current || !viewer.current) return;
            resetViewer(viewer.current);
            releaseLoad(task.current);
            task.current = pendingLoad;
            pendingLoad = undefined;
            documentId.current = file.id;
            revision.current = 0;
            savedRevision.current = 0;
            resumePosition.current = file.position;
            widestPage.current = 0;
            setZoomActive(false);
            setEditing(false);
            setSaveError('');
            setReady(false);
            setPage(1);
            setPageGridOpen(false);
            setName(file.name);
            container.current?.scrollTo(0, 0);
            const settings = result.data?.settings;
            openingSettings.current = settings;
            autoFit.current = settings?.fitWidth ?? true;
            setFitted(autoFit.current);
            const preferences = resolvePdfScriptPreferences(settings, result.defaults);
            setDisplayMode(preferences.mode);
            setBrightness(preferences.brightness);
            gobbo.updateSpeed(preferences.gobboSpeed);
            postIts.current?.reset(result.data);
            if (result.data) {
                await bridge.restoreWindow(file.id).catch(error => console.error('Geometria copione PDF:', error));
            }
            const notices: Record<string, string> = {
                mismatch: 'Il PDF non corrisponde al JSON. Le annotazioni originali sono protette.',
                blocked: 'Il JSON non ? accessibile o usa una versione non supportata. Il file ? protetto.',
                corrupt: 'Il JSON ? danneggiato. Il file ? protetto da sovrascrittura.',
                recovered: 'Annotazioni recuperate dal backup. Il JSON verr? aggiornato alla prossima modifica.',
            };
            setPersistenceNotice(notices[result.status] ?? '');
            setCount(document.numPages);
            viewer.current?.setDocument(document);
        } catch (reason) {
            if (id !== loadId.current) return;
            setBusy(false);
            setError(reason instanceof Error && reason.name === 'PasswordException'
                ? 'Il PDF è protetto da password.'
                : 'Impossibile aprire il PDF selezionato.');
        } finally {
            if (pendingLoad) releaseLoad(pendingLoad);
            void bridge.discard(file.id).catch(() => {});
            if (!wasOpening) opening.current = false;
        }
    };

    const changeZoom = useCallback((direction: -1 | 1, fine = false) => {
        const pdfViewer = viewer.current;
        if (!pdfViewer || !ready) return;
        autoFit.current = false;
        setFitted(false);
        const zoom = pdfViewer.currentScale;
        gobbo.geometryChanged();
        const next = fine ? (Math.round(zoom * 100) + direction) / 100 : direction > 0 ? zoom * 1.2 : zoom / 1.2;
        pdfViewer.currentScale = Math.min(4, Math.max(0.1, next));
        changed();
    }, [changed, gobbo.geometryChanged, ready]);

    useEffect(() => {
        if (!zoomActive || !ready) return;
        function zoomWheel(event: WheelEvent) {
            if (!event.deltaY) return;
            event.preventDefault();
            event.stopPropagation();
            changeZoom(event.deltaY < 0 ? 1 : -1, event.shiftKey);
        }
        function outsideZoom(event: PointerEvent) {
            if (event.target instanceof Node && !zoomControl.current?.contains(event.target)) setZoomActive(false);
        }
        window.addEventListener('wheel', zoomWheel, { capture: true, passive: false });
        window.addEventListener('pointerdown', outsideZoom, true);
        return () => {
            window.removeEventListener('wheel', zoomWheel, true);
            window.removeEventListener('pointerdown', outsideZoom, true);
        };
    }, [changeZoom, ready, zoomActive]);

    function openBrightness(button: HTMLButtonElement) {
        const panel = brightnessPanel.current;
        if (!panel || nightMode) return;
        const rect = button.getBoundingClientRect();
        panel.style.left = Math.max(4, Math.min(rect.left, window.innerWidth - 224)) + 'px';
        panel.style.top = rect.bottom + 5 + 'px';
        panel.showPopover();
        panel.querySelector('input')?.focus({ preventScroll: true });
    }

    function goToPage(target: number) {
        if (ready && viewer.current && Number.isInteger(target) && target >= 1 && target <= count) {
            gobbo.deviate();
            viewer.current.scrollPageIntoView({ pageNumber: target });
        }
    }

    return (
        <main ref={shell} className="flex h-screen flex-col overflow-hidden bg-slate-950 text-slate-100">
            <svg width="0" height="0" className="absolute pointer-events-none" aria-hidden="true">
                <defs>
                    <filter id="pdf-night-contrast-4" colorInterpolationFilters="sRGB">
                        <feComponentTransfer>
                            <feFuncR type="linear" slope={1 / nightRange} intercept={-nightBlack / nightRange} />
                            <feFuncG type="linear" slope={1 / nightRange} intercept={-nightBlack / nightRange} />
                            <feFuncB type="linear" slope={1 / nightRange} intercept={-nightBlack / nightRange} />
                        </feComponentTransfer>
                        <feComponentTransfer>
                            <feFuncR type="gamma" amplitude={nightRange} exponent={0.6} offset={nightBlack} />
                            <feFuncG type="gamma" amplitude={nightRange} exponent={0.6} offset={nightBlack} />
                            <feFuncB type="gamma" amplitude={nightRange} exponent={0.6} offset={nightBlack} />
                        </feComponentTransfer>
                    </filter>

                </defs>
            </svg>
            <header className="pdf-toolbar" onScroll={() => brightnessPanel.current?.hidePopover()}>
                <div className="pdf-toolbar-row">
                    <input ref={selection} type="file" accept=".pdf,application/pdf" hidden onChange={openPdf} />
                    <div className="pdf-toolbar-group" role="group" aria-label="PDF e visualizzazione">
                        <button type="button" className="pdf-toolbar-button" title="Apri PDF" aria-label="Apri PDF"
                            onClick={() => selection.current?.click()}><FolderOpen aria-hidden="true" /></button>
                        <button type="button" className="pdf-toolbar-button" aria-label={nightMode ? 'Passa a Chiaro' : 'Passa a Notturno'}
                            title={nightMode ? 'Notturno: passa a Chiaro' : 'Chiaro: passa a Notturno. Clic destro per la luminosità.'}
                            aria-controls={!nightMode ? 'pdf-brightness-panel' : undefined}
                            onClick={() => { brightnessPanel.current?.hidePopover(); setDisplayMode(nightMode ? 'light' : 'night'); changed(); }}
                            onContextMenu={event => {
                                event.preventDefault();
                                openBrightness(event.currentTarget);
                            }}
                            onKeyDown={event => {
                                if (event.key !== 'ArrowDown' || nightMode) return;
                                event.preventDefault();
                                openBrightness(event.currentTarget);
                            }}>
                            {nightMode ? <Moon aria-hidden="true" /> : <Sun className="text-amber-300" aria-hidden="true" />}
                        </button>
                    </div>
                    {!editing && <div className="pdf-toolbar-group" role="group" aria-label="Gobbo">
                        <button type="button" className="pdf-toolbar-button" aria-pressed={gobbo.mode !== 'paused'} disabled={!ready}
                            title={gobbo.mode === 'paused' ? 'Avvia Gobbo' : 'Pausa Gobbo'}
                            aria-label={gobbo.mode === 'paused' ? 'Avvia Gobbo' : 'Pausa Gobbo'}
                            onClick={gobbo.mode === 'paused' ? gobbo.play : gobbo.pause}>
                            {gobbo.mode === 'paused' ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />}
                        </button>
                        <button type="button" className="pdf-toolbar-button" disabled={!ready || gobbo.speed <= minGobboSpeed}
                            title="Riduci velocità Gobbo" aria-label="Riduci velocità Gobbo"
                            onClick={() => { gobbo.updateSpeed(gobbo.speed - 0.1); changed(); }}><Minus aria-hidden="true" /></button>
                        <output aria-label="Velocità Gobbo" className="w-9 text-center tabular-nums">
                            {gobbo.speed.toLocaleString('it-IT', { minimumFractionDigits: 1 })}×
                        </output>
                        <button type="button" className="pdf-toolbar-button" disabled={!ready || gobbo.speed >= maxGobboSpeed}
                            title="Aumenta velocità Gobbo" aria-label="Aumenta velocità Gobbo"
                            onClick={() => { gobbo.updateSpeed(gobbo.speed + 0.1); changed(); }}><Plus aria-hidden="true" /></button>
                        {gobbo.mode === 'deviated' && (
                            <>
                                <button type="button" className="pdf-toolbar-button pdf-toolbar-centra" title="Centra Gobbo"
                                    aria-label="Centra Gobbo" onClick={gobbo.center}><Crosshair aria-hidden="true" /></button>
                                <button type="button" className="pdf-toolbar-button" title="Riallinea Gobbo alla vista"
                                    aria-label="Riallinea Gobbo" onClick={gobbo.realign}><Anchor className="text-white" aria-hidden="true" /></button>
                            </>
                        )}
                    </div>}
                    <div className="pdf-toolbar-group" role="group" aria-label="Zoom">
                        <button ref={zoomControl} type="button" className="pdf-toolbar-button w-12 tabular-nums"
                            title="Zoom: fai clic sul valore, poi usa la rotellina o i tasti + e -. Shift + rotellina: un punto percentuale. Esc, Invio o clic esterno per uscire."
                            aria-label={'Percentuale zoom' + (ready ? ': ' + Math.round(scale * 100) + '%' : '')}
                            aria-pressed={zoomActive} disabled={!ready}
                            onClick={() => setZoomActive(true)} onBlur={() => setZoomActive(false)}
                            onKeyDown={event => {
                                if (!zoomActive) return;
                                if (event.key === 'Escape' || event.key === 'Enter' || event.code === 'NumpadEnter') {
                                    event.preventDefault();
                                    setZoomActive(false);
                                    return;
                                }
                                const increase = event.key === '+' || event.code === 'NumpadAdd';
                                const decrease = event.key === '-' || event.code === 'NumpadSubtract';
                                if (increase || decrease) {
                                    event.preventDefault();
                                    changeZoom(increase ? 1 : -1);
                                }
                            }}>{ready ? Math.round(scale * 100) + '%' : '—'}</button>
                        <button type="button" title="Adatta alla larghezza" aria-label="Adatta alla larghezza"
                            aria-pressed={fitted} className="pdf-toolbar-button" disabled={!ready}
                            onClick={() => { autoFit.current = true; setFitted(true); fitWidth.current(); changed(); }}><MoveHorizontal aria-hidden="true" /></button>
                    </div>
                    <div className="pdf-toolbar-group" role="group" aria-label="Navigazione pagine">
                        <span className="whitespace-nowrap tabular-nums" aria-label="Pagina corrente e totale">
                            {ready ? 'Pag. ' + page + '/' + count : 'Pag. —/—'}
                        </span>
                        <button ref={pageGridAnchor} type="button" className="pdf-toolbar-button px-2" disabled={!ready}
                            aria-expanded={pageGridOpen} aria-controls={pageGridOpen ? 'pdf-page-grid' : undefined}
                            onClick={() => setPageGridOpen(open => !open)}>Goto</button>
                    </div>
                    <PdfPostIts ref={postIts} ready={ready} viewport={container} readPage={readPostItPage} preparePage={preparePage} onChanged={changed} buttonClass={control}
                        onNavigate={gobbo.deviate} onEditingChange={next => { if (next) gobbo.pause(); setEditing(next); }} />
                    {name && <span className="min-w-[4rem] flex-1 truncate text-slate-300" title={name}>{name}</span>}
                    <button type="button" className="pdf-toolbar-button ml-auto" title="Minimizza copione" aria-label="Minimizza copione"
                        onClick={() => {
                            gobbo.pause();
                            void window.pdfAnnotations?.suspend().catch(error => console.error('Minimizza copione:', error));
                        }}><Minimize2 aria-hidden="true" /></button>
                </div>
            </header>
            {pageGridOpen && <PdfPageGrid anchor={pageGridAnchor} page={page} count={count} onNavigate={goToPage} onClose={closePageGrid} />}
            <div ref={brightnessPanel} id="pdf-brightness-panel" {...{ popover: 'auto' }}
                className="pdf-brightness-panel rounded border border-slate-600 bg-slate-800 p-2 text-xs text-slate-100 shadow-xl">
                <label htmlFor="pdf-brightness">Luminosità</label>
                <div className="mt-1 flex items-center gap-2">
                    <input className="min-w-0 flex-1 accent-indigo-400" type="range" min={30} max={100} step={5}
                        id="pdf-brightness" value={brightness} onChange={event => { setBrightness(event.currentTarget.valueAsNumber); changed(); }} />
                    <output htmlFor="pdf-brightness" className="w-8 shrink-0 text-right tabular-nums">{brightness}%</output>
                </div>
            </div>
            <div className="relative min-h-0 flex-1">
                <div ref={container} tabIndex={0} className="absolute inset-0 overflow-auto" data-pdf-theme={nightMode ? 'night' : dimmed ? 'dimmed' : 'light'}
                    style={dimmed ? { '--pdf-brightness': brightness / 100 } as CSSProperties : undefined} aria-label="Pagine del PDF">
                    <div ref={pages} className="pdfViewer" style={{ minWidth: 'max-content' }} />
                </div>
                {(saveError || persistenceNotice) && (
                    <div role={saveError ? 'alert' : 'status'} className="absolute inset-x-2 top-2 z-10 mx-auto w-fit max-w-[95%] break-words rounded border border-amber-500 bg-slate-900 p-2 text-sm text-amber-100">
                        {saveError ? 'Salvataggio non riuscito. ' + saveError : persistenceNotice}
                        {saveError ? <button className={control + ' ml-2'} onClick={() => { void flush(); }}>Riprova</button>
                            : <button className={control + ' ml-2'} onClick={() => setPersistenceNotice('')}>Chiudi avviso</button>}
                    </div>
                )}
                {(busy || error || !name) && (
                    <p role={error ? 'alert' : 'status'} className="pointer-events-none absolute inset-x-0 top-6 mx-auto w-fit max-w-full rounded bg-slate-900 px-4 py-2 text-sm text-slate-200">
                        {error || (busy ? 'Apertura PDF…' : 'Seleziona un PDF locale.')}
                    </p>
                )}
            </div>
        </main>
    );
}
