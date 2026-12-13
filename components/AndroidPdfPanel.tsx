import { Capacitor, registerPlugin } from '@capacitor/core';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { Activity, Anchor, Crosshair, Eye, EyeOff, FileJson, FolderOpen, Maximize, Minus, Moon, Pause, Play, Plus, Sun, X } from 'lucide-react';
import { AnnotationEditorType, AnnotationMode, getDocument, PDFWorker, type PDFDocumentLoadingTask } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { EventBus, PDFViewer } from 'pdfjs-dist/legacy/web/pdf_viewer.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import type { LocalRemotePdf } from '../utils/remotePdfDownload';
import PdfPageGrid from './PdfPageGrid';
import { usePdfGobbo } from './usePdfGobbo';
import { maxGobboSpeed, minGobboSpeed } from '../utils/pdfGobbo';
import PdfPostIts, { type PdfPostItControls } from './PdfPostIts';
import { matches, maxSidecarBytes, parsePdfAnnotationSidecar } from '../electron/pdfAnnotationSchema.mjs';
import 'pdfjs-dist/legacy/web/pdf_viewer.css';
import './PdfScriptPanel.css';
import './AndroidPdfPanel.css';

type DocumentLoad = { worker: Worker; task?: PDFDocumentLoadingTask; pdfWorker?: PDFWorker };
type Pinch = {
    distance: number; scale: number; x: number; y: number;
    anchor?: { page: Element; x: number; y: number };
};

const pdfAssets = new URL('./pdf-assets/', window.location.href);
const buttonClass = 'shrink-0 rounded border border-slate-600 px-2 disabled:opacity-40';
const androidWebView = navigator.userAgent.match(/Chrome\/([\d.]+)/)?.[1] ?? 'non rilevata';

const androidPdf = registerPlugin<{
    selectPdf(): Promise<{ uri?: string; name?: string }>;
    selectAnnotations(): Promise<{ uri?: string }>;
    findAnnotations(options: { uri: string }): Promise<{
        status: 'found' | 'missing' | 'inaccessible'; uri?: string;
    }>;
    webViewVersion(): Promise<{ provider?: string; version?: string }>;
}>('PdfPrototype');

const ignore = () => {};

async function readAnnotationText(uri: string, signal: AbortSignal) {
    const response = await fetch(Capacitor.convertFileSrc(uri), { signal });
    if (!response.ok || !response.body) throw new Error('Annotazioni non leggibili.');
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let size = 0;
    let text = '';
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) return text + decoder.decode();
            size += value.byteLength;
            if (size > maxSidecarBytes) throw new Error('Il JSON delle annotazioni supera 32 MiB.');
            text += decoder.decode(value, { stream: true });
        }
    } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
    }
}

function pinchSample(touches: TouchList) {
    const [a, b] = [touches[0], touches[1]];
    return {
        distance: Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY),
        x: (a.clientX + b.clientX) / 2,
        y: (a.clientY + b.clientY) / 2,
    };
}

type Props = {
    remoteDocument?: LocalRemotePdf | null;
    active?: boolean;
    onSwitchToSfx?: () => void;
    onCloseOffline?: () => void;
};

export default function AndroidPdfPanel({ remoteDocument, active = true, onSwitchToSfx, onCloseOffline }: Props) {
    const remote = remoteDocument !== undefined;
    const viewport = useRef<HTMLDivElement>(null);
    const pages = useRef<HTMLDivElement>(null);
    const documentArea = useRef<HTMLDivElement>(null);
    const selecting = useRef(false);
    const goto = useRef<HTMLButtonElement>(null);
    const viewer = useRef<PDFViewer | null>(null);
    const current = useRef<DocumentLoad>();
    const reading = useRef<AbortController>();
    const postIts = useRef<PdfPostItControls>(null);
    const annotationRead = useRef<AbortController>();
    const identity = useRef<{ pages: number; hash: Promise<string | undefined> }>();
    const [showAnnotations, setShowAnnotations] = useState(true);
    const [annotationStatus, setAnnotationStatus] = useState('');
    const releasePending = useRef(Promise.resolve());
    const revision = useRef(0);
    const fit = useRef(true);
    const detachedView = useRef<{ scale: number; fit: boolean; left: number }>();
    const rememberView = useCallback(() => {
        const scale = viewer.current?.currentScale;
        const element = viewport.current;
        detachedView.current = scale && element
            ? { scale, fit: fit.current, left: element.scrollLeft }
            : undefined;
    }, []);
    const restoreView = useCallback(() => {
        const previous = detachedView.current;
        if (!previous || !viewer.current || !viewport.current) return;
        fit.current = previous.fit;
        if (viewer.current.currentScale !== previous.scale) viewer.current.currentScale = previous.scale;
        viewport.current.scrollLeft = previous.left;
    }, []);
    const clearDetachedView = useCallback(() => { detachedView.current = undefined; }, []);
    const gobbo = usePdfGobbo(viewport, pages, true, rememberView, restoreView, clearDetachedView);
    const pauseGobbo = gobbo.pause;
    const markGobboGeometry = gobbo.geometryChanged;
    const detachGobbo = gobbo.deviate;
    useLayoutEffect(() => {
        if (!active) detachGobbo();
    }, [active, detachGobbo]);
    const applyFit = useRef(() => {});
    const started = useRef(0);
    const [page, setPage] = useState(1);
    const [count, setCount] = useState(0);
    const [ready, setReady] = useState(false);
    const [name, setName] = useState('');
    const [grid, setGrid] = useState(false);
    const [night, setNight] = useState(false);
    const [brightness, setBrightness] = useState(55);
    const [brightnessOpen, setBrightnessOpen] = useState(false);
    const [diagnostics, setDiagnostics] = useState(false);
    const [canvasCount, setCanvasCount] = useState(0);
    const [workerReady, setWorkerReady] = useState(false);
    const [webView, setWebView] = useState(androidWebView);
    const [elapsed, setElapsed] = useState<number>();
    const [error, setError] = useState('');

    function release(pdfViewer = viewer.current) {
        pauseGobbo();
        ++revision.current;
        reading.current?.abort();
        reading.current = undefined;
        annotationRead.current?.abort();
        identity.current = undefined;
        const load = current.current;
        current.current = undefined;
        // PDFViewer supports null at runtime to detach and cancel the previous document.
        if (pdfViewer) pdfViewer.setDocument(null as unknown as Parameters<PDFViewer['setDocument']>[0]);
        if (load) {
            releasePending.current = releasePending.current.then(async () => {
                try {
                    let timeout: ReturnType<typeof setTimeout> | undefined;
                    try {
                        await Promise.race([
                            load.task?.destroy(),
                            new Promise<void>(resolve => { timeout = setTimeout(resolve, 1500); }),
                        ]);
                    } finally {
                        clearTimeout(timeout);
                    }
                } catch (reason) {
                    console.warn('Rilascio documento PDF', reason);
                } finally {
                    load.pdfWorker?.destroy();
                    load.worker.terminate();
                }
            });
        }
        return releasePending.current;
    }

    useEffect(() => {
        const container = viewport.current!;
        const eventBus = new EventBus();
        const abort = new AbortController();
        const pdfViewer = new PDFViewer({
            container, viewer: pages.current!, eventBus, abortSignal: abort.signal,
            removePageBorders: true, textLayerMode: 0, annotationMode: AnnotationMode.DISABLE,
            annotationEditorMode: AnnotationEditorType.DISABLE,
            maxCanvasPixels: 5_242_880,
        } as ConstructorParameters<typeof PDFViewer>[0]);
        viewer.current = pdfViewer;
        let widest = 0;
        const measurePage = (index: number) => {
            const view = pdfViewer.getPageView(index);
            if (view?.pdfPage) widest = Math.max(widest, view.width / view.scale);
        };
        applyFit.current = () => {
            if (!fit.current || !widest || !container.clientWidth) return;
            const next = container.clientWidth / widest;
            if (Math.abs(next - pdfViewer.currentScale) > 0.001) {
                markGobboGeometry();
                pdfViewer.currentScale = next;
            }
        };
        let firstRender = true;
        eventBus.on('pagesinit', () => {
            firstRender = true;
            widest = 0;
            measurePage(0);
            applyFit.current();
            setReady(true);
        }, { signal: abort.signal });
        eventBus.on('pagesloaded', () => {
            for (let i = 0; i < pdfViewer.pagesCount; i++) measurePage(i);
            applyFit.current();
        }, { signal: abort.signal });
        eventBus.on('pagechanging', ({ pageNumber }: { pageNumber: number }) => setPage(pageNumber), { signal: abort.signal });
        eventBus.on('pagerendered', ({ pageNumber, error: renderError, cssTransform }: {
            pageNumber: number; error?: unknown; cssTransform?: boolean;
        }) => {
            if (renderError) {
                setError('Errore di rendering alla pagina ' + pageNumber + '.');
                console.error('PDF.js pagina', pageNumber, renderError);
            } else if (firstRender && !cssTransform) {
                firstRender = false;
                setElapsed(Math.round(performance.now() - started.current));
            }
            measurePage(pageNumber - 1);
            applyFit.current();
        }, { signal: abort.signal });
        const resize = new ResizeObserver(() => applyFit.current());
        resize.observe(container);

        let gesture: Pinch | undefined;
        let sample: ReturnType<typeof pinchSample> | undefined;
        let frame = 0;
        function applyPinch() {
            if (!gesture || !sample || !pdfViewer.pdfDocument) return;
            const target = Math.min(5, Math.max(0.25, gesture.scale * sample.distance / gesture.distance));
            markGobboGeometry();
            pdfViewer.updateScale({ scaleFactor: target / pdfViewer.currentScale, drawingDelay: 150,
                origin: [gesture.x, gesture.y] });
            const anchor = gesture.anchor;
            if (anchor?.page.isConnected) {
                const rect = anchor.page.getBoundingClientRect();
                container.scrollLeft += rect.left + rect.width * anchor.x - sample.x;
                container.scrollTop += rect.top + rect.height * anchor.y - sample.y;
            } else {
                container.scrollLeft += gesture.x - sample.x;
                container.scrollTop += gesture.y - sample.y;
            }
            gesture.x = sample.x;
            gesture.y = sample.y;
        }
        function touch(event: TouchEvent) {
            if (event.touches.length !== 2 || !pdfViewer.pdfDocument || !pdfViewer.currentScale) return;
            if (event.cancelable) event.preventDefault();
            sample = pinchSample(event.touches);
            if (!gesture) {
                if (sample.distance < 1) return;
                detachGobbo();
                fit.current = false;
                const hit = document.elementFromPoint(sample.x, sample.y)?.closest('.page');
                const page = hit ?? pdfViewer.getPageView(pdfViewer.currentPageNumber - 1)?.div;
                const rect = page?.getBoundingClientRect();
                const anchor = page && rect?.width && rect.height
                    ? { page, x: (sample.x - rect.left) / rect.width, y: (sample.y - rect.top) / rect.height }
                    : undefined;
                gesture = { ...sample, scale: pdfViewer.currentScale, anchor };
                return;
            }
            if (!frame) frame = requestAnimationFrame(() => { frame = 0; applyPinch(); });
        }
        function end() {
            cancelAnimationFrame(frame);
            frame = 0;
            applyPinch();
            gesture = undefined;
            sample = undefined;
        }
        container.addEventListener('touchstart', touch, { passive: false, signal: abort.signal });
        container.addEventListener('touchmove', touch, { passive: false, signal: abort.signal });
        container.addEventListener('touchend', end, { signal: abort.signal });
        container.addEventListener('touchcancel', end, { signal: abort.signal });

        return () => {
            abort.abort();
            resize.disconnect();
            cancelAnimationFrame(frame);
            void release(pdfViewer);
            viewer.current = null;
        };
    }, []);

    useEffect(() => {
        if (!diagnostics) return;
        let active = true;
        void androidPdf.webViewVersion().then(({ provider, version }) => {
            if (active && version) setWebView([provider, version].filter(Boolean).join(' '));
        }).catch(reason => console.warn('Versione WebView Android', reason));
        const root = pages.current!;
        const measure = () => setCanvasCount(root.querySelectorAll('canvas').length);
        const observer = new MutationObserver(measure);
        observer.observe(root, { subtree: true, childList: true });
        measure();
        return () => { active = false; observer.disconnect(); };
    }, [diagnostics]);

    const readPostItPage = useCallback((number: number) => {
        const view = viewer.current?.getPageView(number - 1);
        if (!view?.pdfPage) return;
        return { element: view.div as HTMLElement, size: view.pdfPage.getViewport({ scale: 1 }) };
    }, []);

    const preparePage = useCallback(async (number: number) => {
        const pdfViewer = viewer.current;
        const view = pdfViewer?.getPageView(number - 1);
        const document = pdfViewer?.pdfDocument;
        if (!view || view.pdfPage || !document) return;
        const page = await document.getPage(number);
        if (pdfViewer.pdfDocument === document && !view.pdfPage) view.setPdfPage(page);
    }, []);

    async function readAnnotations(uri: string, id: number) {
        const document = identity.current;
        if (id !== revision.current || !document) return;
        annotationRead.current?.abort();
        const abort = new AbortController();
        annotationRead.current = abort;
        const isCurrent = () => id === revision.current && !abort.signal.aborted;
        setAnnotationStatus('Verifica delle annotazioni…');
        try {
            const parsed = parsePdfAnnotationSidecar(await readAnnotationText(uri, abort.signal));
            if (!isCurrent()) return;
            if (parsed.status !== 'valid') {
                setAnnotationStatus(parsed.status === 'blocked'
                    ? 'Versione del JSON delle annotazioni non supportata.'
                    : 'JSON delle annotazioni non valido.');
                return;
            }
            const sha256 = await document.hash;
            if (!isCurrent()) return;
            if (!sha256) {
                setAnnotationStatus('Impossibile verificare lo SHA-256 del PDF.');
            } else if (!matches(parsed.data, { pages: document.pages, sha256 })) {
                setAnnotationStatus('Il JSON delle annotazioni appartiene a un altro PDF.');
            } else {
                postIts.current?.reset(parsed.data);
                setAnnotationStatus('');
            }
        } catch (reason) {
            if (isCurrent()) setAnnotationStatus(reason instanceof Error ? reason.message : 'Annotazioni non leggibili.');
        } finally {
            if (annotationRead.current === abort) annotationRead.current = undefined;
        }
    }

    async function findAnnotations(uri: string, id: number) {
        setAnnotationStatus('Ricerca delle annotazioni…');
        try {
            const result = await androidPdf.findAnnotations({ uri });
            if (id !== revision.current || annotationRead.current) return;
            if (result.status === 'found' && result.uri) {
                await readAnnotations(result.uri, id);
            } else {
                setAnnotationStatus(result.status === 'missing'
                    ? 'JSON delle annotazioni assente dalla cartella del PDF.'
                    : 'Cartella del PDF non accessibile. Seleziona il JSON delle annotazioni.');
            }
        } catch {
            if (id === revision.current && !annotationRead.current) {
                setAnnotationStatus('Ricerca automatica non disponibile. Seleziona il JSON delle annotazioni.');
            }
        }
    }

    async function selectAnnotations() {
        if (selecting.current) return;
        selecting.current = true;
        const id = revision.current;
        try {
            const { uri } = await androidPdf.selectAnnotations();
            if (uri) await readAnnotations(uri, id);
        } catch {
            if (id === revision.current) setAnnotationStatus('Impossibile aprire il selettore delle annotazioni.');
        } finally {
            selecting.current = false;
        }
    }

    function close() {
        const done = release();
        const id = revision.current;
        postIts.current?.reset();
        setShowAnnotations(true);
        setAnnotationStatus('');
        setName('');
        setReady(false);
        setPage(1);
        setCount(0);
        setGrid(false);
        setElapsed(undefined);
        setError('');
        setWorkerReady(false);
        return done.then(() => {
            if (revision.current === id) console.info('PDF Android chiuso', {
                canvas: pages.current?.querySelectorAll('canvas').length ?? 0,
                workerAttivo: Boolean(current.current),
            });
        });
    }

    async function selectPdf() {
        if (selecting.current) return;
        selecting.current = true;
        try {
            const { uri, name } = await androidPdf.selectPdf();
            if (uri) await open(uri, name ?? 'Copione.pdf');
        } catch (reason) {
            console.error('Selezione PDF Android', reason);
            setError('Impossibile aprire il selettore dei PDF.');
        } finally {
            selecting.current = false;
        }
    }

    async function open(uri: string, fileName: string, annotationsUri?: string) {
        const done = close();
        const id = revision.current;
        setName(fileName);
        fit.current = true;
        started.current = performance.now();

        try {
            await done;
            if (id !== revision.current) return;
            const abort = new AbortController();
            reading.current = abort;
            const response = await fetch(Capacitor.convertFileSrc(uri), { signal: abort.signal });
            if (!response.ok) throw new Error('Il file selezionato non è leggibile.');
            const buffer = await response.arrayBuffer();
            if (id !== revision.current) return;
            reading.current = undefined;
            // Web Crypto copies the input when called, before PDF.js transfers the buffer to its worker.
            const hash = window.crypto.subtle?.digest('SHA-256', buffer)
                .then(value => Array.from(new Uint8Array(value), byte => byte.toString(16).padStart(2, '0')).join(''))
                .catch(reason => { console.warn('SHA-256 PDF', reason); return undefined; }) ?? Promise.resolve(undefined);
            const port = new Worker(workerUrl, { type: 'module', name: 'atz-pdf-android' });
            const load: DocumentLoad = { worker: port };
            current.current = load;
            const worker: PDFWorker = load.pdfWorker = PDFWorker.fromPort({ port });
            const failWorker = (reason: unknown) => {
                if (id !== revision.current || current.current !== load) return;
                console.error('Worker PDF.js', reason);
                void close();
                setError('Impossibile utilizzare il worker PDF.js.');
            };
            port.addEventListener('error', failWorker);
            port.addEventListener('messageerror', failWorker);
            load.task = getDocument({
                data: new Uint8Array(buffer), worker, isEvalSupported: false, enableXfa: false,
                cMapUrl: new URL('cmaps/', pdfAssets).href, cMapPacked: true,
                standardFontDataUrl: new URL('standard_fonts/', pdfAssets).href,
                useWorkerFetch: false, useSystemFonts: false,
            });
            const document = await load.task.promise;
            if (id !== revision.current) return;
            setWorkerReady(true);
            setCount(document.numPages);
            identity.current = { pages: document.numPages, hash };
            viewer.current?.setDocument(document);
            if (remote) {
                if (annotationsUri) void readAnnotations(annotationsUri, id);
                else setAnnotationStatus('Annotazioni non disponibili per questo copione.');
            } else {
                void findAnnotations(uri, id);
            }
        } catch (reason) {
            if (id !== revision.current) return;
            console.error('Apertura PDF Android', reason);
            void close();
            setError('Impossibile aprire il PDF. ' + (reason instanceof Error ? reason.message : String(reason)));
        }
    }

    const remoteUri = remoteDocument?.uri;
    const remoteName = remoteDocument?.name;
    const remoteAnnotationsUri = remoteDocument?.annotationsUri;
    useEffect(() => {
        if (!remote) return;
        if (remoteUri && remoteName) void open(remoteUri, remoteName, remoteAnnotationsUri);
        else void close();
    }, [remote, remoteUri, remoteName, remoteAnnotationsUri]);

    const theme = night ? 'night' : brightness < 100 ? 'dimmed' : 'light';
    return <main className={'android-pdf flex flex-col' + (remote ? ' android-remote-script' : '')} data-pdf-theme={theme}
        style={{ '--pdf-brightness': brightness / 100 } as CSSProperties}>
        <svg width="0" height="0" className="absolute pointer-events-none" aria-hidden="true">
            <defs><filter id="pdf-night-contrast-4" colorInterpolationFilters="sRGB">
                <feComponentTransfer>
                    <feFuncR type="linear" slope={255 / 237} intercept={-18 / 237} />
                    <feFuncG type="linear" slope={255 / 237} intercept={-18 / 237} />
                    <feFuncB type="linear" slope={255 / 237} intercept={-18 / 237} />
                </feComponentTransfer>
                <feComponentTransfer>
                    <feFuncR type="gamma" amplitude={237 / 255} exponent={0.6} offset={18 / 255} />
                    <feFuncG type="gamma" amplitude={237 / 255} exponent={0.6} offset={18 / 255} />
                    <feFuncB type="gamma" amplitude={237 / 255} exponent={0.6} offset={18 / 255} />
                </feComponentTransfer>
            </filter></defs>
        </svg>
        <header className="flex shrink-0 items-center gap-1 p-1">
            {!remote && <button type="button" className={buttonClass} aria-label="Apri PDF" title="Apri PDF" onClick={() => void selectPdf()}><FolderOpen /></button>}
            <button type="button" className={buttonClass} aria-label={night ? 'Passa a Chiaro' : 'Passa a Notturno'}
                onClick={() => { setNight(!night); setBrightnessOpen(false); }}>{night ? <Moon /> : <Sun />}</button>
            {!night && <button type="button" className={buttonClass} aria-label="Luminosità" aria-expanded={brightnessOpen}
                onClick={() => setBrightnessOpen(!brightnessOpen)}>{brightness}%</button>}
            <div className="flex shrink-0 items-center gap-1" role="group" aria-label="Gobbo">
                <button type="button" className={buttonClass + (gobbo.mode !== 'paused' ? ' bg-emerald-800' : '')}
                    aria-pressed={gobbo.mode !== 'paused'} disabled={!ready}
                    aria-label={gobbo.mode === 'paused' ? 'Avvia Gobbo' : 'Pausa Gobbo'}
                    onClick={gobbo.mode === 'paused' ? gobbo.play : gobbo.pause}>
                    {gobbo.mode === 'paused' ? <Play size={18} /> : <Pause size={18} />}
                </button>
                <button type="button" className={buttonClass} disabled={!ready || gobbo.speed <= minGobboSpeed}
                    aria-label="Diminuisci velocità Gobbo" onClick={() => gobbo.updateSpeed(gobbo.speed - 0.1)}><Minus size={18} /></button>
                <span className="w-11 text-center tabular-nums">{gobbo.speed.toLocaleString('it-IT', { minimumFractionDigits: 1 })}×</span>
                <button type="button" className={buttonClass} disabled={!ready || gobbo.speed >= maxGobboSpeed}
                    aria-label="Aumenta velocità Gobbo" onClick={() => gobbo.updateSpeed(gobbo.speed + 0.1)}><Plus size={18} /></button>
                {gobbo.mode === 'deviated' && <>
                    <button type="button" className={buttonClass} style={{ backgroundColor: '#237D46', borderColor: '#4ADE80' }}
                        aria-label="Centra Gobbo" onClick={gobbo.center}><Crosshair size={18} /></button>
                    <button type="button" className={buttonClass} aria-label="Riallinea Gobbo" onClick={gobbo.realign}><Anchor size={18} /></button>
                </>}
            </div>
            <button type="button" className={buttonClass} aria-label="Adatta alla larghezza" title="Adatta alla larghezza" disabled={!ready}
                onClick={() => { detachGobbo(); fit.current = true; applyFit.current(); }}><Maximize /></button>
            <span className="shrink-0 px-1 tabular-nums">Pag. {ready ? page : '–'}/{count || '–'}</span>
            <button type="button" ref={goto} className={buttonClass} disabled={!ready}
                aria-expanded={grid} onClick={() => setGrid(!grid)}>Goto</button>
            <button type="button" className={buttonClass} aria-label="Annotazioni visibili" aria-pressed={showAnnotations}
                title={showAnnotations ? 'Nascondi annotazioni' : 'Mostra annotazioni'} disabled={!ready}
                onClick={() => setShowAnnotations(value => !value)}>{showAnnotations ? <Eye /> : <EyeOff />}</button>
            {!remote && <button type="button" className={buttonClass} aria-label="Apri JSON annotazioni" title="Apri JSON annotazioni"
                disabled={!ready} onClick={() => void selectAnnotations()}><FileJson /></button>}
            <PdfPostIts ref={postIts} readOnly visible={showAnnotations} listVisible={active} ready={ready} viewport={viewport} overlayRoot={documentArea}
                readPage={readPostItPage} preparePage={preparePage} buttonClass={buttonClass}
                onChanged={ignore} onNavigate={gobbo.deviate} onEditingChange={ignore} />
            {!remote && <button type="button" className={buttonClass} aria-label="Diagnostica" aria-expanded={diagnostics} title="Diagnostica"
                onClick={() => setDiagnostics(!diagnostics)}><Activity /></button>}
            {(!remote || onCloseOffline) && <button type="button" className={buttonClass} aria-label="Chiudi PDF" title="Chiudi PDF" disabled={!name}
                onClick={onCloseOffline ?? (() => void close())}><X /></button>}
            {name && <span className="min-w-24 max-w-64 truncate px-1" title={name}>{name}</span>}
            {onSwitchToSfx && <button type="button" className={buttonClass + ' sticky right-0 ml-auto bg-slate-900 text-xs font-bold'}
                onClick={() => { detachGobbo(); onSwitchToSfx(); }}>SFX</button>}
        </header>
        <div className="relative min-h-0 grow"><div ref={viewport} className="android-pdf-scroll absolute inset-0">
            <div ref={documentArea} className="android-pdf-document"><div ref={pages} className="pdfViewer" /></div>
        </div>
        </div>
        {brightnessOpen && !night && <label className="absolute left-24 top-14 z-10 rounded bg-slate-800 p-3 text-white">
            Luminosità {brightness}% <input className="block" type="range" min="30" max="100" step="5"
                value={brightness} onChange={event => setBrightness(Number(event.target.value))} />
        </label>}
        {annotationStatus && ready && <p role="status" className="pointer-events-none absolute bottom-1 left-1 max-w-[65%] rounded bg-slate-900 px-2 py-1 text-sm text-white">
            {annotationStatus}
        </p>}
        {diagnostics && <aside aria-label="Diagnostica PDF" aria-live="polite"
            className="absolute bottom-1 right-1 z-10 rounded bg-slate-900 p-2 text-sm text-white">
            <div>WebView {webView}</div>
            <div>Worker PDF.js 4.10.38: {workerReady ? 'attivo' : 'inattivo'}</div>
            <div>Prima pagina: {elapsed === undefined ? '–' : elapsed + ' ms'}</div>
            <div>Canvas attivi: {canvasCount}</div>
            {error && <div>{error}</div>}
        </aside>}
        {(!ready || error) && <p role={error ? 'alert' : 'status'}
            className="pointer-events-none absolute inset-x-0 top-16 mx-auto w-fit max-w-full rounded bg-slate-900 px-4 py-2 text-white">
            {error || (name ? 'Apertura PDF…' : (remote ? 'Scarica il copione dalla finestra Connessione remota, se associato alla scaletta.' : 'Apri un PDF locale con il pulsante cartella.'))}
        </p>}
        {active && grid && ready && <PdfPageGrid anchor={goto} page={page} count={count} onClose={() => setGrid(false)}
            onNavigate={number => {
                gobbo.deviate();
                viewer.current?.scrollPageIntoView({ pageNumber: number });
            }} />}
    </main>;
}
