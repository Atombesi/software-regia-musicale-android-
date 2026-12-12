import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { X } from 'lucide-react';
import { createPortal } from 'react-dom';

export default function PdfPageGrid({ anchor, page, count, onNavigate, onClose }: {
    anchor: RefObject<HTMLButtonElement>;
    page: number;
    count: number;
    onNavigate: (page: number) => void;
    onClose: () => void;
}) {
    const panel = useRef<HTMLElement>(null);
    const list = useRef<HTMLDivElement>(null);

    useLayoutEffect(() => {
        const button = anchor.current;
        const element = panel.current;
        if (!button || !element) return;
        const position = () => {
            const rect = button.getBoundingClientRect();
            const top = rect.bottom + 5;
            const left = Math.max(4, Math.min(rect.left, window.innerWidth - element.offsetWidth - 4));
            element.style.setProperty('--pdf-page-grid-top', top + 'px');
            element.style.left = left + 'px';
        };
        position();
        const scroller = list.current;
        const current = scroller?.querySelector('[aria-current="page"]');
        if (scroller && current) {
            const rect = current.getBoundingClientRect();
            scroller.scrollTop = rect.top - scroller.getBoundingClientRect().top + (rect.height - scroller.clientHeight) / 2;
        }
        const toolbar = button.closest('header');
        toolbar?.addEventListener('scroll', position, { passive: true });
        window.addEventListener('resize', position);
        return () => {
            toolbar?.removeEventListener('scroll', position);
            window.removeEventListener('resize', position);
        };
    }, [anchor]);

    useEffect(() => {
        let pending: number | undefined;
        function escape(event: KeyboardEvent) {
            if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog[open], :popover-open')) return;
            window.clearTimeout(pending);
            // Give the link tool and highlighter their existing Escape handling first.
            pending = window.setTimeout(() => {
                if (!event.defaultPrevented) onClose();
            }, 0);
        }
        window.addEventListener('keydown', escape);
        return () => {
            window.removeEventListener('keydown', escape);
            window.clearTimeout(pending);
        };
    }, [onClose]);

    return createPortal(
        <aside ref={panel} id="pdf-page-grid" aria-label="Pulsantiera delle pagine" className="pdf-page-grid rounded border border-slate-600 bg-slate-800 p-1.5 shadow-xl">
            <div className="flex shrink-0 justify-end pb-1">
                <button type="button" className="pdf-toolbar-button" title="Chiudi pulsantiera" aria-label="Chiudi pulsantiera"
                    onClick={onClose}><X aria-hidden="true" /></button>
            </div>
            <div ref={list} className="pdf-page-grid-list" aria-label="Pagine">
                {Array.from({ length: count }, (_, index) => {
                    const number = index + 1;
                    return <button key={number} type="button" className="pdf-toolbar-button"
                        aria-label={'Pagina ' + number} aria-current={page === number ? 'page' : undefined}
                        onClick={() => onNavigate(number)}>{number}</button>;
                })}
            </div>
        </aside>,
        document.body,
    );
}
