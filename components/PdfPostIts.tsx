import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent, type RefObject } from 'react';
import { Link2, List, Pencil, StickyNote, Trash2, Unlink2 } from 'lucide-react';
import { createPortal } from 'react-dom';
import { centerPdfPostIt, closestVisiblePdfPage, movePdfPostIt, pdfPostItLinkStart, type PdfPageSize, type PdfPostIt, type PdfPostItCorner, type PdfPostItPoint } from '../utils/pdfPostIt';

import PdfPostItEditor, { PostItIcon, postItIconKeys } from './PdfPostItEditor';

import { defaultPdfPalettes, type PdfAnnotationData } from '../utils/pdfAnnotations';
import PdfPostItList from './PdfPostItList';
import { PdfHighlightLayer, usePdfHighlights } from './PdfHighlights';

type AnnotationSnapshot = Pick<PdfAnnotationData, 'postIts' | 'highlights'> &
    Pick<PdfAnnotationData['settings'], 'palettes' | 'highlightThickness'>;
export type PdfPostItControls = {
    hasDraft: () => boolean;
    reset: (data?: PdfAnnotationData) => void;
    snapshot: () => AnnotationSnapshot;
};
type PageView = { element: HTMLElement; size: PdfPageSize };
type Placement = { left: number; top: number; scale: number; width: number; height: number };
type Props = {
    ready: boolean;
    readOnly?: boolean;
    visible?: boolean;
    listVisible?: boolean;
    overlayRoot?: RefObject<HTMLDivElement>;
    viewport: RefObject<HTMLDivElement>;
    readPage: (page: number) => PageView | undefined;
    buttonClass: string;
    onChanged: () => void;
    onNavigate: () => void;
    onEditingChange: (editing: boolean) => void;
    preparePage: (page: number) => Promise<void>;
};
type Gesture = {
    pointer: number;
    original: PdfPostIt;
    size: PdfPageSize;
    scale: number;
    x: number;
    y: number;
    corner?: PdfPostItCorner;
    moved?: boolean;
};

type LinkDrag = { pointer: number; id: string; page: number; offset: PdfPostItPoint };

const initialSize = { width: 144, height: 96 };
const corners: PdfPostItCorner[] = ['nw', 'ne', 'sw', 'se'];

const PdfPostIts = forwardRef<PdfPostItControls, Props>(function PdfPostIts({ ready, readOnly = false, visible = true, listVisible = true, overlayRoot, viewport, readPage, buttonClass, onChanged, preparePage, onNavigate, onEditingChange }, ref) {
    const [showList, setShowList] = useState(false);
    const [revealed, setRevealed] = useState<string>();
    const revealTimer = useRef<number>();
    const [notes, setNotes] = useState<PdfPostIt[]>([]);
    const [editing, setEditing] = useState(false);
    const [selected, setSelected] = useState<string>();
    const [linking, setLinking] = useState(false);
    const [properties, setProperties] = useState<PdfPostIt>();
    const [layout, setLayout] = useState<Record<number, Placement>>({});
    const gesture = useRef<Gesture>();
    const linkDrag = useRef<LinkDrag>();
    const [draggedTarget, setDraggedTarget] = useState<PdfPostItPoint>();
    const highlights = usePdfHighlights(viewport, readPage, onChanged);
    const [backgroundPalette, setBackgroundPalette] = useState(defaultPdfPalettes.background);
    const [inkPalette, setInkPalette] = useState(defaultPdfPalettes.ink);
    const overlay = overlayRoot?.current ?? viewport.current;
    const selectedNote = notes.find(note => note.id === selected);
    const linkPage = editing && linking && selectedNote ? layout[selectedNote.page] : undefined;
    const target = draggedTarget ?? selectedNote?.linkTarget;
    const targetPlacement = selectedNote && layout[selectedNote.page];
    const canDragTarget = editing && !linking && selectedNote && targetPlacement && target
        && (draggedTarget || pdfPostItLinkStart(selectedNote));
    const annotationPages = new Set([...notes.map(note => note.page), ...highlights.strokes.map(stroke => stroke.page)]);
    if (highlights.draft) annotationPages.add(highlights.draft.page);
    const pageNumbers = [...annotationPages].join(',');

    useImperativeHandle(ref, () => ({
        hasDraft: () => properties !== undefined || highlights.draft !== undefined || gesture.current?.moved === true || linkDrag.current !== undefined,
        snapshot: () => ({
            postIts: notes.map(note => gesture.current?.original.id === note.id ? gesture.current.original : note),
            highlights: highlights.strokes,
            palettes: { background: backgroundPalette, ink: inkPalette, highlight: highlights.palette },
            highlightThickness: highlights.thickness,
        }),
        reset: data => {
            gesture.current = undefined;
            cancelLinkDrag();
            setNotes([]);
            highlights.reset();
            setBackgroundPalette(data?.settings.palettes.background ?? defaultPdfPalettes.background);
            setInkPalette(data?.settings.palettes.ink ?? defaultPdfPalettes.ink);
            if (data) {
                setNotes(data.postIts);
                highlights.restore(data.highlights, data.settings.palettes.highlight, data.settings.highlightThickness);
            }
            setShowList(false);
            window.clearTimeout(revealTimer.current);
            setRevealed(undefined);
            setEditing(false);
            setLinking(false);
            setSelected(undefined);
            setProperties(undefined);
        },
    }));

    useEffect(() => () => window.clearTimeout(revealTimer.current), []);

    useEffect(() => {
        if (!linking) return;
        function cancelLink(event: KeyboardEvent) {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            setLinking(false);
        }
        window.addEventListener('keydown', cancelLink);
        return () => window.removeEventListener('keydown', cancelLink);
    }, [linking]);

    useLayoutEffect(() => {
        if (!highlights.active) return;
        const container = viewport.current;
        container?.classList.add('pdf-highlight-drawing');
        return () => container?.classList.remove('pdf-highlight-drawing');
    }, [highlights.active, viewport]);

    useLayoutEffect(() => {
        const container = viewport.current;
        const root = container?.querySelector('.pdfViewer');
        if (!container || !root || !ready || !pageNumbers) {
            setLayout(previous => Object.keys(previous).length ? {} : previous);
            return;
        }
        let frame: number | undefined;
        function update() {
            if (!container) return;
            const viewportRect = container.getBoundingClientRect();
            const next: Record<number, Placement> = {};
            for (const page of pageNumbers.split(',').map(Number)) {
                const view = readPage(page);
                if (!view) continue;
                const rect = view.element.getBoundingClientRect();
                // Document pixels relative to the scroller, independent of the canvas lifecycle.
                next[page] = {
                    left: rect.left - viewportRect.left + container.scrollLeft,
                    top: rect.top - viewportRect.top + container.scrollTop,
                    scale: rect.width / view.size.width,
                    width: rect.width, height: rect.height,
                };
            }
            setLayout(previous => {
                if (Object.keys(previous).length === Object.keys(next).length && Object.entries(next).every(([page, p]) => {
                    const old = previous[Number(page)];
                    return old && Math.abs(old.left - p.left) < 0.01 && Math.abs(old.top - p.top) < 0.01 && old.scale === p.scale
                        && old.width === p.width && old.height === p.height;
                })) return previous;
                return next;
            });
        }
        const schedule = () => {
            if (frame !== undefined) return;
            frame = requestAnimationFrame(() => { frame = undefined; update(); });
        };
        const resize = new ResizeObserver(schedule);
        resize.observe(root);
        resize.observe(container);
        const mutation = new MutationObserver(schedule);
        mutation.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['style'] });
        update();
        return () => {
            if (frame !== undefined) cancelAnimationFrame(frame);
            resize.disconnect();
            mutation.disconnect();
        };
    }, [pageNumbers, ready, readPage, viewport]);

    function newPostIt() {
        highlights.stop();
        setLinking(false);
        setProperties({
            id: crypto.randomUUID(), page: 0, x: 0, y: 0, ...initialSize, title: '', runs: [], icons: [],
            background: backgroundPalette[0], opacity: 60, fontSize: 14,
        });
    }

    function placeInViewport(note: PdfPostIt) {
        const container = viewport.current;
        if (!container) return;
        const rect = container.getBoundingClientRect();
        const visible = { left: rect.left, top: rect.top, right: rect.left + container.clientWidth, bottom: rect.top + container.clientHeight };
        const pages = [];
        for (const element of container.querySelectorAll('.pdfViewer .page[data-page-number]')) {
            const pageRect = element.getBoundingClientRect();
            if (pageRect.top >= visible.bottom) break;
            if (pageRect.bottom > visible.top) pages.push({ number: Number(element.getAttribute('data-page-number')), rect: pageRect });
        }
        const target = closestVisiblePdfPage(visible, pages);
        if (!target) return;
        const page = readPage(target.page.number);
        if (!page) return;
        return centerPdfPostIt({ ...note, page: target.page.number }, page.size, target.page.rect, target.visible);
    }

    function startGesture(event: PointerEvent<HTMLElement>, note: PdfPostIt, corner?: PdfPostItCorner) {
        if (!editing || event.button !== 0 || gesture.current) return;
        const size = readPage(note.page)?.size;
        const scale = layout[note.page]?.scale;
        if (!size || !scale) return;
        event.stopPropagation();
        event.currentTarget.setPointerCapture(event.pointerId);
        setLinking(false);
        highlights.stop();
        setSelected(note.id);
        gesture.current = { pointer: event.pointerId, original: note, size, scale, x: event.clientX, y: event.clientY, corner };
    }

    function continueGesture(event: PointerEvent<HTMLElement>) {
        const drag = gesture.current;
        if (!drag || drag.pointer !== event.pointerId) return;
        const dx = event.clientX - drag.x;
        const dy = event.clientY - drag.y;
        if (!drag.moved && Math.hypot(dx, dy) < 2) return;
        drag.moved = true;
        const updated = movePdfPostIt(drag.original, drag.size, dx / drag.scale, dy / drag.scale, drag.corner);
        setNotes(previous => previous.map(note => note.id === updated.id ? updated : note));
    }

    function endGesture(event: PointerEvent<HTMLElement>) {
        if (gesture.current?.pointer !== event.pointerId) return;
        const moved = gesture.current.moved;
        gesture.current = undefined;
        if (moved) onChanged();
    }

    function pointOnPage(event: PointerEvent<HTMLDivElement>, page: number) {
        const view = readPage(page);
        if (!view) return;
        const rect = view.element.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        return {
            x: (event.clientX - rect.left) * view.size.width / rect.width,
            y: (event.clientY - rect.top) * view.size.height / rect.height,
        };
    }

    function startLinkDrag(event: PointerEvent<HTMLDivElement>) {
        if (event.button !== 0 || !selectedNote?.linkTarget || linkDrag.current) return;
        const point = pointOnPage(event, selectedNote.page);
        if (!point) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        linkDrag.current = {
            pointer: event.pointerId, id: selectedNote.id, page: selectedNote.page,
            offset: { x: selectedNote.linkTarget.x - point.x, y: selectedNote.linkTarget.y - point.y },
        };
        setDraggedTarget(selectedNote.linkTarget);
    }

    function linkDragPoint(event: PointerEvent<HTMLDivElement>, drag: LinkDrag) {
        const point = pointOnPage(event, drag.page);
        const page = readPage(drag.page)?.size;
        if (!point || !page) return;
        return {
            x: Math.max(0, Math.min(page.width, point.x + drag.offset.x)),
            y: Math.max(0, Math.min(page.height, point.y + drag.offset.y)),
        };
    }

    function continueLinkDrag(event: PointerEvent<HTMLDivElement>) {
        const drag = linkDrag.current;
        if (drag?.pointer !== event.pointerId) return;
        const point = linkDragPoint(event, drag);
        if (point) setDraggedTarget(point);
    }

    function cancelLinkDrag() {
        linkDrag.current = undefined;
        setDraggedTarget(undefined);
    }

    function endLinkDrag(event: PointerEvent<HTMLDivElement>) {
        const drag = linkDrag.current;
        if (drag?.pointer !== event.pointerId) return;
        const point = linkDragPoint(event, drag);
        if (point) updateLink(drag.id, point);
        cancelLinkDrag();
    }

    function updateLink(id: string, linkTarget: PdfPostIt['linkTarget']) {
        onChanged();
        setNotes(previous => previous.map(note => note.id === id ? { ...note, linkTarget } : note));
        setLinking(false);
    }

    function placeLink(event: MouseEvent<HTMLDivElement>) {
        if (!linkPage || !selectedNote) return;
        const rect = event.currentTarget.getBoundingClientRect();
        updateLink(selectedNote.id, {
            x: (event.clientX - rect.left) / linkPage.scale,
            y: (event.clientY - rect.top) / linkPage.scale,
        });
    }

    async function reveal(note: PdfPostIt) {
        onNavigate();
        await preparePage(note.page);
        const scroller = viewport.current;
        const page = readPage(note.page);
        if (!scroller || !page) return;
        const rect = page.element.getBoundingClientRect();
        const viewportRect = scroller.getBoundingClientRect();
        const scale = rect.width / page.size.width;
        scroller.scrollTo({
            left: scroller.scrollLeft + rect.left - viewportRect.left + (note.x + note.width / 2) * scale - scroller.clientWidth / 2,
            top: scroller.scrollTop + rect.top - viewportRect.top + (note.y + note.height / 2) * scale - scroller.clientHeight / 2,
        });
        window.clearTimeout(revealTimer.current);
        setRevealed(note.id);
        revealTimer.current = window.setTimeout(() => setRevealed(undefined), 1800);
    }

    function save(draft: PdfPostIt) {
        const note = draft.page ? draft : placeInViewport(draft);
        if (!note) return false;
        setNotes(previous => previous.some(item => item.id === note.id)
            ? previous.map(item => item.id === note.id ? note : item)
            : [...previous, note]);
        setSelected(note.id);
        setProperties(undefined);
        onChanged();
        return true;
    }

    return (
        <>
            <div className="pdf-toolbar-group" role="group" aria-label={readOnly ? "Elenco post-it" : "Elenco post-it e modalità Editing"}>
                <button type="button" className="pdf-toolbar-button" disabled={!ready || (readOnly && notes.length === 0)}
                    aria-label="Elenco post-it" title="Elenco post-it" aria-expanded={showList}
                    onClick={() => setShowList(!showList)}><List className="text-emerald-400" aria-hidden="true" /></button>
                {!readOnly && <button type="button" className="pdf-toolbar-button pdf-toolbar-editing" aria-pressed={editing} disabled={!ready}
                    aria-label="Editing" title={editing ? 'Disattiva Editing' : 'Attiva Editing'}
                    onClick={() => { cancelLinkDrag(); highlights.stop(); onEditingChange(!editing); setEditing(!editing); setSelected(undefined); setLinking(false); }}>
                    <Pencil aria-hidden="true" />
                </button>}
            </div>
            {/* Reserve the row width so entering Editing never shifts the active viewport. */}
            {!readOnly && <div className={editing ? 'pdf-toolbar-group' : 'pdf-toolbar-group invisible'}
                role="group" aria-label="Gestione post-it" aria-hidden={!editing}>
                <button type="button" className="pdf-toolbar-button" aria-label="Nuovo post-it" title="Nuovo post-it"
                    disabled={!editing} onClick={newPostIt}><StickyNote aria-hidden="true" /></button>
                <button type="button" className="pdf-toolbar-button" disabled={!editing || !selectedNote}
                    aria-pressed={linking} aria-label="Collega" title="Collega: indica un punto sulla pagina. Esc per annullare."
                    onClick={() => setLinking(!linking)}><Link2 aria-hidden="true" /></button>
                <button type="button" className="pdf-toolbar-button" disabled={!editing || !selectedNote?.linkTarget}
                    aria-label="Scollega" title="Scollega"
                    onClick={() => { if (selectedNote) updateLink(selectedNote.id, undefined); }}><Unlink2 aria-hidden="true" /></button>
                <button type="button" className="pdf-toolbar-button" disabled={!editing || !(selected || highlights.selected)}
                    aria-label={highlights.selected ? 'Elimina evidenziazione' : 'Elimina post-it'}
                    title={highlights.selected ? 'Elimina evidenziazione' : 'Elimina post-it'}
                    onClick={() => {
                        if (highlights.selected) highlights.removeSelected();
                        else {
                            setNotes(previous => previous.filter(note => note.id !== selected));
                            setSelected(undefined);
                            setLinking(false);
                            onChanged();
                        }
                    }}><Trash2 aria-hidden="true" /></button>
            </div>}
            {editing && <div className="pdf-toolbar-group" role="group" aria-label="Evidenziatore">
                {highlights.controls(() => { setSelected(undefined); setLinking(false); })}
            </div>}
            {listVisible && showList && <PdfPostItList notes={notes} onReveal={note => { void reveal(note).catch(console.error); }} onClose={() => setShowList(false)} />}
            {visible && overlay && (notes.length > 0 || highlights.strokes.length > 0 || highlights.draft) && createPortal(
                <div className="pdf-post-it-layer">
                    <PdfHighlightLayer strokes={highlights.strokes} draft={highlights.draft} layout={layout}
                        canSelect={editing && !highlights.active && !linking} canErase={editing && !linking}
                        selected={highlights.selected} onErase={highlights.removeStroke}
                        onSelect={id => { setSelected(undefined); highlights.setSelected(id); }} />
                    <svg aria-hidden="true" className="pdf-post-it-links">
                        {notes.map(note => {
                            const page = layout[note.page];
                            const target = note.id === selected ? draggedTarget ?? note.linkTarget : note.linkTarget;
                            const start = pdfPostItLinkStart({ ...note, linkTarget: target });
                            if (!page || !start || !target) return null;
                            return (
                                <g key={note.id} data-post-it-link={note.id} opacity={note.opacity / 100}
                                    transform={'translate(' + page.left + ' ' + page.top + ') scale(' + page.scale + ')'}>
                                    <line x1={start.x} y1={start.y} x2={target.x} y2={target.y}
                                        stroke={note.background} strokeWidth={1.2} />
                                    <circle cx={target.x} cy={target.y} r={2.5} fill={note.background} />
                                </g>
                            );
                        })}
                    </svg>
                    {notes.map(note => {
                        const page = layout[note.page];
                        if (!page) return null;
                        const active = editing && selected === note.id;
                        return (
                            <div key={note.id} className="pdf-post-it" data-post-it={note.id} data-post-it-page={note.page}
                                data-editable={editing} data-selected={active} data-revealed={revealed === note.id}
                                style={{ left: page.left + note.x * page.scale, top: page.top + note.y * page.scale,
                                    width: note.width * page.scale, height: note.height * page.scale,
                                    color: '#111827', fontSize: note.fontSize * page.scale }}
                                onPointerDown={event => startGesture(event, note)} onPointerMove={continueGesture}
                                onPointerUp={endGesture} onPointerCancel={endGesture} onLostPointerCapture={endGesture}
                                onDoubleClick={() => { if (editing) { highlights.stop(); setLinking(false); setProperties(note); } }}>
                                <div className="pdf-post-it-background" style={{ backgroundColor: note.background, opacity: note.opacity / 100 }} />
                                <div className="pdf-post-it-text">
                                    {note.icons.length > 0 && (
                                        <div className="pdf-post-it-icons" style={{ fontSize: Math.min(note.width / initialSize.width, note.height / initialSize.height) + 'em' }}>
                                            {postItIconKeys.filter(icon => note.icons.includes(icon)).map(icon => (
                                                <span key={icon} className="pdf-post-it-icon-frame"><PostItIcon icon={icon} /></span>
                                            ))}
                                        </div>
                                    )}
                                    {note.runs.map((run, index) => (
                                        <span key={index} style={{ color: run.color, fontWeight: run.bold ? 'bold' : undefined,
                                            fontStyle: run.italic ? 'italic' : undefined }}>{run.text}</span>
                                    ))}
                                </div>
                                {active && corners.map(corner => (
                                    <div key={corner} className="pdf-post-it-handle" data-corner={corner}
                                        onPointerDown={event => startGesture(event, note, corner)} />
                                ))}
                            </div>
                        );
                    })}
                    {canDragTarget && <div className="pdf-post-it-link-handle"
                        style={{ left: targetPlacement.left + target.x * targetPlacement.scale,
                            top: targetPlacement.top + target.y * targetPlacement.scale }}
                        onPointerDown={startLinkDrag} onPointerMove={continueLinkDrag} onPointerUp={endLinkDrag}
                        onPointerCancel={cancelLinkDrag} onLostPointerCapture={cancelLinkDrag}
                        title="Trascina per spostare il punto di collegamento" />}
                    {linkPage && <div className="pdf-post-it-link-target"
                        style={{ left: linkPage.left, top: linkPage.top, width: linkPage.width, height: linkPage.height }}
                        onClick={placeLink} />}
                </div>,
                overlay,
            )}
            {editing && properties && <PdfPostItEditor key={properties.id} note={properties} buttonClass={buttonClass}
                backgroundPalette={backgroundPalette} inkPalette={inkPalette}
                onBackgroundPalette={palette => { setBackgroundPalette(palette); onChanged(); }}
                onInkPalette={palette => { setInkPalette(palette); onChanged(); }}
                onSave={save} onClose={() => setProperties(undefined)} />}
        </>
    );
});

export default PdfPostIts;
