
import React, { useState, useEffect } from 'react';
import { Wifi, Server, Smartphone, Monitor, CheckCircle2, XCircle, Loader2, Network, X, History, DownloadCloud, Lock, UserCircle, Trash2, Power, MessageSquare, AlertTriangle, FileWarning } from 'lucide-react';
import { canReadPadScript, isRemotePad, pendingRemotePermissions, togglePadPermission, type RemotePermission } from '../../electron/remotePadPermissions.mjs';
import { RemoteSyncHook } from '../../hooks/useRemoteSync';
import { isAndroidPlatform, extractFileName } from '../../utils/platformUtils';
import { Song, SfxItem } from '../../types';

const permissionOptions: { mode: RemotePermission; label: string; selected: string }[] = [
    { mode: 'full', label: 'COMPLETI', selected: 'bg-emerald-600/20 text-emerald-400' },
    { mode: 'chat', label: 'SOLO CHAT', selected: 'bg-indigo-600/20 text-indigo-400' },
];

interface NetworkModalProps {
    isOpen: boolean;
    onClose: () => void;
    sync: RemoteSyncHook;
    t: any;
    // NEW PROPS FOR DOWNLOAD (PASSED FROM APP)
    songs?: Song[];
    sfx?: SfxItem[];
    masterFilePath?: string; 
    onAssetsUpdated?: (songs?: Song[], sfx?: SfxItem[]) => void;
    
    // SECURITY PROPS
    clientPin?: string;
    onChangeClientPin?: (val: string) => void;
    serverPin?: string; 
    clientName?: string; 

    // DOWNLOAD UI PROPS
    isDownloading?: boolean;
    padDownloadRequired?: boolean;
    downloadProgress?: number;
    downloadStatusText?: string;
    errorDetails?: string[];
    showErrorDialog?: boolean;
    onDownloadRequest?: () => void;
    onCloseErrorDialog?: () => void;
    onShowErrorDialog?: () => void;
}

const NetworkModal: React.FC<NetworkModalProps> = ({ 
    isOpen, onClose, sync, t, songs = [], sfx = [], masterFilePath, onAssetsUpdated,
    clientPin = "", onChangeClientPin, serverPin = "", clientName = "",
    // DOWNLOAD PROPS
    isDownloading = false, padDownloadRequired = false, downloadProgress = 0, downloadStatusText = "", errorDetails = [], showErrorDialog = false, onDownloadRequest, onCloseErrorDialog, onShowErrorDialog
}) => {
    const [activeTab, setActiveTab] = useState<'server' | 'client'>(isAndroidPlatform() ? 'client' : 'server');
    const [inputIP, setInputIP] = useState("");
    const [savedIPs, setSavedIPs] = useState<string[]>([]);
    
    useEffect(() => {
        // Load IP history
        const loaded = localStorage.getItem('regia_ip_history');
        if (loaded) {
            try { setSavedIPs(JSON.parse(loaded)); } catch (e) {}
        }
        
        // Reset input IP if connected
        if (sync.status === 'connected' && sync.role === 'slave' && sync.connectedIP) {
            setInputIP(sync.connectedIP);
        }
    }, [sync.status, sync.role, sync.connectedIP, isOpen]);

    // Save IP on successful connection
    useEffect(() => {
        if (sync.status === 'connected' && sync.role === 'slave' && sync.connectedIP) {
            const newHistory = [sync.connectedIP, ...savedIPs.filter(ip => ip !== sync.connectedIP)].slice(0, 3);
            setSavedIPs(newHistory);
            localStorage.setItem('regia_ip_history', JSON.stringify(newHistory));
        }
    }, [sync.status, sync.role, sync.connectedIP]);

    const [permissionDrafts, setPermissionDrafts] = useState<Partial<Record<string, RemotePermission>>>({});
    const [confirming, setConfirming] = useState(false);
    const pendingPermissions = pendingRemotePermissions(sync.clients, permissionDrafts);
    const pendingIds = new Set(pendingPermissions.map(client => client.id));

    useEffect(() => {
        if (!isOpen || sync.role !== 'master') setPermissionDrafts({});
    }, [isOpen, sync.role]);

    function editPermission(id: string, mode: RemotePermission) {
        setPermissionDrafts(previous => ({ ...previous, [id]: mode }));
    }

    async function confirmPermissions() {
        setConfirming(true);
        try {
            await Promise.all(pendingPermissions.map(({ id, mode }) => sync.setClientPermission(id, mode)));
        } catch (error) {
            console.error('Conferma permessi remoti', error);
        } finally {
            setConfirming(false);
        }
    }

    function closeModal() {
        setPermissionDrafts({});
        onClose();
    }

    const handleKick = (clientId: string, clientName: string) => {
        if (window.confirm(`Sei sicuro di voler disconnettere ${clientName}?`)) {
            sync.kickClient(clientId);
        }
    };

    const padClient = isAndroidPlatform() && sync.role === 'slave' && isRemotePad(sync.clientPermissionMode);
    const continueBlocked = padClient && (padDownloadRequired || isDownloading);
    useEffect(() => {
        if (!isOpen || !padClient) return;
        const handleBack = (event: Event) => {
            event.preventDefault();
            if (showErrorDialog) onCloseErrorDialog?.();
            else if (!continueBlocked) onClose();
        };
        window.addEventListener('attozero:android-back', handleBack);
        return () => window.removeEventListener('attozero:android-back', handleBack);
    }, [isOpen, padClient, continueBlocked, showErrorDialog, onClose, onCloseErrorDialog]);

    if (!isOpen) return null;

    const compactClient = isAndroidPlatform() && activeTab === 'client';
    const connectedClient = sync.status === 'connected' && sync.role === 'slave';
    const clientActions = (
        <>
            <button onClick={sync.disconnectFromMaster} className="flex-1 py-3 bg-red-900/30 hover:bg-red-900/50 text-red-400 border border-red-900 rounded-xl font-bold transition-all text-sm">
                {t.btn_disconnect}
            </button>
            <button type="button" onClick={closeModal} disabled={continueBlocked} className="disabled:opacity-40 px-6 py-3 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl font-bold transition-colors border border-slate-700 text-sm">
                {t.btn_close}
            </button>
        </>
    );

    return (
        <div className={`fixed inset-0 z-[190] bg-black/90 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-200${compactClient ? ' landscape:py-2' : ''}`}>
            <div className={`bg-slate-900 border border-slate-700 rounded-3xl shadow-2xl max-w-md w-full flex flex-col overflow-hidden max-h-[90vh] relative${compactClient ? ' landscape:max-h-[calc(100dvh-1rem)]' : ''}`}>
                
                {/* --- ERROR DETAIL OVERLAY --- */}
                {showErrorDialog && (
                    <div className="absolute inset-0 z-[200] bg-slate-950 flex flex-col animate-in fade-in slide-in-from-bottom-10">
                        <div className="p-4 border-b border-slate-800 bg-red-900/20 flex items-center gap-3 shrink-0">
                            <AlertTriangle className="w-6 h-6 text-red-500" />
                            <h3 className="font-bold text-white text-lg">Report Errori Download</h3>
                        </div>
                        <div className="flex-1 overflow-y-auto p-4 custom-scrollbar">
                            <p className="text-slate-400 text-xs mb-4">
                                I seguenti file non sono stati scaricati correttamente. Verifica i percorsi sul PC Master o i permessi di scrittura locale.
                            </p>
                            <div className="flex flex-col gap-2">
                                {errorDetails.map((err, idx) => (
                                    <div key={idx} className="bg-slate-900 border border-slate-700 p-3 rounded-lg">
                                        <textarea
                                            readOnly
                                            value={err}
                                            className="w-full h-24 bg-black/30 border border-slate-800 rounded p-2 text-[10px] font-mono text-red-300 resize-none focus:outline-none focus:border-red-500"
                                            onClick={(e) => (e.target as HTMLTextAreaElement).select()}
                                        />
                                    </div>
                                ))}
                            </div>
                        </div>
                        <div className="p-4 border-t border-slate-800 shrink-0">
                            <button 
                                onClick={onCloseErrorDialog}
                                className="w-full py-3 bg-slate-800 hover:bg-slate-700 text-white rounded-xl font-bold transition-colors border border-slate-600"
                            >
                                Chiudi Report
                            </button>
                        </div>
                    </div>
                )}

                {/* Header */}
                <div className={`p-4 border-b border-slate-800 flex items-center justify-between shrink-0 bg-slate-900${compactClient ? ' landscape:py-2' : ''}`}>
                    <div className="flex items-center gap-3">
                        <div className="p-2 bg-indigo-500/10 rounded-full text-indigo-400">
                            <Wifi className="w-5 h-5" />
                        </div>
                        <div>
                            <h2 className="text-lg font-bold text-white leading-tight">{t.network_title}</h2>
                            <div className="flex items-center gap-2">
                                {sync.status === 'connected' ? (
                                    <span className="flex items-center gap-1 text-[10px] font-bold text-emerald-400 uppercase tracking-wider">
                                        <CheckCircle2 className="w-3 h-3" /> {t.status_connected} ({sync.role})
                                    </span>
                                ) : sync.status === 'connecting' ? (
                                    <span className="flex items-center gap-1 text-[10px] font-bold text-amber-400 uppercase tracking-wider">
                                        <Loader2 className="w-3 h-3 animate-spin" /> {t.status_connecting}
                                    </span>
                                ) : (
                                    <span className="flex items-center gap-1 text-[10px] font-bold text-slate-500 uppercase tracking-wider">
                                        <XCircle className="w-3 h-3" /> {t.status_disconnected}
                                    </span>
                                )}
                            </div>
                        </div>
                    </div>
                    <button type="button" onClick={closeModal} disabled={continueBlocked} aria-label="Chiudi" className="disabled:opacity-40 p-2 bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white rounded-full transition-colors border border-slate-700">
                        <X className="w-5 h-5" />
                    </button>
                </div>

                {/* Tabs */}
                <div className="flex border-b border-slate-800 shrink-0">
                    <button 
                        onClick={() => setActiveTab('server')}
                        className={`flex-1 py-3 font-bold text-xs uppercase tracking-wider transition-colors flex items-center justify-center gap-2 
                        ${activeTab === 'server' ? 'bg-slate-800 text-white border-b-2 border-indigo-500' : 'text-slate-500 hover:text-slate-300'}`}
                    >
                        <Monitor className="w-4 h-4" /> {t.role_server}
                    </button>
                    <button 
                        onClick={() => setActiveTab('client')}
                        className={`flex-1 py-3 font-bold text-xs uppercase tracking-wider transition-colors flex items-center justify-center gap-2 
                        ${activeTab === 'client' ? 'bg-slate-800 text-white border-b-2 border-indigo-500' : 'text-slate-500 hover:text-slate-300'}`}
                    >
                        <Smartphone className="w-4 h-4" /> {t.role_client}
                    </button>
                </div>

                {/* Body */}
                <div className={`p-4 flex-1 bg-slate-900/50 overflow-y-auto custom-scrollbar${compactClient ? ' landscape:min-h-0 landscape:py-2' : ''}`}>
                    
                    {/* SERVER TAB */}
                    {activeTab === 'server' && (
                        <div className="flex flex-col gap-4 items-center text-center">
                            {sync.status === 'connected' && sync.role === 'master' ? (
                                <div className="w-full flex flex-col gap-2">
                                    <div className="text-xs text-slate-400 text-left mb-1">
                                        Indirizzi IP (Regia):
                                    </div>
                                    <div className="flex flex-wrap gap-2 mb-4">
                                        {sync.serverIPs.map((ipObj, idx) => (
                                            <div key={idx} className="bg-slate-800 rounded-lg p-2 border border-slate-700 flex items-center gap-2">
                                                <Network className="w-3 h-3 text-emerald-400" />
                                                <span className="text-sm font-mono font-bold text-white select-all">
                                                    {ipObj.address}
                                                </span>
                                            </div>
                                        ))}
                                    </div>
                                    
                                    <div className="text-xs text-slate-400 text-left mb-1 border-t border-slate-800 pt-2 flex justify-between items-center">
                                        <span>Dispositivi Connessi ({sync.clientCount})</span>
                                    </div>

                                    <div className="max-h-60 overflow-y-auto space-y-1 pr-1">
                                        {sync.clients.map(client => {
                                            const mode = permissionDrafts[client.id] ?? client.permissionMode ?? (client.locked ? 'chat' : 'full');
                                            const padSelected = isRemotePad(mode);
                                            const mainMode = padSelected ? 'pad' : mode;
                                            return <div key={client.id} className={'rounded-lg border bg-slate-800/80 px-2 py-1.5 ' +
                                                (pendingIds.has(client.id) ? 'border-amber-600/70' : 'border-slate-700')}
                                                title={pendingIds.has(client.id) ? 'Permessi da confermare' : undefined}>
                                                <div className="flex items-center justify-between gap-2">
                                                    <div className="flex min-w-0 items-center gap-2">
                                                        <Smartphone className="h-4 w-4 shrink-0 text-slate-400" />
                                                        <span className="truncate text-xs font-bold text-white" title={client.name}>{client.name}</span>
                                                        <span className="shrink-0 font-mono text-[10px] text-slate-400">{client.ip}</span>
                                                    </div>
                                                    <button onClick={() => handleKick(client.id, client.name)}
                                                        className="rounded p-1 text-slate-400 hover:bg-red-900/20 hover:text-red-400"
                                                        aria-label="Disconnetti dispositivo" title="Disconnetti dispositivo"><Trash2 className="h-4 w-4" /></button>
                                                </div>
                                                <div role="group" aria-label="Permessi Regia" className="mt-1 flex flex-wrap gap-1">
                                                    {permissionOptions.map(option => (
                                                        <button key={option.mode} type="button" aria-pressed={mainMode === option.mode} disabled={confirming}
                                                            onClick={() => { if (mainMode !== option.mode) editPermission(client.id, option.mode); }}
                                                            className={'min-w-max flex-1 rounded bg-slate-900 px-1.5 py-1 text-[10px] font-bold ' +
                                                                (mainMode === option.mode ? option.selected : 'text-slate-400 hover:text-white')}>
                                                            {option.label}
                                                        </button>
                                                    ))}
                                                    <div className={'flex min-w-max flex-1 items-center justify-center gap-2 rounded px-1.5 py-1 text-[10px] ' +
                                                        (padSelected ? 'bg-orange-600/20 text-orange-400' : 'bg-slate-900 text-slate-400')}>
                                                        <button type="button" className="font-bold hover:text-white" aria-pressed={padSelected} disabled={confirming}
                                                            onClick={() => { if (!padSelected) editPermission(client.id, 'pad'); }}>PAD</button>
                                                        <div role="group" aria-label="Funzioni PAD" className="flex items-center gap-2">
                                                            <label className="flex items-center gap-1 font-bold">
                                                                <input type="checkbox" checked={padSelected && mode !== 'pad-script'} disabled={confirming || mode === 'pad'}
                                                                    className="accent-orange-500"
                                                                    onChange={() => editPermission(client.id, padSelected ? togglePadPermission(mode, 'sfx') : 'pad')} />
                                                                SFX
                                                            </label>
                                                            <label className="flex items-center gap-1 font-bold"
                                                                title={client.padScriptSupport ? undefined : 'Copione non supportato da questo client. Aggiorna l’app Android e riconnetti.'}>
                                                                <input type="checkbox" checked={canReadPadScript(mode)}
                                                                    disabled={confirming || !client.padScriptSupport || mode === 'pad-script'} className="accent-orange-500"
                                                                    onChange={() => editPermission(client.id, padSelected ? togglePadPermission(mode, 'script') : 'pad-script')} />
                                                                COPIONE
                                                            </label>
                                                        </div>
                                                    </div>
                                                </div>
                                            </div>;
                                        })}
                                        {sync.clientCount === 0 && (
                                            <div className="p-4 text-center text-slate-600 italic text-xs">
                                                In attesa di connessioni...
                                            </div>
                                        )}
                                    </div>
                                </div>
                            ) : (
                                <div className="w-full h-16 bg-slate-800/30 rounded-xl border border-dashed border-slate-700 flex items-center justify-center">
                                    <span className="text-slate-600 font-bold uppercase text-xs">Server Offline</span>
                                </div>
                            )}

                            {sync.status === 'connected' && sync.role === 'master' ? (
                                <div className="flex gap-2 mt-4">
                                    <button onClick={sync.stopServer} className="flex-1 py-2.5 bg-red-900/30 hover:bg-red-900/50 text-red-400 border border-red-900 rounded-xl font-bold transition-all text-sm">
                                        Ferma Server
                                    </button>
                                    {pendingPermissions.length > 0 && <button onClick={() => void confirmPermissions()} disabled={confirming} className="flex-1 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white border border-emerald-500 rounded-xl font-bold transition-all text-sm shadow-lg shadow-emerald-900/40">
                                        Conferma permessi
                                    </button>}
                                </div>
                            ) : (
                                <button onClick={() => sync.startServer(serverPin)} disabled={isAndroidPlatform()} className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl font-bold transition-all shadow-lg shadow-emerald-900/20 disabled:opacity-50 disabled:cursor-not-allowed text-sm">
                                    Attiva Server
                                </button>
                            )}
                            {isAndroidPlatform() && <p className="text-[10px] text-red-400/50 mt-[-5px]">Non disponibile su Android</p>}
                        </div>
                    )}

                    {/* CLIENT TAB */}
                    {activeTab === 'client' && (
                        <div className={`flex flex-col gap-4 items-center text-center${compactClient ? ' landscape:gap-2.5' : ''}`}>
                             <div className={`flex items-center justify-center w-12 h-12 bg-slate-800 rounded-full mb-1${compactClient ? ' landscape:w-9 landscape:h-9 landscape:mb-0' : ''}`}>
                                <Smartphone className={`w-6 h-6 text-slate-500${compactClient ? ' landscape:w-5 landscape:h-5' : ''}`} />
                             </div>
                             
                             <div className={`w-full space-y-3${compactClient ? ' landscape:space-y-2' : ''}`}>
                                 <div>
                                     <label className="block text-left text-[10px] text-slate-500 font-bold uppercase mb-1.5">{t.client_ip_label}</label>
                                     <input 
                                        type="text" 
                                        value={inputIP}
                                        onChange={(e) => setInputIP(e.target.value)}
                                        placeholder="192.168.1.xxx"
                                        className="w-full bg-slate-800 border-2 border-slate-700 focus:border-indigo-500 rounded-xl px-3 py-2 text-white font-mono text-base text-center tracking-wide outline-none transition-colors"
                                        disabled={sync.status === 'connected'}
                                     />
                                 </div>
                                 
                                 {/* PIN INPUT FOR CLIENT */}
                                 {sync.status !== 'connected' && (
                                     <div>
                                         <label className="block text-left text-[10px] text-slate-500 font-bold uppercase mb-1.5">{t.client_pin_label}</label>
                                         <div className="relative">
                                             <div className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500">
                                                 <Lock className="w-4 h-4" />
                                             </div>
                                             <input 
                                                type="text"
                                                inputMode="numeric" 
                                                pattern="[0-9]*"
                                                autoComplete="off"
                                                value={clientPin}
                                                onChange={(e) => onChangeClientPin && onChangeClientPin(e.target.value)}
                                                placeholder="****"
                                                className="w-full bg-slate-800 border border-slate-700 focus:border-emerald-500 rounded-xl pl-10 pr-3 py-2 text-white font-mono text-base tracking-widest outline-none transition-colors"
                                             />
                                         </div>
                                     </div>
                                 )}
                             </div>
                             
                             {/* SAVED IPS */}
                             {!sync.connectedIP && savedIPs.length > 0 && (
                                 <div className="w-full flex flex-wrap gap-2 justify-center">
                                     {savedIPs.map((ip, i) => (
                                         <button 
                                            key={i}
                                            onClick={() => setInputIP(ip)}
                                            className="px-2 py-1 bg-slate-800 border border-slate-700 rounded-md text-[10px] text-slate-400 hover:text-white hover:border-indigo-500 transition-colors flex items-center gap-1"
                                         >
                                             <History className="w-3 h-3" /> {ip}
                                         </button>
                                     ))}
                                 </div>
                             )}

                             {connectedClient ? (
                                 <div className={`w-full flex flex-col gap-3${compactClient ? ' landscape:gap-2' : ''}`}>
                                     {/* DEVICE NAME INFO */}
                                     <div className="bg-slate-800/30 rounded-lg p-2 border border-slate-700/50 flex items-center justify-center gap-2">
                                          <UserCircle className="w-4 h-4 text-emerald-400" />
                                          <span className="text-xs text-slate-300">Connesso come: <b>{clientName}</b></span>
                                     </div>

                                     {/* READ ONLY STATUS INDICATOR */}
                                     {sync.clientPermissionMode === 'chat' && (
                                         <div className="bg-indigo-900/30 border border-indigo-500/30 rounded-lg p-2 flex items-center justify-center gap-2">
                                             <MessageSquare className="w-4 h-4 text-indigo-400" />
                                             <span className="text-xs font-bold text-indigo-300 uppercase">Modalità Solo Chat Attiva</span>
                                         </div>
                                     )}
                                     {sync.clientPermissionMode.startsWith('pad') && (
                                         <div className="bg-orange-900/30 border border-orange-500/30 rounded-lg p-2 flex items-center justify-center gap-2">
                                             <MessageSquare className="w-4 h-4 text-orange-400" />
                                             <span className="text-xs font-bold text-orange-300 uppercase">{sync.clientPermissionMode === 'pad-script' ? 'PAD Copione' : sync.clientPermissionMode === 'pad-both' ? 'PAD SFX e Copione' : 'Modalità Solo Pad Attiva'}</span>
                                         </div>
                                     )}

                                     {/* DOWNLOAD SECTION (Only if tracks present) */}
                                     {sync.permissionConfirmed && (padDownloadRequired || songs.length > 0 || (sync.clientPermissionMode.startsWith('pad') && (sfx.some(item => item && (item.path || item.url)) || sync.remoteScript || downloadStatusText))) && onDownloadRequest && (
                                         <div className={`bg-slate-800/50 rounded-xl p-3 border border-slate-700/50${compactClient ? ' landscape:py-2' : ''}`}>
                                              <p className="text-[10px] text-slate-500 mb-2 leading-tight">{padDownloadRequired ? 'Scarica le risorse della connessione per accedere al PAD.' : t.download_info}</p>
                                              
                                              {isDownloading ? (
                                                  <div className="w-full">
                                                      <div className="flex justify-between text-[10px] text-emerald-400 font-bold uppercase mb-1">
                                                          <span>{downloadStatusText || t.download_progress}</span>
                                                          <span>{downloadProgress}%</span>
                                                      </div>
                                                      <div className="h-2 bg-slate-700 rounded-full overflow-hidden">
                                                          <div className="h-full bg-emerald-500 transition-all duration-300" style={{ width: `${downloadProgress}%` }} />
                                                      </div>
                                                  </div>
                                              ) : (
                                                  <button 
                                                    onClick={onDownloadRequest}
                                                    className={'w-full py-2 rounded-lg font-bold text-xs flex items-center justify-center gap-2 border transition-colors ' +
                                                        (padDownloadRequired ? 'bg-amber-400 border-amber-300 text-slate-950 hover:bg-amber-300'
                                                            : 'bg-slate-700 hover:bg-slate-600 text-indigo-300 border-slate-600 hover:border-indigo-500')}
                                                  >
                                                      <DownloadCloud className="w-4 h-4" /> {padDownloadRequired ? 'Scarica risorse' : t.btn_download_media}
                                                  </button>
                                              )}
                                              {downloadStatusText && !isDownloading && <p className={`text-[10px] mt-2 font-bold ${errorDetails.length > 0 ? 'text-red-400' : padDownloadRequired ? 'text-amber-300' : 'text-emerald-400'}`}>{downloadStatusText}</p>}
                                              
                                              {errorDetails.length > 0 && !isDownloading && (
                                                  <button 
                                                      onClick={onShowErrorDialog}
                                                      className="mt-2 text-[10px] text-red-300 underline hover:text-white"
                                                  >
                                                      Visualizza Dettagli Errori ({errorDetails.length})
                                                  </button>
                                              )}
                                         </div>
                                     )}

                                     <div className={`flex gap-2 w-full mt-2${compactClient ? ' landscape:hidden' : ''}`}>
                                         {clientActions}
                                     </div>
                                 </div>
                             ) : (
                                 <button onClick={() => sync.connectToMaster(inputIP, clientPin, clientName)} className="w-full py-3 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl font-bold transition-all shadow-lg shadow-emerald-900/20 flex items-center justify-center gap-2 text-sm mt-2">
                                     {sync.status === 'connecting' && <Loader2 className="w-4 h-4 animate-spin" />}
                                     {t.btn_connect}
                                 </button>
                             )}
                             
                             {sync.status === 'error' && (
                                 <p className="text-xs text-red-400 font-bold animate-pulse">
                                     {t.sync_error} / {t.status_disconnected}
                                 </p>
                             )}
                        </div>
                    )}
                </div>
                {compactClient && connectedClient && (
                    <div className="hidden landscape:flex shrink-0 gap-2 px-4 py-2 border-t border-slate-800 bg-slate-900">
                        {clientActions}
                    </div>
                )}
            </div>
        </div>
    );
};

export default NetworkModal;
