import { useState } from 'react';

interface WorkspaceAssociationModalProps {
    names: string[];
    active?: string;
    associated?: string;
    onConfirm: (name: string | undefined) => void;
    onClose: () => void;
}

export default function WorkspaceAssociationModal({ names, active, associated, onConfirm, onClose }: WorkspaceAssociationModalProps) {
    const [selected, setSelected] = useState(active && names.includes(active) ? active : associated ?? '');
    const missing = associated && !names.includes(associated) ? associated : undefined;

    return (
        <div className="fixed inset-0 z-[140] flex items-center justify-center bg-black/80 p-6">
            <form role="dialog" aria-modal="true" aria-labelledby="workspace-association-title"
                className="w-full max-w-md rounded-2xl border border-slate-700 bg-slate-900 p-6 text-white shadow-2xl"
                onSubmit={event => { event.preventDefault(); onConfirm(selected || undefined); }}
                onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } }}>
                <h2 id="workspace-association-title" className="mb-3 text-xl font-bold">Associa Workspace alla scaletta</h2>
                <p className="mb-4 break-words text-sm text-slate-300">Associazione attuale: {associated ?? 'Nessuna'}</p>
                <label htmlFor="workspace-association" className="mb-2 block text-sm">Workspace</label>
                <select id="workspace-association" autoFocus value={selected} onChange={event => setSelected(event.target.value)}
                    className="w-full rounded-lg border border-slate-600 bg-slate-800 p-2 text-white">
                    <option value="">Nessuna associazione</option>
                    {names.map(name => <option key={name} value={name}>{name}</option>)}
                    {missing && <option value={missing}>{missing} (non disponibile)</option>}
                </select>
                <div className="mt-5 flex justify-end gap-3">
                    <button type="button" onClick={onClose} className="rounded-lg bg-slate-800 px-4 py-2 text-slate-200">Annulla</button>
                    <button type="submit" className="rounded-lg bg-emerald-700 px-4 py-2 font-bold">Conferma</button>
                </div>
            </form>
        </div>
    );
}
