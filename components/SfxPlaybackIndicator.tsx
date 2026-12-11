import { useEffect, useRef } from 'react';

export default function SfxPlaybackIndicator({ index, read }: {
    index: number;
    read: (index: number) => { seconds: number; percent: number } | undefined;
}) {
    const bar = useRef<HTMLDivElement>(null);
    const time = useRef<HTMLSpanElement>(null);

    useEffect(() => {
        let frame: number;
        const paint = () => {
            const remaining = read(index);
            if (bar.current) bar.current.style.transform = `scaleX(${(remaining?.percent ?? 0) / 100})`;
            if (time.current) time.current.textContent = remaining ? `${Math.ceil(remaining.seconds)} s` : '';
            frame = requestAnimationFrame(paint);
        };
        paint();
        return () => cancelAnimationFrame(frame);
    }, [index, read]);

    return (
        <>
            <span ref={time} className="pointer-events-none font-mono text-sm leading-4 font-bold tabular-nums text-lime-100" />
            <div className="pointer-events-none absolute inset-x-1 bottom-1 h-1 rounded-full bg-slate-950/60" aria-hidden="true">
                <div ref={bar} className="h-full origin-left rounded-full bg-lime-400" />
            </div>
        </>
    );
}
