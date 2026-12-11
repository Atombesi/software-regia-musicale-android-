import type { SfxItem } from '../types';

type Settings = Pick<SfxItem, 'trimStart' | 'trimEnd' | 'customGain' | 'hasFadeOut' | 'fadeOutDuration'>;
type Segment = { start: number; end: number };

export function getSfxSegment(item: Settings, fileDuration: number): Segment | undefined {
    const start = item.trimStart ?? 0;
    const markOut = item.trimEnd ?? 0;
    if (!Number.isFinite(fileDuration) || !Number.isFinite(start) || !Number.isFinite(markOut) || start < 0 || markOut < 0) return;
    const end = markOut === 0 ? fileDuration : Math.min(markOut, fileDuration);
    if (end > start) return { start, end };
}

export function getSfxRemaining(segment: Segment, position: number) {
    const duration = segment.end - segment.start;
    const seconds = Math.max(0, Math.min(duration, segment.end - position));
    return { seconds, percent: seconds / duration * 100 };
}

export function startPlaybackStateBroadcast(sendLatest: () => void) {
    const timer = setInterval(sendLatest, 200);
    return () => clearInterval(timer);
}

type Playback = {
    audio: HTMLAudioElement;
    settings: Settings;
    segment?: Segment;
    phase: 'metadata' | 'seeking' | 'starting' | 'playing';
    detach: () => void;
};

interface PlaybackOptions {
    createAudio?: () => HTMLAudioElement;
    onActive: (index: number, active: boolean) => void;
    onDuration: (index: number, duration: number) => void;
    onError: (index: number, error: unknown) => void;
}

export function releaseSfxAudio(audio: HTMLAudioElement) {
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
}

export class SfxPlayback {
    private slots = new Map<number, Playback>();
    private timer: ReturnType<typeof setInterval> | undefined;
    private masterGain = 1;
    private readonly options: PlaybackOptions;

    constructor(options: PlaybackOptions) {
        this.options = options;
    }

    stop(index: number) {
        const run = this.slots.get(index);
        if (!run) return false;
        this.finish(index, run);
        return true;
    }

    stopAll() {
        for (const [index, run] of this.slots) this.finish(index, run);
    }

    setMasterGain(value: number) {
        if (!Number.isFinite(value)) return;
        this.masterGain = Math.max(0, Math.min(1, value));
        this.tick();
    }

    getPosition(index: number) {
        const run = this.slots.get(index);
        return run?.phase === 'playing' ? run.audio.currentTime : undefined;
    }

    getRemaining(index: number) {
        const run = this.slots.get(index);
        if (run?.phase === 'playing' && run.segment) return getSfxRemaining(run.segment, run.audio.currentTime);
    }

    start(index: number, item: SfxItem) {
        if (!item.url || this.slots.has(index)) return;
        const audio = this.options.createAudio?.() ?? new Audio();
        const run: Playback = {
            audio,
            settings: {
                trimStart: item.trimStart,
                trimEnd: item.trimEnd,
                customGain: item.customGain,
                hasFadeOut: item.hasFadeOut,
                fadeOutDuration: item.fadeOutDuration,
            },
            phase: 'metadata',
            detach: () => {},
        };
        this.slots.set(index, run);

        const activate = () => {
            if (this.slots.get(index) !== run || run.phase !== 'starting') return;
            run.phase = 'playing';
            this.options.onActive(index, true);
            this.update(index, run);
            if (this.slots.get(index) === run && this.timer === undefined) {
                // One clock check for all active slots. Media events cover the periods between timer callbacks.
                this.timer = setInterval(() => this.tick(), 8);
            }
        };
        const play = () => {
            if (this.slots.get(index) !== run || run.phase !== 'seeking') return;
            run.phase = 'starting';
            this.update(index, run);
            if (this.slots.get(index) !== run) return;
            try {
                void audio.play().then(activate, error => this.fail(index, run, error));
            } catch (error) {
                this.fail(index, run, error);
            }
        };
        const prepare = () => {
            if (this.slots.get(index) !== run || run.phase !== 'metadata') return;
            run.segment = getSfxSegment(run.settings, audio.duration);
            if (!run.segment) {
                this.fail(index, run, new Error('Invalid SFX playback interval'));
                return;
            }
            this.options.onDuration(index, audio.duration);
            run.phase = 'seeking';
            try {
                if (audio.currentTime !== run.segment.start) audio.currentTime = run.segment.start;
                if (!audio.seeking) play();
            } catch (error) {
                this.fail(index, run, error);
            }
        };
        const handlers = {
            loadedmetadata: prepare,
            seeked: play,
            playing: activate,
            timeupdate: () => this.update(index, run),
            ended: () => this.finish(index, run),
            error: () => this.fail(index, run, audio.error ?? new Error('SFX media error')),
        };
        const events = Object.entries(handlers);
        for (const [event, handler] of events) audio.addEventListener(event, handler);
        run.detach = () => {
            for (const [event, handler] of events) audio.removeEventListener(event, handler);
        };
        try {
            audio.preload = 'auto';
            audio.src = item.url;
        } catch (error) {
            this.fail(index, run, error);
        }
    }

    private tick() {
        for (const [index, run] of this.slots) this.update(index, run);
    }

    private update(index: number, run: Playback) {
        if (this.slots.get(index) !== run || !run.segment || (run.phase !== 'starting' && run.phase !== 'playing')) return;
        const { seconds } = getSfxRemaining(run.segment, run.audio.currentTime);
        if (seconds <= 0) {
            this.finish(index, run);
            return;
        }
        const { settings } = run;
        const fade = settings.hasFadeOut ? Math.min(settings.fadeOutDuration ?? 5, run.segment.end - run.segment.start) : 0;
        const gain = Math.max(0, Math.min(1, settings.customGain ?? 1));
        run.audio.volume = gain * this.masterGain * (fade > 0 ? Math.min(1, seconds / fade) : 1);
    }

    private fail(index: number, run: Playback, error: unknown) {
        if (this.slots.get(index) !== run) return;
        this.finish(index, run);
        this.options.onError(index, error);
    }

    private finish(index: number, run: Playback) {
        if (this.slots.get(index) !== run) return;
        this.slots.delete(index);
        if (this.timer !== undefined && !Array.from(this.slots.values()).some(slot => slot.phase === 'playing')) {
            clearInterval(this.timer);
            this.timer = undefined;
        }
        run.detach();
        run.audio.volume = 0;
        releaseSfxAudio(run.audio);
        if (run.phase === 'playing') this.options.onActive(index, false);
    }
}
