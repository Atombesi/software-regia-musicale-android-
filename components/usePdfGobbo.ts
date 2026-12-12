import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { advanceGobbo, defaultGobboSpeed, normalizeGobboSpeed, remapGobboPosition } from '../utils/pdfGobbo';

type Mode = 'paused' | 'playing' | 'deviated';
const scrollKeys = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

export function usePdfGobbo(viewport: RefObject<HTMLDivElement>, pages: RefObject<HTMLDivElement>) {
    const [mode, setMode] = useState<Mode>('paused');
    const [speed, setSpeed] = useState(defaultGobboSpeed);
    const rate = useRef(defaultGobboSpeed);
    const clock = useRef({
        mode: 'paused' as Mode, theoretical: 0, visible: 0, bottom: 0, layout: [] as number[],
        geometryChanged: false, lastTime: undefined as number | undefined, frame: undefined as number | undefined,
    });

    const setRunMode = useCallback((next: Mode) => {
        clock.current.mode = next;
        setMode(next);
    }, []);

    const pause = useCallback(() => {
        const current = clock.current;
        if (current.mode === 'paused') return;
        if (current.frame !== undefined) cancelAnimationFrame(current.frame);
        current.frame = undefined;
        current.lastTime = undefined;
        setRunMode('paused');
    }, [setRunMode]);

    const deviate = useCallback(() => {
        if (clock.current.mode === 'playing') setRunMode('deviated');
    }, [setRunMode]);

    const geometryChanged = useCallback(() => { clock.current.geometryChanged = true; }, []);

    function updateSpeed(value: number) {
        rate.current = normalizeGobboSpeed(value);
        setSpeed(rate.current);
    }

    function bottomOf(element: HTMLElement) {
        return Math.max(0, element.scrollHeight - element.clientHeight);
    }

    function pageLayout(element: HTMLElement) {
        const origin = element.getBoundingClientRect().top - element.scrollTop;
        const positions = Array.from(pages.current?.querySelectorAll<HTMLElement>(':scope > .page') ?? [],
            page => page.getBoundingClientRect().top - origin);
        const last = pages.current?.lastElementChild?.getBoundingClientRect();
        if (last) positions.push(last.bottom - origin);
        return positions;
    }

    function reconcileLayout(element: HTMLElement) {
        const current = clock.current;
        const bottom = bottomOf(element);
        if (!current.geometryChanged && bottom === current.bottom) return false;
        const layout = pageLayout(element);
        const remap = (position: number) => Math.min(bottom, Math.max(0, remapGobboPosition(position, current.layout, layout)));
        current.theoretical = remap(current.theoretical);
        const visible = remap(current.visible);
        current.layout = layout;
        current.bottom = bottom;
        current.geometryChanged = false;
        element.scrollTop = visible;
        current.visible = element.scrollTop;
        return true;
    }

    function tick(time: number) {
        const current = clock.current;
        const element = viewport.current;
        if (!element || current.mode === 'paused') return;
        if (document.hidden) { pause(); return; }
        const adjusted = reconcileLayout(element);
        const elapsed = current.lastTime === undefined || adjusted ? 0 : time - current.lastTime;
        current.lastTime = time;
        current.theoretical = advanceGobbo(current.theoretical, elapsed, rate.current, current.bottom);

        if (current.mode === 'playing') {
            if (Math.round(current.theoretical) !== Math.round(element.scrollTop)) element.scrollTop = current.theoretical;
            current.visible = element.scrollTop;
            if (current.theoretical >= current.bottom) { pause(); return; }
        }
        current.frame = requestAnimationFrame(tick);
    }

    function play() {
        const element = viewport.current;
        if (!element || clock.current.mode !== 'paused' || element.scrollTop >= bottomOf(element)) return;
        const current = clock.current;
        Object.assign(current, {
            theoretical: element.scrollTop, visible: element.scrollTop, bottom: bottomOf(element),
            layout: pageLayout(element), geometryChanged: false, lastTime: undefined,
        });
        setRunMode('playing');
        current.frame = requestAnimationFrame(tick);
    }

    function center() {
        const current = clock.current;
        const element = viewport.current;
        if (!element || current.mode !== 'deviated') return;
        reconcileLayout(element);
        element.scrollTop = current.theoretical;
        current.visible = element.scrollTop;
        if (current.theoretical >= current.bottom) pause();
        else setRunMode('playing');
        current.lastTime = undefined;
    }

    function realign() {
        const current = clock.current;
        const element = viewport.current;
        if (!element || current.mode !== 'deviated') return;
        reconcileLayout(element);
        current.theoretical = current.visible = element.scrollTop;
        current.lastTime = undefined;
        if (current.theoretical >= current.bottom) pause();
        else setRunMode('playing');
    }

    useEffect(() => {
        const element = viewport.current;
        if (!element) return;
        const resize = new ResizeObserver(geometryChanged);
        resize.observe(element);
        if (pages.current) resize.observe(pages.current);
        const onScroll = () => {
            const current = clock.current;
            if (current.mode === 'paused' || current.geometryChanged || bottomOf(element) !== current.bottom) return;
            if (Math.abs(element.scrollTop - current.visible) > 0.5) {
                current.visible = element.scrollTop;
                deviate();
            }
        };
        const onWheel = (event: WheelEvent) => { if (!event.ctrlKey && event.deltaY) deviate(); };
        const onKey = (event: KeyboardEvent) => {
            if (event.defaultPrevented || !scrollKeys.has(event.key) || event.ctrlKey || event.altKey || event.metaKey) return;
            if (event.target instanceof Element && event.target.closest('button, input, select, textarea, [contenteditable], [role="dialog"], aside')) return;
            deviate();
        };
        const onVisibility = () => { if (document.hidden) pause(); };
        element.addEventListener('scroll', onScroll, { passive: true });
        element.addEventListener('wheel', onWheel, { passive: true });
        window.addEventListener('keydown', onKey);
        document.addEventListener('visibilitychange', onVisibility);
        const removeMinimize = window.pdfAnnotations?.onMinimize(pause);
        return () => {
            resize.disconnect();
            element.removeEventListener('scroll', onScroll);
            element.removeEventListener('wheel', onWheel);
            window.removeEventListener('keydown', onKey);
            document.removeEventListener('visibilitychange', onVisibility);
            removeMinimize?.();
            if (clock.current.frame !== undefined) cancelAnimationFrame(clock.current.frame);
        };
    }, [deviate, geometryChanged, pages, pause, viewport]);

    return { mode, speed, updateSpeed, play, pause, deviate, center, realign, geometryChanged };
}
