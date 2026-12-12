import { useEffect, useRef, useState, type RefObject } from 'react';
import { Highlighter } from 'lucide-react';
import { finishPdfHighlight, pdfHighlightPoint, type PdfHighlight, type PdfHighlightPage } from '../utils/pdfHighlight';

import { defaultPdfPalettes } from '../utils/pdfAnnotations';

const colors = [
    { label: 'Giallo', color: '#facc15' }, { label: 'Verde', color: '#4ade80' },
    { label: 'Azzurro', color: '#38bdf8' }, { label: 'Rosa', color: '#f472b6' },
];
type ReadPage = (page: number) => PdfHighlightPage | undefined;
type Drawing = { pointer: number; stroke: PdfHighlight };

export function usePdfHighlights(viewport: RefObject<HTMLDivElement>, readPage: ReadPage, onChanged: () => void) {
    const [strokes, setStrokes] = useState<PdfHighlight[]>([]);
    const [draft, setDraft] = useState<PdfHighlight>();
    const [active, setActive] = useState(false);
    const [selected, setSelected] = useState<string>();
    const [palette, setPalette] = useState(defaultPdfPalettes.highlight);
    const [chosenColor, setChosenColor] = useState(0);
    const [thickness, setThickness] = useState(12);
    const drawing = useRef<Drawing>();
    const input = useRef<HTMLInputElement>(null);
    const pickerIndex = useRef(0);

    function selectColor(index: number, color = palette[index]) {
        setChosenColor(index);
        if (selected) {
            setStrokes(previous => previous.map(stroke => stroke.id === selected ? { ...stroke, color } : stroke));
            onChanged();
        }
    }

    function stop() {
        setActive(false);
        setSelected(undefined);
    }

    useEffect(() => {
        const container = viewport.current;
        if (!container || !active) return;

        function begin(event: PointerEvent) {
            if (!container || drawing.current || event.button !== 0 || !(event.target instanceof Element)) return;
            const element = event.target.closest('.pdfViewer .page[data-page-number]');
            const highlight = event.target.closest('.pdf-highlight-hit')?.closest('[data-highlight-page]');
            if (!element && !highlight) return;
            const page = Number(element?.getAttribute('data-page-number') ?? highlight?.getAttribute('data-highlight-page'));
            const view = readPage(page);
            if (!view) return;
            const start = pdfHighlightPoint(view, event.clientX, event.clientY);
            if (!start) return;
            event.preventDefault();
            container.setPointerCapture(event.pointerId);
            const stroke = {
                id: crypto.randomUUID(), page, start, end: start,
                color: palette[chosenColor], thickness, opacity: 0.4,
            };
            drawing.current = { pointer: event.pointerId, stroke };
            setDraft(stroke);
        }

        function extend(event: PointerEvent) {
            const gesture = drawing.current;
            if (gesture?.pointer !== event.pointerId) return;
            const view = readPage(gesture.stroke.page);
            const point = view && pdfHighlightPoint(view, event.clientX, event.clientY);
            if (point) return finishPdfHighlight(gesture.stroke, point.x);
        }

        function move(event: PointerEvent) {
            const stroke = extend(event);
            if (stroke) setDraft(stroke);
        }

        function finish(event: PointerEvent) {
            if (drawing.current?.pointer !== event.pointerId) return;
            const stroke = extend(event);
            if (stroke && Math.abs(stroke.end.x - stroke.start.x) >= 1) {
                setStrokes(previous => [...previous, stroke]);
                onChanged();
            }
            cancel();
        }

        function cancel() {
            const gesture = drawing.current;
            drawing.current = undefined;
            if (gesture && container?.hasPointerCapture(gesture.pointer)) container.releasePointerCapture(gesture.pointer);
            setDraft(undefined);
        }

        function escape(event: KeyboardEvent) {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            stop();
        }

        container.addEventListener('pointerdown', begin);
        container.addEventListener('pointermove', move);
        container.addEventListener('pointerup', finish);
        container.addEventListener('pointercancel', cancel);
        container.addEventListener('lostpointercapture', cancel);
        window.addEventListener('keydown', escape);
        return () => {
            container.removeEventListener('pointerdown', begin);
            container.removeEventListener('pointermove', move);
            container.removeEventListener('pointerup', finish);
            container.removeEventListener('pointercancel', cancel);
            container.removeEventListener('lostpointercapture', cancel);
            window.removeEventListener('keydown', escape);
            cancel();
        };
    }, [active, chosenColor, onChanged, palette, readPage, thickness, viewport]);

    function removeStroke(id: string) {
        setStrokes(previous => previous.filter(stroke => stroke.id !== id));
        setSelected(previous => previous === id ? undefined : previous);
        onChanged();
    }

    return {
        strokes, draft, active, selected, setSelected, stop, removeStroke, palette, thickness,
        restore(items: PdfHighlight[], restoredPalette: string[], restoredThickness: number) {
            setStrokes(items);
            setPalette(restoredPalette);
            setThickness(restoredThickness);
        },
        reset() {
            stop();
            setStrokes([]);
            setPalette(defaultPdfPalettes.highlight);
            setChosenColor(0);
            setThickness(12);
        },
        removeSelected() {
            if (selected) removeStroke(selected);
        },
        controls(onActivate: () => void) {
            return (
                <>
                    <button type="button" className="pdf-toolbar-button" aria-label="Evidenziatore" title="Evidenziatore (Esc per uscire)"
                        aria-pressed={active} onClick={() => {
                            if (active) stop();
                            else {
                                onActivate();
                                setSelected(undefined);
                                setActive(true);
                            }
                        }}><Highlighter aria-hidden="true" /></button>
                    {(active || selected) && <>
                        {colors.map(({ label }, index) => (
                            <button key={label} type="button" className="pdf-toolbar-button pdf-highlight-color"
                                aria-label={'Evidenziatore ' + label} title={label + ' (doppio clic per personalizzare)'}
                                aria-pressed={active ? index === chosenColor : strokes.find(stroke => stroke.id === selected)?.color === palette[index]}
                                onClick={() => selectColor(index)}
                                onDoubleClick={() => {
                                    if (!input.current) return;
                                    pickerIndex.current = index;
                                    input.current.value = palette[index];
                                    input.current.showPicker();
                                }}>
                                <span style={{ backgroundColor: palette[index] }} />
                            </button>
                        ))}
                        <input ref={input} type="color" tabIndex={-1} aria-hidden="true"
                            className="pointer-events-none absolute h-px w-px opacity-0"
                            onChange={event => {
                                const index = pickerIndex.current;
                                const color = event.currentTarget.value;
                                setPalette(previous => previous.map((item, slot) => slot === index ? color : item));
                                selectColor(index, color);
                                onChanged();
                            }} />
                        {active && <input className="w-16 accent-emerald-400" type="range" min={6} max={28} step={1} value={thickness}
                            title={'Spessore evidenziatore: ' + thickness} aria-label="Spessore evidenziatore"
                            onChange={event => { setThickness(event.currentTarget.valueAsNumber); onChanged(); }} />}
                    </>}
                </>
            );
        },
    };
}

type Placement = { left: number; top: number; scale: number };

export function PdfHighlightLayer({ strokes, draft, layout, canSelect, canErase, selected, onSelect, onErase }: {
    strokes: PdfHighlight[]; draft?: PdfHighlight; layout: Record<number, Placement>;
    canSelect: boolean; canErase: boolean; selected?: string; onSelect: (id: string) => void; onErase: (id: string) => void;
}) {
    return (
        <svg aria-hidden="true" className="pdf-post-it-links pdf-highlight-layer">
            {(draft ? [...strokes, draft] : strokes).map(stroke => {
                const placement = layout[stroke.page];
                if (!placement) return null;
                const line = { x1: stroke.start.x, y1: stroke.start.y, x2: stroke.end.x, y2: stroke.end.y };
                const preview = stroke.id === draft?.id;
                return (
                    <g key={stroke.id} transform={'translate(' + placement.left + ' ' + placement.top + ') scale(' + placement.scale + ')'}
                        data-pdf-highlight={stroke.id} data-highlight-page={stroke.page} data-highlight-preview={preview}
                        data-highlight-selected={stroke.id === selected} strokeLinecap="round">
                        {stroke.id === selected && <line {...line} stroke="#38bdf8" strokeWidth={stroke.thickness + 3} opacity={0.75} />}
                        <line {...line} stroke={stroke.color} strokeWidth={stroke.thickness} opacity={stroke.opacity} />
                        {canErase && !preview && <line {...line} stroke="transparent" strokeWidth={Math.max(8, stroke.thickness)}
                            className="pdf-highlight-hit" style={canSelect ? undefined : { cursor: 'crosshair' }}
                            onClick={canSelect ? () => onSelect(stroke.id) : undefined}
                            onContextMenu={event => {
                                event.preventDefault();
                                event.stopPropagation();
                                onErase(stroke.id);
                            }} />}
                    </g>
                );
            })}
        </svg>
    );
}
