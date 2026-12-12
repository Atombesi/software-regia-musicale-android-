import { useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { Lightbulb, Music2, NotebookPen, Volume2 } from 'lucide-react';
import { createPortal } from 'react-dom';
import { pdfPostItIconLabels, type PdfPostIt, type PdfPostItIcon, type PdfPostItRun } from '../utils/pdfPostIt';

const icons = {
    lights: { label: pdfPostItIconLabels.lights, Icon: Lightbulb, color: '#FFD43B' },
    sfx: { label: pdfPostItIconLabels.sfx, Icon: Volume2, color: '#FF8A35' },
    music: { label: pdfPostItIconLabels.music, Icon: Music2, color: '#56C7FF' },
    notes: { label: pdfPostItIconLabels.notes, Icon: NotebookPen, color: '#DBAAFF' },
};
export const postItIconKeys = Object.keys(icons) as PdfPostItIcon[];

export function PostItIcon({ icon }: { icon: PdfPostItIcon }) {
    const { label, Icon, color } = icons[icon];
    return <Icon className="pdf-post-it-symbol" color={color} strokeWidth={2.5} role="img" aria-label={label} />;
}

const backgrounds = [
    { label: 'Giallo', color: '#fde68a' }, { label: 'Azzurro', color: '#bfdbfe' },
    { label: 'Verde', color: '#bbf7d0' }, { label: 'Rosa', color: '#fbcfe8' },
];
const defaultInk = '#111827';
const inkPresets = [
    { label: 'Nero', color: '#000000' },
    { label: 'Rosso', color: '#ff0000' },
    { label: 'Blu', color: '#0000ff' },
];
const doubleClickDelay = 550;

function hexColor(rgb: string) {
    const channels = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/i.exec(rgb);
    if (!channels) return undefined;
    return '#' + channels.slice(1).map(channel => Number(channel).toString(16).padStart(2, '0')).join('');
}

function readRuns(root: HTMLElement): PdfPostItRun[] {
    const runs: PdfPostItRun[] = [];
    function append(run: PdfPostItRun) {
        if (!run.text) return;
        const previous = runs[runs.length - 1];
        if (previous && previous.bold === run.bold && previous.italic === run.italic && previous.color === run.color) {
            previous.text += run.text;
        } else {
            runs.push(run);
        }
    }

    function readChildren(parent: HTMLElement) {
        let afterBlock = false;
        for (const node of parent.childNodes) {
            if (!(node instanceof HTMLElement) && node.nodeType !== Node.TEXT_NODE) continue;
            const block = node instanceof HTMLElement && (node.tagName === 'DIV' || node.tagName === 'P');
            if ((block && node.previousSibling) || afterBlock) append({ text: '\n' });
            afterBlock = block;
            if (node instanceof HTMLElement) {
                // Chromium uses a final BR as a caret placeholder on an empty line.
                if (node.tagName === 'BR' && node.nextSibling) append({ text: '\n' });
                else readChildren(node);
            } else {
                const style = getComputedStyle(parent);
                const color = hexColor(style.color);
                append({
                    text: node.textContent ?? '',
                    bold: Number(style.fontWeight) >= 600 || undefined,
                    italic: style.fontStyle === 'italic' || undefined,
                    color: color === defaultInk ? undefined : color,
                });
            }
        }
    }

    readChildren(root);
    return runs;
}

function restoreRuns(root: HTMLElement, runs: PdfPostItRun[]) {
    for (const run of runs) {
        const span = document.createElement('span');
        span.textContent = run.text;
        if (run.bold) span.style.fontWeight = 'bold';
        if (run.italic) span.style.fontStyle = 'italic';
        if (run.color && /^#[0-9a-f]{6}$/i.test(run.color)) span.style.color = run.color;
        root.append(span);
    }
}

type FormatCommand = 'bold' | 'italic' | 'foreColor';

function keepEditorSelection(event: MouseEvent) {
    event.preventDefault();
}

export default function PdfPostItEditor({ note, buttonClass, onSave, onClose, backgroundPalette, inkPalette, onBackgroundPalette, onInkPalette }: {
    backgroundPalette: string[]; inkPalette: string[];
    onBackgroundPalette: (palette: string[]) => void; onInkPalette: (palette: string[]) => void;
    note: PdfPostIt; buttonClass: string; onSave: (note: PdfPostIt) => boolean; onClose: () => void;
}) {
    const [draft, setDraft] = useState(note);
    const [selectedSwatch, setSelectedSwatch] = useState(() => Math.max(0, backgroundPalette.findIndex(color => color === note.background)));
    const [swatches, setSwatches] = useState(() => backgroundPalette.map((color, index) =>
        index === selectedSwatch ? note.background : color));
    const [inks, setInks] = useState(inkPalette);
    const [format, setFormat] = useState({ bold: false, italic: false });
    const [pageUnavailable, setPageUnavailable] = useState(false);
    const dialog = useRef<HTMLDialogElement>(null);
    const editor = useRef<HTMLDivElement>(null);
    const textColor = useRef<HTMLInputElement>(null);
    const backgroundColor = useRef<HTMLInputElement>(null);
    const savedRange = useRef<Range>();
    const swatchBeingEdited = useRef(0);
    const inksRef = useRef(inkPalette);
    const inkBeingEdited = useRef<{ index: number; range?: Range }>();
    const inkTimer = useRef<number>();
    const pendingInk = useRef<() => void>();

    function finishPendingInk(apply: boolean) {
        window.clearTimeout(inkTimer.current);
        const action = pendingInk.current;
        pendingInk.current = undefined;
        if (apply) action?.();
    }

    function rememberSelection() {
        const root = editor.current;
        const selection = window.getSelection();
        if (!root || document.activeElement !== root || !selection?.rangeCount) return;
        const range = selection.getRangeAt(0);
        if (!root.contains(range.commonAncestorContainer)) return;
        savedRange.current = range.cloneRange();
        setFormat({
            bold: document.queryCommandState('bold'),
            italic: document.queryCommandState('italic'),
        });
    }

    function applyFormat(command: FormatCommand, value?: string, range = savedRange.current) {
        const root = editor.current;
        if (!root) return;
        // A native color dialog may move focus, so restore the editor's saved range.
        root.focus({ preventScroll: true });
        if (range && root.contains(range.commonAncestorContainer)) {
            const selection = window.getSelection();
            const current = selection?.rangeCount ? selection.getRangeAt(0) : undefined;
            if (current?.startContainer !== range.startContainer || current.startOffset !== range.startOffset
                || current.endContainer !== range.endContainer || current.endOffset !== range.endOffset) {
                selection?.removeAllRanges();
                selection?.addRange(range);
            }
        }
        document.execCommand(command, false, value);
        rememberSelection();
    }

    useLayoutEffect(() => {
        const root = editor.current!;
        const color = textColor.current!;
        restoreRuns(root, note.runs);
        dialog.current?.showModal();
        root.focus();
        const onColorCommit = () => {
            const selection = inkBeingEdited.current;
            if (!selection) return;
            const value = color.value;
            inksRef.current = inksRef.current.map((ink, index) => index === selection.index ? value : ink);
            setInks(inksRef.current);
            onInkPalette(inksRef.current);
            applyFormat('foreColor', value, selection.range);
            inkBeingEdited.current = undefined;
        };
        color.addEventListener('change', onColorCommit);
        document.addEventListener('selectionchange', rememberSelection);
        return () => {
            finishPendingInk(false);
            color.removeEventListener('change', onColorCommit);
            document.removeEventListener('selectionchange', rememberSelection);
        };
    }, [note]);

    function updateSwatch(value: string) {
        const index = swatchBeingEdited.current;
        setSwatches(previous => previous.map((color, slot) => slot === index ? value : color));
        onBackgroundPalette(backgroundPalette.map((color, slot) => slot === index ? value : color));
        setDraft(current => ({ ...current, background: value }));
    }

    return createPortal(
        <dialog ref={dialog} onCancel={event => { event.preventDefault(); onClose(); }}
            className="m-auto max-h-[90vh] w-[min(36rem,94vw)] overflow-auto rounded-xl border border-slate-600 bg-slate-900 p-4 text-slate-100 backdrop:bg-black/60">
            <form className="grid gap-3" onSubmit={event => {
                event.preventDefault();
                finishPendingInk(true);
                if (editor.current) setPageUnavailable(!onSave({ ...draft, title: draft.title.trim(), runs: readRuns(editor.current) }));
            }}>
                <h2 className="text-sm font-bold">{note.page ? 'Modifica post-it' : 'Nuovo post-it'}</h2>
                <label className="grid gap-1 text-sm">
                    Titolo (facoltativo)
                    <input type="text" value={draft.title} className="rounded border border-slate-600 bg-slate-950 px-2 py-1"
                        onChange={event => setDraft({ ...draft, title: event.currentTarget.value })} />
                </label>
                <fieldset className="flex flex-wrap gap-2">
                    <legend className="sr-only">Icone</legend>
                    {postItIconKeys.map(icon => {
                        const active = draft.icons.includes(icon);
                        return (
                            <button key={icon} type="button" aria-pressed={active}
                                className={buttonClass + ' flex items-center gap-1.5' + (active ? ' ring-2 ring-indigo-400 bg-indigo-900' : '')}
                                onClick={() => setDraft(current => ({ ...current, icons: active
                                    ? current.icons.filter(item => item !== icon)
                                    : [...current.icons, icon] }))}>
                                <PostItIcon icon={icon} />{icons[icon].label}
                            </button>
                        );
                    })}
                </fieldset>
                <div ref={editor} contentEditable suppressContentEditableWarning role="textbox" aria-multiline="true"
                    aria-label="Testo del post-it" className="pdf-post-it-writing rounded border border-slate-500 p-2"
                    style={{ backgroundColor: draft.background, color: defaultInk, fontSize: draft.fontSize || note.fontSize }}
                    onPaste={event => {
                        event.preventDefault();
                        document.execCommand('insertText', false, event.clipboardData.getData('text/plain'));
                    }}
                    onDrop={event => event.preventDefault()}
                    onPointerDown={() => finishPendingInk(true)}
                    onKeyDown={event => {
                        finishPendingInk(true);
                        if (!event.ctrlKey || event.altKey || event.shiftKey) return;
                        const key = event.key.toLowerCase();
                        if (key !== 'b' && key !== 'i') return;
                        event.preventDefault();
                        rememberSelection();
                        applyFormat(key === 'b' ? 'bold' : 'italic');
                    }}
                />
                <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Formattazione">
                    {backgrounds.map(({ label }, index) => {
                        const color = swatches[index];
                        const active = selectedSwatch === index;
                        return (
                            <button key={label} type="button" className={'h-7 w-7 rounded border border-slate-400' + (active ? ' ring-2 ring-indigo-400' : '')}
                                style={{ backgroundColor: color }} aria-pressed={active} aria-label={'Sfondo ' + label}
                                title={label + ' (doppio clic per personalizzare)'}
                                onClick={() => { setSelectedSwatch(index); setDraft({ ...draft, background: color }); }}
                                onDoubleClick={() => {
                                    const input = backgroundColor.current;
                                    if (!input) return;
                                    swatchBeingEdited.current = index;
                                    input.value = color;
                                    input.showPicker();
                                }} />
                        );
                    })}
                    <input ref={backgroundColor} type="color" tabIndex={-1} aria-hidden="true"
                        className="pointer-events-none absolute h-px w-px opacity-0" onChange={event => updateSwatch(event.currentTarget.value)} />
                    <button type="button" className={buttonClass + ' pdf-post-it-format-toggle font-bold'} aria-label="Grassetto" aria-pressed={format.bold}
                        title="Grassetto (Ctrl+B)" onMouseDown={keepEditorSelection} onClick={() => applyFormat('bold')}>B</button>
                    <button type="button" className={buttonClass + ' pdf-post-it-format-toggle italic'} aria-label="Corsivo" aria-pressed={format.italic}
                        title="Corsivo (Ctrl+I)" onMouseDown={keepEditorSelection} onClick={() => applyFormat('italic')}>I</button>
                    {inkPresets.map(({ label }, index) => (
                        <button key={label} type="button" className={buttonClass + ' pdf-post-it-ink'}
                            aria-label={'Colore testo ' + label} title={label + ' (doppio clic per personalizzare)'}
                            style={{ color: inks[index] }} onMouseDown={keepEditorSelection}
                            onClick={event => {
                                finishPendingInk(false);
                                if (event.detail > 1) return;
                                rememberSelection();
                                const range = savedRange.current?.cloneRange();
                                if (event.detail === 0) applyFormat('foreColor', inks[index], range);
                                else {
                                    pendingInk.current = () => applyFormat('foreColor', inks[index], range);
                                    inkTimer.current = window.setTimeout(() => finishPendingInk(true), doubleClickDelay);
                                }
                            }}
                            onDoubleClick={() => {
                                finishPendingInk(false);
                                const input = textColor.current;
                                if (!input) return;
                                rememberSelection();
                                inkBeingEdited.current = { index, range: savedRange.current?.cloneRange() };
                                input.value = inks[index];
                                input.showPicker();
                            }}>A</button>
                    ))}
                    <input ref={textColor} type="color" tabIndex={-1} aria-hidden="true" className="pointer-events-none absolute h-px w-px opacity-0" />
                    <label className="flex items-center gap-1 text-sm">
                        Dimensione
                        <input type="number" min={6} max={96} required value={draft.fontSize || ''}
                            className="w-16 rounded border border-slate-600 bg-slate-950 p-1"
                            onChange={event => setDraft({ ...draft, fontSize: Number(event.currentTarget.value) })} />
                    </label>
                </div>
                <label className="flex items-center gap-2 text-sm">
                    Opacit&agrave; sfondo
                    <input type="range" min={0} max={100} value={draft.opacity} aria-label="Opacita sfondo"
                        onChange={event => setDraft({ ...draft, opacity: event.currentTarget.valueAsNumber })} />
                    <output>{draft.opacity}%</output>
                </label>
                {pageUnavailable && <p role="alert" className="text-sm text-amber-300">Attendi il caricamento della pagina e riprova.</p>}
                <div className="flex justify-end gap-2">
                    <button type="button" className={buttonClass} onClick={onClose}>Annulla</button>
                    <button type="submit" className={buttonClass}>Applica</button>
                </div>
            </form>
        </dialog>,
        document.body,
    );
}
