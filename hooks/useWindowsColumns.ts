import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { defaultColumnLimits, defaultColumnWidths, fitColumnWidths, moveColumnDivider } from '../utils/windowsColumnWidths';

type Divider = Parameters<typeof moveColumnDivider>[1];

export function useWindowsColumns(enabled: boolean, threeColumns: boolean) {
    const [limits, setLimits] = useState(defaultColumnLimits);
    const [widths, setWidths] = useState(defaultColumnWidths);
    const finishDrag = useRef<(() => void) | null>(null);

    useEffect(() => {
        if (!enabled) return;
        let active = true;
        window.electronAPI?.getConfiguration().then(config => {
            if (!active) return;
            setLimits(config.columns);
            setWidths(fitColumnWidths(config.columnWidths, config.columns));
        }).catch(error => console.error('Larghezze colonne:', error));
        return () => { active = false; };
    }, [enabled]);

    useEffect(() => () => finishDrag.current?.(), [threeColumns]);

    function startDrag(event: PointerEvent<HTMLDivElement>, divider: Divider) {
        const container = event.currentTarget.parentElement;
        if (event.button !== 0 || !container || finishDrag.current) return;
        event.preventDefault();

        const { clientX, pointerId } = event;
        let current = widths;
        function move(moveEvent: globalThis.PointerEvent) {
            if (moveEvent.pointerId !== pointerId || !container?.clientWidth) return;
            const delta = (moveEvent.clientX - clientX) * 100 / container.clientWidth;
            current = moveColumnDivider(widths, divider, delta, limits);
            setWidths(current);
        }
        function end(endEvent: globalThis.PointerEvent) {
            if (endEvent.pointerId === pointerId) finish();
        }
        function finish() {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', end);
            window.removeEventListener('pointercancel', end);
            window.removeEventListener('blur', finish);
            finishDrag.current = null;
            if (current !== widths) {
                void window.electronAPI?.saveColumnWidths(current)
                    .catch(error => console.error('Larghezze colonne:', error));
            }
        }
        finishDrag.current = finish;
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', end);
        window.addEventListener('pointercancel', end);
        window.addEventListener('blur', finish);
    }

    return {
        left: threeColumns ? widths.three.left : widths.two,
        right: widths.three.right,
        startDrag,
    };
}
