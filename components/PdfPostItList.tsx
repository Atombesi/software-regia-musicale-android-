import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { List, X } from 'lucide-react';
import { createPortal } from 'react-dom';
import { groupPdfPostIts, pdfPostItLabel, type PdfPostIt } from '../utils/pdfPostIt';
import { PostItIcon, postItIconKeys } from './PdfPostItEditor';

const margin = 8;
const width = 256;
type Position = { x: number; y: number };

export default function PdfPostItList({ notes, onReveal, onClose }: {
    notes: PdfPostIt[]; onReveal: (note: PdfPostIt) => void; onClose: () => void;
}) {
    const [position, setPosition] = useState<Position>(() => ({ x: window.innerWidth - width - margin, y: 100 }));
    const panel = useRef<HTMLElement>(null);
    const drag = useRef<{ pointer: number; offset: Position }>();
    const pages = groupPdfPostIts(notes);

    function fit(position: Position) {
        const rect = panel.current?.getBoundingClientRect();
        return {
            x: Math.max(margin, Math.min(window.innerWidth - (rect?.width ?? width) - margin, position.x)),
            y: Math.max(margin, Math.min(window.innerHeight - (rect?.height ?? 0) - margin, position.y)),
        };
    }

    useLayoutEffect(() => {
        const element = panel.current;
        if (!element) return;
        const resize = new ResizeObserver(() => setPosition(previous => {
            const next = fit(previous);
            return next.x === previous.x && next.y === previous.y ? previous : next;
        }));
        resize.observe(element);
        resize.observe(document.documentElement);
        return () => resize.disconnect();
    }, []);

    function startDrag(event: PointerEvent<HTMLDivElement>) {
        if (event.button !== 0 || drag.current) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { pointer: event.pointerId, offset: { x: event.clientX - position.x, y: event.clientY - position.y } };
    }

    function moveDrag(event: PointerEvent<HTMLDivElement>) {
        if (drag.current?.pointer !== event.pointerId) return;
        const { offset } = drag.current;
        setPosition(fit({ x: event.clientX - offset.x, y: event.clientY - offset.y }));
    }

    function stopDrag(event: PointerEvent<HTMLDivElement>) {
        if (drag.current?.pointer === event.pointerId) drag.current = undefined;
    }

    return createPortal(
        <aside ref={panel} aria-label="Elenco post-it" className="fixed z-50 flex max-h-[min(60vh,calc(100vh-16px))] flex-col overflow-hidden rounded border border-slate-600 bg-slate-800 text-slate-100 shadow-xl"
            style={{ left: position.x, top: position.y, width: 'min(16rem, calc(100vw - 16px))' }}>
            <div className="flex shrink-0 cursor-move touch-none select-none items-center justify-between gap-2 border-b border-slate-600 bg-slate-700 px-2 py-1 text-xs font-bold"
                onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={stopDrag}
                onPointerCancel={stopDrag} onLostPointerCapture={stopDrag}>
                <span className="pointer-events-none flex items-center gap-2"><List size={14} className="text-emerald-400" aria-hidden="true" />Post-it ({notes.length})</span>
                <button type="button" aria-label="Chiudi elenco post-it" className="rounded p-1 text-slate-300 hover:bg-slate-600 hover:text-white"
                    onPointerDown={event => event.stopPropagation()} onClick={onClose}><X size={14} aria-hidden="true" /></button>
            </div>
            <div className="min-h-0 overflow-y-auto overscroll-contain p-2 text-xs">
                {!notes.length && <p className="text-slate-300">Nessun post-it</p>}
                {[...pages].map(([page, entries]) => (
                    <section key={page} className="mb-2 last:mb-0">
                        <h3 className="mb-1 border-b border-slate-600 pb-1 font-bold text-slate-300">Pagina {page}</h3>
                        <ul className="space-y-1">
                            {entries.map(note => {
                                const label = pdfPostItLabel(note);
                                return (
                                    <li key={note.id}>
                                        <button type="button" title={label} onClick={() => onReveal(note)}
                                            className="flex w-full items-center gap-1.5 rounded border border-slate-700 bg-slate-900 p-1.5 text-left hover:bg-slate-700">
                                            {postItIconKeys.filter(icon => note.icons.includes(icon)).map(icon => <PostItIcon key={icon} icon={icon} />)}
                                            <span className="min-w-0 truncate">{label}</span>
                                        </button>
                                    </li>
                                );
                            })}
                        </ul>
                    </section>
                ))}
            </div>
        </aside>,
        document.body,
    );
}
