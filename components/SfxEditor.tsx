import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { MapPin, Minus, PlayCircle, Plus, RefreshCcw, Scissors, Square, Wind } from 'lucide-react';
import type { Language, SfxItem } from '../types';
import { translations } from '../translations';
import { formatTimeDetail } from '../utils/platformUtils';
import Waveform from './Waveform';
import TimeEditModal from './modals/TimeEditModal';

type SfxSettings = Required<Pick<SfxItem, 'trimStart' | 'trimEnd' | 'customGain' | 'hasFadeOut' | 'fadeOutDuration'>>;
type TimeField = 'start' | 'duration' | 'end';

export interface SfxEditorHandle {
    hasPendingChanges: () => boolean;
}

interface SfxEditorProps {
    index: number;
    item: SfxItem;
    language: Language;
    disabled: boolean;
    onSave: (changes: SfxSettings) => void;
    onExit: () => void;
}

function copySettings(item: Partial<SfxSettings>): SfxSettings {
    return {
        trimStart: item.trimStart ?? 0,
        trimEnd: item.trimEnd ?? 0,
        customGain: item.customGain ?? 1,
        hasFadeOut: item.hasFadeOut ?? false,
        fadeOutDuration: item.fadeOutDuration ?? 5,
    };
}

function getRegion(item: SfxSettings, duration: number) {
    const end = Math.min(duration, item.trimEnd > 0 ? item.trimEnd : duration);
    const start = Math.min(end, Math.max(0, item.trimStart));
    return { start, end };
}

function TimeControl({ field, label, value, disabled, onAdjust, onEdit, capture }: {
    field: TimeField;
    label: string;
    value: number;
    disabled: boolean;
    onAdjust: (amount: number) => void;
    onEdit: () => void;
    capture?: { label: string; action: () => void };
}) {
    const isStart = field === 'start';
    const isDuration = field === 'duration';
    const mark = capture && (
        <button type="button" onClick={capture.action} disabled={disabled}
            className={`p-2.5 bg-slate-800 border border-slate-600 rounded-lg shadow-md hover:text-white disabled:opacity-30 transition-colors ${isStart ? 'text-emerald-400 hover:bg-emerald-900/50' : 'text-red-400 hover:bg-red-900/50'}`}
            title={capture.label} aria-label={capture.label}><MapPin className="w-5 h-5" /></button>
    );
    const adjustButton = `p-1.5 ${isDuration ? 'hover:bg-slate-700' : 'hover:bg-slate-800'} text-slate-400 hover:text-white disabled:opacity-30`;
    return (
        <div className="flex flex-col items-center gap-1">
            <span className="text-[9px] text-slate-500 font-bold uppercase">{label}</span>
            <div className="flex items-center gap-2">
                {isStart && mark}
                <div className={`flex items-center rounded-lg border p-0.5 gap-0 ${isDuration ? 'bg-slate-800 border-slate-600 shadow-inner h-[34px]' : 'relative bg-slate-900 border-slate-700'}`}>
                    <button type="button" onClick={() => onAdjust(-1)} disabled={disabled} className={`${adjustButton} rounded-l-md`} aria-label={`${label} −1 s`}><Minus className="w-3 h-3" /></button>
                    <button type="button" onClick={onEdit} disabled={disabled} aria-label={`${label} ${formatTimeDetail(value)}`}
                        className={`w-20 bg-transparent text-center font-mono text-sm cursor-pointer py-1 select-none ${isDuration ? 'text-white font-black' : isStart ? 'text-emerald-400 font-bold' : 'text-red-400 font-bold'}`}>
                        {formatTimeDetail(value)}
                    </button>
                    <button type="button" onClick={() => onAdjust(1)} disabled={disabled} className={`${adjustButton} rounded-r-md`} aria-label={`${label} +1 s`}><Plus className="w-3 h-3" /></button>
                </div>
                {field === 'end' && mark}
            </div>
        </div>
    );
}

const SfxEditor = forwardRef<SfxEditorHandle, SfxEditorProps>(function SfxEditor({ index, item, language, disabled, onSave, onExit }, ref) {
    const t = translations[language];
    const [original] = useState(() => copySettings(item));
    const [draft, setDraft] = useState(original);
    const [timeDialog, setTimeDialog] = useState<{ type: TimeField | 'fade_auto'; value: number } | null>(null);
    const [duration, setDuration] = useState(0);
    const [cursor, setCursor] = useState<number | null>(null);
    const [playing, setPlaying] = useState(false);
    const [failed, setFailed] = useState(false);
    const audioRef = useRef<HTMLAudioElement | null>(null);
    const frameRef = useRef<number | null>(null);
    const previewActive = useRef(false);
    const attemptRef = useRef(0);
    const settings = useRef(draft);
    const { start, end } = getRegion(draft, duration);
    const dirty = (Object.keys(original) as (keyof SfxSettings)[]).some(key => draft[key] !== original[key]);

    useLayoutEffect(() => {
        settings.current = draft;
    }, [draft]);

    useImperativeHandle(ref, () => ({ hasPendingChanges: () => dirty }), [dirty]);

    useEffect(() => {
        const audio = new Audio();
        audioRef.current = audio;
        const onMetadata = () => {
            if (Number.isFinite(audio.duration)) setDuration(audio.duration);
        };
        const onError = () => {
            stopPreview();
            setFailed(true);
        };
        audio.addEventListener('loadedmetadata', onMetadata);
        const onTimeUpdate = () => {
            updatePreview();
            if (previewActive.current) setCursor(audio.currentTime);
        };
        audio.addEventListener('timeupdate', onTimeUpdate);
        audio.addEventListener('ended', stopPreview);
        audio.addEventListener('error', onError);
        audio.preload = 'metadata';
        audio.src = item.url;
        return () => {
            previewActive.current = false;
            if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
            frameRef.current = null;
            audioRef.current = null;
            audio.removeEventListener('loadedmetadata', onMetadata);
            audio.removeEventListener('timeupdate', onTimeUpdate);
            audio.removeEventListener('ended', stopPreview);
            audio.removeEventListener('error', onError);
            audio.pause();
            audio.removeAttribute('src');
            audio.load();
        };
    }, [item.url]);

    useEffect(() => {
        if (disabled && previewActive.current) stopPreview();
    }, [disabled]);

    function stopPreview() {
        attemptRef.current += 1;
        previewActive.current = false;
        if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
        frameRef.current = null;
        const audio = audioRef.current;
        if (audio) {
            audio.pause();
            if (Number.isFinite(audio.duration)) {
                const { start } = getRegion(settings.current, audio.duration);
                audio.currentTime = start;
                setCursor(start);
            }
        }
        setPlaying(false);
    }

    function updatePreview() {
        const audio = audioRef.current;
        if (!audio || !previewActive.current) return;
        const current = settings.current;
        const { start, end } = getRegion(current, audio.duration);
        const remaining = end - audio.currentTime;
        if (remaining <= 0) {
            stopPreview();
            return;
        }
        const fade = current.hasFadeOut ? Math.min(current.fadeOutDuration ?? 5, end - start) : 0;
        audio.volume = (current.customGain ?? 1) * (fade > 0 ? Math.min(1, remaining / fade) : 1);
    }

    function tick() {
        updatePreview();
        if (previewActive.current) frameRef.current = requestAnimationFrame(tick);
    }

    async function playPreview() {
        const audio = audioRef.current;
        if (!audio || previewActive.current || !Number.isFinite(audio.duration)) return;
        const region = getRegion(settings.current, audio.duration);
        if (region.end <= region.start) return;
        setFailed(false);
        audio.currentTime = region.start;
        setCursor(region.start);
        const attempt = ++attemptRef.current;
        previewActive.current = true;
        setPlaying(true);
        updatePreview();
        frameRef.current = requestAnimationFrame(tick);
        try {
            await audio.play();
        } catch (error) {
            if (audioRef.current !== audio || attempt !== attemptRef.current) return;
            stopPreview();
            if (!(error instanceof DOMException && error.name === 'AbortError')) setFailed(true);
        }
    }

    function setTime(field: TimeField, value: number) {
        if (!Number.isFinite(value) || duration <= 0) return;
        const minimum = Math.min(0.1, duration);
        if (field === 'start') {
            const trimStart = Math.max(0, Math.min(end - minimum, value));
            if (trimStart !== start) setDraft(current => ({ ...current, trimStart }));
            return;
        }
        const requestedEnd = field === 'duration' ? start + value : value;
        const trimEnd = Math.min(duration, Math.max(start + minimum, requestedEnd));
        if (trimEnd !== end) setDraft(current => ({ ...current, trimEnd: trimEnd === duration ? 0 : trimEnd }));
    }

    function seekPreview(time: number) {
        if (disabled) return;
        const audio = audioRef.current;
        if (previewActive.current && audio) {
            const position = Math.max(start, Math.min(end, time));
            audio.currentTime = position;
            setCursor(position);
        } else {
            setCursor(time);
        }
    }

    function captureTime(field: 'start' | 'end') {
        const time = previewActive.current ? audioRef.current?.currentTime : cursor;
        setTime(field, time ?? 0);
    }

    const activeButton = 'w-10 h-10 rounded-full flex items-center justify-center transition-all';
    const actionButton = 'h-10 px-4 rounded-lg border font-bold text-xs uppercase transition-colors';
    const timeControls: { field: TimeField; label: string; value: number; capture?: { label: string; action: () => void } }[] = [
        { field: 'start', label: t.time_start, value: start, capture: { label: t.mark_in, action: () => captureTime('start') } },
        { field: 'duration', label: t.time_duration, value: end - start },
        { field: 'end', label: t.time_end, value: end, capture: { label: t.mark_out, action: () => captureTime('end') } },
    ];

    return (
        <div className="contents" onKeyDown={(event) => {
            if (event.code === 'Space' && (event.target as HTMLElement).tagName === 'BUTTON') event.stopPropagation();
        }}>
            <div className={`h-32 shrink-0 border-b border-slate-800 relative bg-black/40 transition-[height] duration-300 overflow-hidden${disabled ? ' pointer-events-none' : ''}`}>
                <Waveform
                    url={item.url}
                    isPlaying={false}
                    isEditing
                    editableMarkers
                    volume={0}
                    trimStart={start}
                    trimEnd={end}
                    hasFadeOut={draft.hasFadeOut}
                    onReady={setDuration}
                    onFinish={() => {}}
                    onTimeUpdate={() => {}}
                    onSeek={seekPreview}
                    onRegionChange={(trimStart, trimEnd) => {
                        if (disabled) return;
                        setDraft(current => ({
                            ...current,
                            trimStart: trimStart === start ? current.trimStart : trimStart,
                            trimEnd: trimEnd === end ? current.trimEnd : trimEnd >= duration ? 0 : trimEnd,
                        }));
                    }}
                    onCursorMove={() => {}}
                    seekRequest={null}
                    syncTime={cursor}
                    language={language}
                />
            </div>
            <div className="shrink-0 p-3 border-b border-slate-800 bg-slate-800/20 flex flex-col gap-2">
                <div className="flex items-center gap-2">
                    <Scissors className="w-4 h-4 text-emerald-400" />
                    <h2 className="text-xs font-bold text-slate-400 uppercase tracking-wider flex items-center gap-2">
                        Editor SFX {index + 1}
                        <span className="text-emerald-400 font-normal normal-case truncate max-w-[200px]" title={item.label}>
                            ({item.label || item.originalFileName || `SFX ${index + 1}`})
                        </span>
                    </h2>
                </div>
                <div className="flex items-center justify-center gap-4 w-full">
                    {timeControls.map(control => (
                        <TimeControl key={control.field} {...control} disabled={disabled || duration <= 0}
                            onAdjust={(amount) => setTime(control.field, control.value + amount)}
                            onEdit={() => setTimeDialog({ type: control.field, value: control.value })} />
                    ))}
                </div>
                <div className="w-full h-px bg-slate-800/50" />
                <fieldset disabled={disabled} className={`flex items-center justify-center gap-4 w-full animate-in fade-in slide-in-from-top-2${disabled ? ' opacity-50' : ''}`}>
                    <button type="button" onClick={playing ? stopPreview : () => void playPreview()} disabled={!playing && end <= start}
                        className={`${activeButton} ${playing ? 'bg-indigo-500/20 text-indigo-400 border border-indigo-500/50' : 'bg-slate-800 text-slate-300 border border-slate-600 hover:text-white hover:border-white'}`}
                        title={playing ? 'STOP' : t.play_raw_tooltip} aria-label={playing ? 'STOP' : 'PLAY'}>
                        {playing ? <Square className="w-5 h-5" /> : <PlayCircle className="w-6 h-6" />}
                    </button>
                    <button type="button" onClick={() => setDraft(copySettings({}))}
                        className="h-10 w-10 flex items-center justify-center rounded-lg border border-slate-700 bg-slate-900 text-slate-500 hover:text-white hover:border-white transition-all shadow-sm"
                        title={t.reset_track_tooltip} aria-label={t.reset_track_tooltip}><RefreshCcw className="w-4 h-4" /></button>
                    <label className="flex items-center gap-3 bg-slate-900 p-2 rounded-xl border border-slate-700">
                        <span className="text-[10px] text-slate-500 font-bold uppercase w-12 text-right">{t.volume}</span>
                        <input type="range" min="0" max="1" step="0.01" value={draft.customGain}
                            onChange={(event) => {
                                const customGain = event.currentTarget.valueAsNumber;
                                setDraft(current => ({ ...current, customGain }));
                            }}
                            className="w-32 h-1 bg-slate-700 rounded-lg appearance-none cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:bg-indigo-400 [&::-webkit-slider-thumb]:rounded-full hover:[&::-webkit-slider-thumb]:bg-white" />
                        <span className="font-mono text-xs w-10 text-center text-indigo-400 font-bold">{Math.round(draft.customGain * 100)}%</span>
                    </label>
                    <div className={`h-10 px-4 rounded-lg border flex items-center gap-2 transition-all ${draft.hasFadeOut ? 'bg-rose-900/40 border-rose-500 text-rose-400' : 'bg-slate-900 border-slate-700 text-slate-500 opacity-60'}`}>
                        <button type="button" className="flex h-full items-center gap-2" aria-pressed={draft.hasFadeOut}
                            onClick={() => {
                                if (draft.hasFadeOut) setDraft(current => ({ ...current, hasFadeOut: false }));
                                else setTimeDialog({ type: 'fade_auto', value: draft.fadeOutDuration });
                            }}>
                            <Wind className="w-4 h-4" />
                            <span className="text-xs font-bold">{t.fade_btn}</span>
                        </button>
                        {draft.hasFadeOut && (
                            <button type="button" className="bg-black/30 px-1.5 py-0.5 rounded text-[10px] font-mono border border-rose-500/30 hover:border-rose-400"
                                title={language === 'it' ? 'Modifica durata fade' : 'Edit fade duration'}
                                onClick={() => setTimeDialog({ type: 'fade_auto', value: draft.fadeOutDuration })}>
                                {draft.fadeOutDuration}s
                            </button>
                        )}
                    </div>
                </fieldset>
                <div className="flex items-center justify-end gap-2">
                    {failed && <p role="status" className="mr-auto text-xs text-amber-300">{language === 'it' ? 'Anteprima non disponibile' : 'Preview unavailable'}</p>}
                    <button type="button" disabled={disabled} className={`${actionButton} border-emerald-500/50 bg-emerald-900/40 text-emerald-300 hover:bg-emerald-800 disabled:opacity-40`}
                        onClick={() => {
                            stopPreview();
                            if (dirty) onSave(draft);
                            else onExit();
                        }}>{t.btn_save}</button>
                    <button type="button" className={`${actionButton} border-slate-600 bg-slate-800 text-slate-300 hover:text-white`}
                        onClick={() => { stopPreview(); onExit(); }}>{language === 'it' ? 'Esci' : 'Exit'}</button>
                </div>
                <TimeEditModal isOpen={timeDialog !== null} type={timeDialog?.type ?? null} initialValue={timeDialog?.value ?? 0} t={t}
                    onClose={() => setTimeDialog(null)}
                    onSave={(value) => {
                        if (disabled || !timeDialog || !Number.isFinite(value)) return;
                        if (timeDialog.type === 'fade_auto') setDraft(current => ({ ...current, hasFadeOut: true, fadeOutDuration: value }));
                        else setTime(timeDialog.type, value);
                    }} />
            </div>
        </div>
    );
});

export default SfxEditor;
