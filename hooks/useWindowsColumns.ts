import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { defaultColumnLimits, defaultColumnWidths, fitColumnWidths, moveColumnDivider } from '../utils/windowsColumnWidths';

type Divider = Parameters<typeof moveColumnDivider>[1];

export function useWindowsColumns(enabled: boolean, threeColumns: boolean, notesPinned: boolean, setNotesPinned: (value: boolean) => void) {
    const [limits, setLimits] = useState(defaultColumnLimits);
    const [widths, setWidths] = useState(defaultColumnWidths);
    const currentWidths = useRef(widths);
    const reloading = useRef(false);
    const hasReloaded = useRef(false);
    const [configurationNotice, setConfigurationNotice] = useState<{ message: string; error: boolean } | null>(null);
    const [workspaces, setWorkspaces] = useState<string[]>([]);
    const [activeWorkspace, setActiveWorkspace] = useState<string>();
    const finishDrag = useRef<(() => void) | null>(null);

    useEffect(() => {
        if (!enabled) return;
        let active = true;
        window.electronAPI?.getConfiguration().then(config => {
            if (!active || hasReloaded.current) return;
            setLimits(config.columns);
            setWorkspaces(config.workspaces);
            applyWidths(fitColumnWidths(config.columnWidths, config.columns));
        }).catch(error => console.error('Larghezze colonne:', error));
        return () => { active = false; };
    }, [enabled]);

    useEffect(() => () => finishDrag.current?.(), [threeColumns]);

    useEffect(() => {
        if (!configurationNotice) return;
        const timer = window.setTimeout(() => setConfigurationNotice(null), configurationNotice.error ? 7500 : 3500);
        return () => window.clearTimeout(timer);
    }, [configurationNotice]);

    function applyWidths(next: typeof widths) {
        currentWidths.current = next;
        setWidths(next);
    }

    async function reloadConfiguration() {
        const electron = window.electronAPI;
        if (!enabled || !electron || reloading.current) return;
        reloading.current = true;
        finishDrag.current?.();
        try {
            const result = await electron.reloadConfiguration();
            if ('error' in result) {
                setConfigurationNotice({ message: result.error, error: true });
                return;
            }
            hasReloaded.current = true;
            const previous = currentWidths.current;
            const fitted = fitColumnWidths(previous, result.columns);
            setLimits(result.columns);
            setWorkspaces(result.workspaces);
            applyWidths(fitted);
            try {
                await electron.saveColumnWidths(fitted);
                setConfigurationNotice({ message: 'Configurazione INI ricaricata.', error: false });
            } catch (error) {
                console.error('Larghezze colonne:', error);
                setConfigurationNotice({ message: 'Configurazione ricaricata. Impossibile memorizzare le larghezze.', error: true });
            }
        } catch (error) {
            console.error('Ricarica Attozero.ini:', error);
            setConfigurationNotice({ message: 'Impossibile ricaricare Attozero.ini.', error: true });
        } finally {
            reloading.current = false;
        }
    }

    async function applyWorkspace(name: string, playlistSession?: number) {
        const electron = window.electronAPI;
        if (!electron || reloading.current) return;
        reloading.current = true;
        finishDrag.current?.();
        try {
            const workspace = await electron.applyWorkspace(name, playlistSession);
            if (!workspace) return;
            const fitted = fitColumnWidths(workspace.columns, workspace.limits);
            setLimits(workspace.limits);
            applyWidths(fitted);
            setNotesPinned(workspace.notesPinned);
            setActiveWorkspace(name);
            try {
                await electron.saveColumnWidths(fitted);
            } catch (error) {
                console.error('Larghezze colonne:', error);
                setConfigurationNotice({ message: 'Workspace applicato. Impossibile memorizzare le larghezze.', error: true });
            }
        } catch (error) {
            console.error('Workspace:', error);
            if (playlistSession === undefined) setConfigurationNotice({ message: 'Impossibile applicare il Workspace.', error: true });
        } finally {
            reloading.current = false;
        }
    }

    async function saveWorkspace(name: string) {
        const electron = window.electronAPI;
        if (!electron || reloading.current) return;
        reloading.current = true;
        finishDrag.current?.();
        try {
            const result = await electron.saveWorkspace(name, currentWidths.current, notesPinned);
            if ('canceled' in result) return;
            if ('error' in result) {
                setConfigurationNotice({ message: result.error, error: true });
                return;
            }
            setWorkspaces(result.workspaces);
            setConfigurationNotice({ message: 'Workspace salvato.', error: false });
        } catch (error) {
            console.error('Workspace:', error);
            setConfigurationNotice({ message: 'Impossibile salvare il Workspace.', error: true });
        } finally {
            reloading.current = false;
        }
    }

    function startDrag(event: PointerEvent<HTMLDivElement>, divider: Divider) {
        const container = event.currentTarget.parentElement;
        if (event.button !== 0 || !container || finishDrag.current || reloading.current) return;
        event.preventDefault();

        const { clientX, pointerId } = event;
        let current = widths;
        function move(moveEvent: globalThis.PointerEvent) {
            if (moveEvent.pointerId !== pointerId || !container?.clientWidth) return;
            const delta = (moveEvent.clientX - clientX) * 100 / container.clientWidth;
            current = moveColumnDivider(widths, divider, delta, limits);
            applyWidths(current);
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
        reloadConfiguration,
        configurationNotice,
        workspaces,
        activeWorkspace,
        applyWorkspace,
        saveWorkspace,
    };
}
