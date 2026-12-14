
import React, { useState, useCallback, useRef, useEffect, useLayoutEffect, lazy, Suspense } from 'react';
import { Song, SfxItem, AppMode, Language } from './types';
import FileLoader from './components/FileLoader';
import PlaylistView from './components/PlaylistView';
import PlayerControls from './components/PlayerControls';
import Waveform from './components/Waveform';
import SfxEditor, { type SfxEditorHandle } from './components/SfxEditor';
import SfxPlaybackIndicator from './components/SfxPlaybackIndicator';
import NotesPanel from './components/NotesPanel';
import { AlertTriangle, Scissors, Zap, Wind, MapPin, Save, RefreshCcw, Plus, Minus, PlayCircle, PauseCircle, StickyNote, Edit2, X, Pause, SignalHigh, GripVertical, Wifi, Phone, PhoneCall, PhoneIncoming, Send, Volume2, Play, Type } from 'lucide-react';
import { Capacitor } from '@capacitor/core';
import { Filesystem, Directory, Encoding, FileInfo } from '@capacitor/filesystem';
import { translations } from './translations';
import { 
    formatTimeDetail, 
    parseManualTime, 
    removeExtension,
    isElectron,
    extractFileName,
    formatPathForSaving,
    normalizePath,
    isAndroidPlatform
} from './utils/platformUtils';
import { useWindowsColumns } from './hooks/useWindowsColumns';
import { useAudioPlayer } from './hooks/useAudioPlayer';
import { usePlaylistManager } from './hooks/usePlaylistManager';
import { useShowLogger } from './hooks/useShowLogger'; 
import { canReadPadScript, isRemotePad } from './electron/remotePadPermissions.mjs';
import { downloadRemotePdf, type LocalRemotePdf } from './utils/remotePdfDownload';
import { useRemoteSync } from './hooks/useRemoteSync'; 
import { writeTextFile, readTextFile, addPlaylistToHistory, saveDownloadedAssetUniversal } from './utils/filesystemUtils'; 
import { sfxFileIsMissing, sfxIsPlayable, trackIsPlayable } from './utils/mediaAvailability';
import { downloadRemoteAssets, getRemoteAssetCollisions, remoteAssetKey } from './utils/remoteAssetDownload';
import { getSfxRemaining, getSfxSegment, releaseSfxAudio, SfxPlayback, startPlaybackStateBroadcast } from './utils/sfxPlayback';
import { windowsAudioSelection } from './utils/windowsAudioSelection';
import { ATZ_PATH_KIND, atzCurrentSavePath, fileReference, parseAtz, type AtzScript, type ParsedAtz } from './utils/atzFormat';
import { ATZ_RESOLUTION, describeAtzLoadIssue, getAtzLoadAdapter, getAtzLoadContext, resolvedAtzFile, resolvePlaylistForLoad } from './utils/atzPlaylistLoad';
import { resolveAtzPath } from './utils/atzPathResolver';
import { prepareAtzSave, type AtzSaveSnapshot } from './utils/atzPlaylistSave';
import { EstraiName, EstraiPath, windowsPlaylistPath } from './utils/windowsFileUtils';
import { androidPlaylistLocation, ASSETS_FOLDER } from './utils/androidFileUtils';
import { AppGlobals } from './globals'; 

// --- IMPORT MODALS ---
import ConfirmModal from './components/modals/ConfirmModal';
import SaveSuccessModal from './components/modals/SaveSuccessModal';
import InfoModal from './components/modals/InfoModal';
import SettingsModal from './components/modals/SettingsModal'; 
import RawEditorModal from './components/modals/RawEditorModal';
import NoteModal from './components/modals/NoteModal';
import TimeEditModal from './components/modals/TimeEditModal';
import NetworkModal from './components/modals/NetworkModal';
import { SfxPad } from './components/SfxPad';
import ChatModal from './components/modals/ChatModal'; 
import RenameModal from './components/modals/RenameModal';
import WorkspaceAssociationModal from './components/modals/WorkspaceAssociationModal';
import ScriptPanel from './components/ScriptPanel'; 
import { ExternalLink } from 'lucide-react';
import { APP_VERSION } from './version';

const AndroidPdfPanel = import.meta.env.MODE === 'windows' ? null : lazy(() => import('./components/AndroidPdfPanel'));

function remoteScriptPath(script: AtzScript | null | undefined) {
    const resolution = resolvedAtzFile(script);
    if (resolution?.status === 'found') return resolution.physicalPath;
    return !resolution && script?.file.kind === 'absolute' ? script.file.path : undefined;
}

const App: React.FC = () => {
  // LANGUAGE STATE
  const [language, setLanguage] = useState<Language>('it');
  const [settingsModalOpen, setSettingsModalOpen] = useState(false); 
  const windowsPdfScript = isElectron() && /Windows NT/i.test(navigator.userAgent);
  const pdfPlaylistSession = useRef(0);
  const pdfPlaylistChanging = useRef(false);
  const [pdfScriptPaused, setPdfScriptPaused] = useState(false);

  useEffect(() => {
      const electron = window.electronAPI;
      if (!windowsPdfScript || !electron) return;
      let active = true;
      let updated = false;
      const unsubscribe = electron.onPdfScriptPaused(paused => {
          updated = true;
          setPdfScriptPaused(paused);
      });
      void electron.isPdfScriptPaused().then(paused => {
          if (active && !updated) setPdfScriptPaused(paused);
      }).catch(console.error);
      return () => { active = false; unsubscribe(); };
  }, [windowsPdfScript]);

  const beginPdfPlaylistSession = useCallback(async () => {
      if (!windowsPdfScript) return true;
      if (pdfPlaylistChanging.current) return false;
      pdfPlaylistChanging.current = true;
      try {
          const session = await window.electronAPI?.newPdfPlaylist();
          if (session === null || session === undefined) return false;
          pdfPlaylistSession.current = session;
          return true;
      } catch (error) {
          console.error('Cambio scaletta PDF:', error);
          window.alert('Impossibile completare il cambio di scaletta.');
          return false;
      } finally {
          pdfPlaylistChanging.current = false;
      }
  }, [windowsPdfScript]);

  function showPdfScript() {
      void window.electronAPI?.showPdfScript().catch(error => {
          console.error('Apertura copione PDF:', error);
          window.alert('Impossibile aprire il visualizzatore PDF.');
      });
  }
  const [scriptPanelOpen, setScriptPanelOpen] = useState(false); // NEW STATE FOR SCRIPT PANEL
  const [loadedScriptHtml, setLoadedScriptHtml] = useState<string>(''); // NEW STATE FOR LOADED SCRIPT
  const t = translations[language];

  // --- SETTINGS STATE ---
  const [enableNetwork, setEnableNetwork] = useState(true);
  const [enableBeep, setEnableBeep] = useState(false); 
  const [callTimeout, setCallTimeout] = useState(20);
  
  // NEW V2.4 SECURITY SETTINGS
  const [serverPin, setServerPin] = useState(""); 
  const [clientName, setClientName] = useState("Tablet Remoto"); 
  const [clientPin, setClientPin] = useState(""); 

  // --- GLOBAL FADE SETTINGS ---
  const [globalFadeDuration, setGlobalFadeDuration] = useState<number>(2.5); // Default manual fade

  // Load Settings from LocalStorage
  useEffect(() => {
      try {
          const s = localStorage.getItem('regia_settings');
          if (s) {
              const parsed = JSON.parse(s);
              if (parsed.enableNetwork !== undefined) setEnableNetwork(parsed.enableNetwork);
              if (parsed.enableBeep !== undefined) setEnableBeep(parsed.enableBeep);
              if (parsed.callTimeout !== undefined) setCallTimeout(parsed.callTimeout);
              if (parsed.language) setLanguage(parsed.language);
              
              if (parsed.serverPin !== undefined) setServerPin(parsed.serverPin);
              if (parsed.clientName !== undefined) setClientName(parsed.clientName);
              if (parsed.clientPin !== undefined) setClientPin(parsed.clientPin);
              if (parsed.globalFadeDuration !== undefined) setGlobalFadeDuration(parsed.globalFadeDuration);
          }
      } catch (e) {}
  }, []);

  // Save Settings
  const saveSettings = (updates: any) => {
      const newState = { 
          enableNetwork, enableBeep, callTimeout, language,
          serverPin, clientName, clientPin, globalFadeDuration,
          ...updates 
      };
      localStorage.setItem('regia_settings', JSON.stringify(newState));
  };

  // PLATFORM CHECK FOR RESIZE / HEIGHT
  const [isAndroid, setIsAndroid] = useState(false);
  useEffect(() => {
    setIsAndroid(Capacitor.getPlatform() === 'android');
  }, []);

  // --- RESIZABLE COLUMNS STATE ---
  const [leftPanelWidth, setLeftPanelWidth] = useState(40); // Initial 40%
  const isDragging = useRef(false);

  // --- DRAG HANDLERS ---
  const handleDragStart = useCallback((e: React.MouseEvent | React.TouchEvent) => {
      isDragging.current = true;
      document.body.style.userSelect = 'none';
  }, []);

  const handleDragMove = useCallback((e: MouseEvent | TouchEvent) => {
      if (!isDragging.current) return;
      let clientX;
      if (window.TouchEvent && e instanceof TouchEvent) {
          clientX = e.touches[0].clientX;
      } else if (e instanceof MouseEvent) {
          clientX = e.clientX;
      } else { return; }

      const windowWidth = window.innerWidth;
      const effectiveWidth = isAndroid ? windowWidth : Math.min(windowWidth, windowWidth * 0.8);

      let newWidthPct = (clientX / effectiveWidth) * 100;
      if (newWidthPct < 25) newWidthPct = 25;
      if (newWidthPct > 50) newWidthPct = 50; 
      setLeftPanelWidth(newWidthPct);
  }, [isAndroid]);

  const handleDragEnd = useCallback(() => {
      isDragging.current = false;
      document.body.style.userSelect = '';
  }, []);

  useEffect(() => {
      window.addEventListener('mousemove', handleDragMove);
      window.addEventListener('mouseup', handleDragEnd);
      window.addEventListener('touchmove', handleDragMove);
      window.addEventListener('touchend', handleDragEnd);
      return () => {
          window.removeEventListener('mousemove', handleDragMove);
          window.removeEventListener('mouseup', handleDragEnd);
          window.removeEventListener('touchmove', handleDragMove);
          window.removeEventListener('touchend', handleDragEnd);
      };
  }, [handleDragMove, handleDragEnd]);

  // --- HOOK: DATA MANAGEMENT ---
  const { state: playlistState, actions: playlistActions } = usePlaylistManager();
  const setPlaylistScript = playlistActions.setScript;

  useEffect(() => {
      if (!windowsPdfScript) return;
      return window.electronAPI?.onPdfScriptOpened((file, session) => {
          if (session !== pdfPlaylistSession.current) return;
          setPlaylistScript(previous => {
              const resolved = resolvedAtzFile(previous);
              const current = resolved?.status === 'found' ? resolved.physicalPath : previous?.file.path;
              const normalize = (path: string) => path.replace(/\\/g, '/').toLowerCase();
              if (current && normalize(current) === normalize(file)) return previous;
              return { file: { kind: 'absolute', path: file } };
          });
      });
  }, [setPlaylistScript, windowsPdfScript]);

  // EDITING STATE
  const [selectedSfxIndex, setEditingSfxIndex] = useState<number | null>(null);
  const sfxEditorRef = useRef<SfxEditorHandle>(null);
  const [playbackSource, setPlaybackSource] = useState<'html5' | 'waveform'>('html5');
  const [appMode, setAppMode] = useState<AppMode>('editing');
  const [showWaveform, setShowWaveform] = useState(true); 
  const [isSfxPadMode, setIsSfxPadMode] = useState(false);
  const [isCompactView, setIsCompactView] = useState(false);
  const [activeSfxIndices, setActiveSfxIndices] = useState<Set<number>>(new Set());
  const [sfxProgressMap, setSfxProgressMap] = useState<{[index: number]: number}>({});
  const [sfxMasterVolume, setSfxMasterVolume] = useState<number>(1.0);
  const [sfxDurations, setSfxDurations] = useState<{ [index: number]: number }>({});
  const [remoteSfxDurations, setRemoteSfxDurations] = useState<{ [index: number]: number }>({});
  const [sfxPlayback] = useState(() => new SfxPlayback({
      onActive: (index, active) => setActiveSfxIndices(previous => {
          const next = new Set(previous);
          if (active) next.add(index);
          else next.delete(index);
          return next;
      }),
      onDuration: (index, duration) => setSfxDurations(previous => ({ ...previous, [index]: duration })),
      onError: (index, error) => console.error(`SFX ${index + 1} error`, error),
  }));
  const sfxLoadRevision = playlistActions.getLoadRevision();
  useLayoutEffect(() => () => sfxPlayback.stopAll(), [sfxPlayback, sfxLoadRevision]);

  const sfxUrls = JSON.stringify(playlistState.sfxItems.map(item => item?.url || ''));
  
  useEffect(() => {
      const urls: string[] = JSON.parse(sfxUrls);
      let cancelled = false;
      let cancelProbe: (() => void) | undefined;
      setSfxDurations({});
      const loadMetadataSequentially = async () => {
          for (const [index, url] of urls.entries()) {
              if (cancelled) break;
              if (!url) continue;
              await new Promise<void>(resolve => {
                  const audio = new Audio();
                  const finish = () => {
                      clearTimeout(timeout);
                      audio.onloadedmetadata = null;
                      audio.onerror = null;
                      cancelProbe = undefined;
                      releaseSfxAudio(audio);
                      resolve();
                  };
                  const timeout = setTimeout(finish, 1000);
                  cancelProbe = finish;
                  audio.onloadedmetadata = () => {
                      const duration = audio.duration;
                      if (Number.isFinite(duration)) setSfxDurations(previous => ({ ...previous, [index]: duration }));
                      finish();
                  };
                  audio.onerror = finish;
                  audio.preload = 'metadata';
                  audio.src = url;
              });
          }
      };
      const delay = setTimeout(() => void loadMetadataSequentially(), 500);
      return () => {
          cancelled = true;
          clearTimeout(delay);
          cancelProbe?.();
      };
  }, [sfxUrls, sfxLoadRevision]);

  const [lastExplorerPath, setLastExplorerPath] = useState<string>('');

  // --- LOGGER HOOK ---
  const { logEvent } = useShowLogger({
      appMode,
      playlistFileName: playlistState.sourceFileName,
      playlistPath: playlistState.sourceFilePath,
      playlistDirectory: playlistState.sourceDirectory
  });

  // --- LOG FILE EXISTENCE STATE ---
  const [logFileExists, setLogFileExists] = useState(false);
  
  // --- TIMER STATE ---
  const showStartTimeRef = useRef<number | null>(null);
  const [showStartTime, setShowStartTime] = useState<number | null>(null); // State synced with ref for UI
  const [showEndTime, setShowEndTime] = useState<number | null>(null);
  
  const trackStartTimeRef = useRef<number | null>(null);

  const checkLogFileExistence = async () => {
      const logPath = AppGlobals.Playlistpath;
      const logFileName = "Log_" + AppGlobals.Playlistfilename;
      
      if (!logPath || !AppGlobals.Playlistfilename) {
          setLogFileExists(false);
          return;
      }
      
      let fullLogPath = logPath;
      if (fullLogPath && !fullLogPath.endsWith('/') && !fullLogPath.endsWith('\\')) {
           fullLogPath += '/';
      }
      fullLogPath += logFileName;

      if (isAndroid) {
          try {
             await Filesystem.stat({
                 path: logFileName, 
                 directory: playlistState.sourceDirectory 
             });
             setLogFileExists(true);
          } catch {
             setLogFileExists(false);
          }
      } else {
          if (window.electronAPI && window.electronAPI.exists) {
              const exists = await window.electronAPI.exists(fullLogPath);
              setLogFileExists(exists);
          } else {
              setLogFileExists(false);
          }
      }
  };

  // --- HELPER: FORMAT TRACK DETAILS ---
  const getTrackDetails = (item: Song | SfxItem) => {
      const vol = Math.round((item.customGain || 1.0) * 100);
      const markIn = item.trimStart ? formatTimeDetail(item.trimStart) : "0";
      const markOut = item.trimEnd ? formatTimeDetail(item.trimEnd) : "End";
      const fade = item.hasFadeOut ? `SI (${item.fadeOutDuration || 5}s)` : "NO";
      return `(mark-in: ${markIn}; mark-out: ${markOut}; fade: ${fade}; volume: ${vol}%)`;
  };

  // PICKER MODAL STATE
  const [pickerState, setPickerState] = useState<{isOpen: boolean; target: 'track' | 'sfx' | 'relink' | 'save' | 'save_config' | 'load'; index?: number}>({isOpen: false, target: 'track'});

  // Modals
  const [confirmModal, setConfirmModal] = useState<{isOpen: boolean; title: string; message: string; action: () => void; confirmText?: string; cancelText?: string}>({isOpen: false, title: '', message: '', action: () => {}});
  const [saveSuccessModal, setSaveSuccessModal] = useState({ isOpen: false, location: '', fileName: '' });
  const [timeEditModal, setTimeEditModal] = useState<{isOpen: boolean; type: 'start'|'end'|'duration'|'fade_auto'|'fade_manual'|null; value: number}>({isOpen: false, type: null, value: 0});
  const [noteModalOpen, setNoteModalOpen] = useState(false); 
  const [infoModalOpen, setInfoModalOpen] = useState(false);
  const [rawEditorOpen, setRawEditorOpen] = useState(false);
  const [logViewerOpen, setLogViewerOpen] = useState(false); 
  const [networkModalOpen, setNetworkModalOpen] = useState(false);
  const padDownloadGate = useRef<{ key: string | null; waiting: boolean }>({ key: null, waiting: false });
  
  // NEW: Rename Modal State
  const [renameModal, setRenameModal] = useState<{isOpen: boolean, index: number, name: string, type?: 'song'|'sfx'}>({isOpen: false, index: -1, name: '', type: 'song'});

  const [logContent, setLogContent] = useState(""); 
  const playlistWriteQueue = useRef<Promise<void>>(Promise.resolve());
  
  // STATE: Store remote master path for download
  const [remoteMasterPath, setRemoteMasterPath] = useState<string | undefined>(undefined);

  // --- DOWNLOAD STATE (Moved from NetworkModal) ---
  const [isDownloading, setIsDownloading] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState(0); 
  const [downloadStatusText, setDownloadStatusText] = useState("");
  const [errorDetails, setErrorDetails] = useState<string[]>([]);
  const [showErrorDialog, setShowErrorDialog] = useState(false);

  const waveSeekRequestRef = useRef<number | null>(null);
  const localSaveBtnRef = useRef<HTMLButtonElement>(null);
  const windowsFileInputRef = useRef<HTMLInputElement>(null); 
  const windowsTrackBatchId = useRef(0);
  
  const useDedicatedSfxEditor = !isAndroidPlatform() && isElectron() && /Windows NT/i.test(navigator.userAgent);
  const editingSfxIndex = useDedicatedSfxEditor ? null : selectedSfxIndex;
  const dedicatedSfx = useDedicatedSfxEditor && appMode === 'editing' && selectedSfxIndex !== null
      ? playlistState.sfxItems[selectedSfxIndex]
      : undefined;
  const isDedicatedSfxOpen = Boolean(dedicatedSfx && sfxIsPlayable(dedicatedSfx));
  const editingTarget = editingSfxIndex !== null 
      ? playlistState.sfxItems[editingSfxIndex] 
      : playlistState.songs[playlistState.currentIndex];
      
  const hasTarget = editingSfxIndex === null ? trackIsPlayable(editingTarget as Song) : sfxIsPlayable(editingTarget as SfxItem);

  // ===========================================================================
  //  CHAT & CALL LOGIC
  // ===========================================================================
  const [callStatus, setCallStatus] = useState<'idle' | 'calling' | 'ringing' | 'connected'>('idle');
  const [isChatOpen, setIsChatOpen] = useState(false);
  const [chatPinned, setChatPinned] = useState(false);
  const [chatMessages, setChatMessages] = useState<{ text: string, sender?: string, isMe: boolean, time: number }[]>([]);
  const callTimerRef = useRef<any>(null);
  const ringIntervalRef = useRef<any>(null);

  // ===========================================================================
  //  NOTES PINNING LOGIC
  // ===========================================================================
  const [notesPinned, setNotesPinned] = useState(false);
  const [workspaceNameOpen, setWorkspaceNameOpen] = useState(false);
  const [workspaceAssociationOpen, setWorkspaceAssociationOpen] = useState(false);

  const playPhoneRing = () => {
     if (!enableBeep) return;
     try {
         const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
         const t = ctx.currentTime;
         const osc = ctx.createOscillator();
         const gain = ctx.createGain();
         osc.connect(gain);
         gain.connect(ctx.destination);
         osc.type = 'sine';
         osc.frequency.setValueAtTime(600, t);
         osc.frequency.exponentialRampToValueAtTime(800, t + 0.1); 
         osc.frequency.setValueAtTime(600, t + 0.2);
         osc.frequency.exponentialRampToValueAtTime(800, t + 0.3);
         gain.gain.setValueAtTime(0, t);
         gain.gain.linearRampToValueAtTime(0.5, t + 0.05);
         gain.gain.setValueAtTime(0.5, t + 0.35);
         gain.gain.linearRampToValueAtTime(0, t + 0.4);
         osc.start(t);
         osc.stop(t + 0.5);
     } catch (e) { console.error("Ring Error", e); }
  };

  const startRinging = useCallback(() => {
      if (ringIntervalRef.current) clearInterval(ringIntervalRef.current);
      playPhoneRing();
      ringIntervalRef.current = setInterval(playPhoneRing, 3000);
  }, [enableBeep]);

  const stopRinging = useCallback(() => {
      if (ringIntervalRef.current) {
          clearInterval(ringIntervalRef.current);
          ringIntervalRef.current = null;
      }
  }, []);

  useEffect(() => {
      if (callStatus === 'ringing') {
          startRinging();
      } else {
          stopRinging();
      }
      return () => stopRinging();
  }, [callStatus, startRinging, stopRinging]);

  const handleChatAction = useCallback((action: 'CALL' | 'ANSWER' | 'END' | 'SEND', payload?: string) => {}, []);

  const clearCallTimer = () => {
      if (callTimerRef.current) {
          clearTimeout(callTimerRef.current);
          callTimerRef.current = null;
      }
  };

  const handleTrackEnd = useCallback(() => {
      if (appMode === 'presentation' && trackStartTimeRef.current) {
          const durationMs = Date.now() - trackStartTimeRef.current;
          const min = Math.floor(durationMs / 60000);
          const sec = Math.floor((durationMs % 60000) / 1000);
          logEvent(`termine traccia ${playlistState.currentIndex + 1}`, `[${min}' ${sec}"]`);
          trackStartTimeRef.current = null;

          if (playlistState.currentIndex >= playlistState.songs.length - 1) {
              if (showStartTimeRef.current) {
                   const totalMs = Date.now() - showStartTimeRef.current;
                   const h = Math.floor(totalMs / 3600000);
                   const m = Math.floor((totalMs % 3600000) / 60000);
                   const s = Math.floor((totalMs % 60000) / 1000);
                   logEvent("termine Scaletta-Fine spettacolo", `Durata totale: [${h}:${m.toString().padStart(2,'0')}:${s.toString().padStart(2,'0')}]`);
                   
                   // FREEZE TIMER
                   setShowEndTime(Date.now());
              } else {
                   logEvent("termine Scaletta-Fine spettacolo", "");
              }
          }
      }

      if (editingSfxIndex === null) {
          const currentId = playlistState.songs[playlistState.currentIndex]?.id;
          if (currentId) playlistActions.markAsPlayed(currentId);
          if (appMode === 'presentation') {
               playlistActions.nextSong();
          }
      } 
  }, [appMode, playlistState.currentIndex, playlistState.songs, editingSfxIndex, playlistActions, logEvent]);

  // --- USE AUDIO PLAYER HOOK ---
  const { state: playerState, controls: audioControls, audioRef } = useAudioPlayer({
      targetItem: editingTarget,
      playbackSource: playbackSource,
      onTrackEnd: handleTrackEnd,
      isAndroid
  });

  // --- NEW: REPOSITIONING HANDLER ---
  const handleRepositionRequest = (index: number) => {
      if (playerState.isPlaying) {
          // If playing, we log the attempt but do NOT perform action
          logEvent("Tentativo Riposizionamento", "Negato: Riproduzione in corso", true);
          return;
      }

      setConfirmModal({
          isOpen: true,
          title: t.reposition_title,
          message: t.reposition_msg.replace('{song}', playlistState.songs[index].title),
          confirmText: t.btn_confirm,
          cancelText: t.btn_cancel,
          action: () => {
              // 1. Move Index
              playlistActions.setCurrentIndex(index);
              // 2. Clear Played Status for this and future
              playlistActions.rewindPlayedStatus(index);
              // 3. Log
              logEvent("Riposizionamento Manuale", `Salto alla traccia ${index + 1}: ${playlistState.songs[index].title}`, true);
              setConfirmModal(prev => ({...prev, isOpen: false}));
          }
      });
  };

  const playlistDestinationExists = async (fullPath: string, directory?: Directory) => {
      if (!isAndroid) {
          return (await window.electronAPI?.exists(windowsPlaylistPath(fullPath))) ?? false;
      }
      try {
          await Filesystem.stat(androidPlaylistLocation(fullPath, directory));
          return true;
      } catch (error) {
          if ((error as { code?: string }).code === 'OS-PLUG-FILE-0008') return false;
          throw error;
      }
  };

  const enqueuePlaylistWrite = (operation: () => Promise<void>) => {
      const write = playlistWriteQueue.current.then(operation);
      playlistWriteQueue.current = write.catch(() => {});
      return write;
  };

  const associatePlaylistWorkspace = (workspace?: string) => {
      const electron = window.electronAPI;
      if (!windowsPdfScript || !electron) return;
      const revision = playlistActions.getLoadRevision();
      void enqueuePlaylistWrite(async () => {
          if (revision !== playlistActions.getLoadRevision()) return;
          const { path } = playlistActions.getPlaylistSource();
          if (path) await electron.associateWorkspace(windowsPlaylistPath(path), workspace);
          if (revision !== playlistActions.getLoadRevision()) return;
          playlistActions.setWorkspace(workspace);
          setWorkspaceAssociationOpen(false);
      }).catch(error => {
          if (revision === playlistActions.getLoadRevision()) {
              window.alert('Impossibile aggiornare il Workspace. ' + (error as Error).message);
          }
      });
  };

  const writePlaylist = (fullPath: string, snapshot: AtzSaveSnapshot, directory?: Directory, legacySource?: string) => {
      const revision = playlistActions.getLoadRevision();
      const fileName = EstraiName(fullPath);
      return enqueuePlaylistWrite(async () => {
          if (revision !== playlistActions.getLoadRevision()) throw new Error('La scaletta attiva \u00e8 cambiata.');
          const source = playlistActions.getPlaylistSource();
          const [sourceContext, destinationContext] = await Promise.all([
              getAtzLoadContext(isAndroid, source.path ?? undefined, source.directory),
              getAtzLoadContext(isAndroid, fullPath, directory)
          ]);
          let workspace = playlistActions.getWorkspace();
          if (source.path && /\.atz$/i.test(source.path) && await playlistDestinationExists(source.path, source.directory)) {
              const sourceContent = isAndroid
                  ? (await Filesystem.readFile({ ...androidPlaylistLocation(source.path, source.directory), encoding: Encoding.UTF8 })).data
                  : await window.electronAPI?.readFile(windowsPlaylistPath(source.path));
              if (typeof sourceContent === 'string') workspace = parseAtz(sourceContent, isAndroid).workspace;
          }
          const prepared = await prepareAtzSave({ ...snapshot, workspace }, sourceContext, destinationContext, getAtzLoadAdapter(isAndroid), isAndroid);
          const { content } = prepared;
          parseAtz(content, isAndroid);
          if (legacySource && legacySource !== fullPath && await playlistDestinationExists(fullPath, directory)) {
              throw new Error(t.overwrite_playlist_message.replace('{path}', fullPath));
          }
          if (revision !== playlistActions.getLoadRevision()) throw new Error('La scaletta attiva \u00e8 cambiata.');
          if (isAndroid) {
              await Filesystem.writeFile({
                  ...androidPlaylistLocation(fullPath, directory), data: content, encoding: Encoding.UTF8
              });
          } else if (window.electronAPI) {
              await window.electronAPI.writeFile(windowsPlaylistPath(fullPath), content);
          } else {
              await writeTextFile(fullPath, fileName, content, directory);
          }
          if (revision !== playlistActions.getLoadRevision()) return;
          playlistActions.setSourceFileName(fileName);
          playlistActions.setPlaylistSource(fullPath, directory);
          playlistActions.applySavedReferences(snapshot, prepared.snapshot);
          AppGlobals.Fullname = fullPath;
          AppGlobals.Playlistpath = EstraiPath(fullPath);
          if (AppGlobals.Playlistpath && !AppGlobals.Playlistpath.endsWith('/')) AppGlobals.Playlistpath += '/';
          AppGlobals.Playlistfilename = fileName;
          AppGlobals.PlaylistLog = AppGlobals.Playlistpath + 'Log_' + fileName;
          await addPlaylistToHistory(fileName, fullPath);
      });
  };

  const handleSaveScript = async (html: string, pos: {x: number, y: number}, size: {width: number, height: number}, isAutoSave: boolean = false) => {
      const isRealWeb = Capacitor.getPlatform() === 'web' && !isElectron();
      const baseName = removeExtension(AppGlobals.Playlistfilename || "unnamed");
      const fileName = `${baseName}_copione.html`;
      
      const revision = playlistActions.getLoadRevision();
      let fullPathForPlaylist = "";

      if (isRealWeb) {
           const blob = new Blob([html], { type: 'text/html' });
           const url = URL.createObjectURL(blob);
           const a = document.createElement('a');
           a.href = url;
           a.download = fileName;
           document.body.appendChild(a);
           a.click();
           document.body.removeChild(a);
           URL.revokeObjectURL(url);
           if (!isAutoSave) setSaveSuccessModal({ isOpen: true, location: 'Download Browser', fileName });
           // Web doesn't have a reliable full absolute path, we'll try to use previous path if applicable.
           fullPathForPlaylist = fileName;
      } else {
           if (isAndroid) {
               try {
                   const dir = playlistState.sourceDirectory || Directory.ExternalStorage;
                   const p = playlistState.sourceFilePath ? playlistState.sourceFilePath.substring(0, playlistState.sourceFilePath.lastIndexOf('/')) : '';
                   const fullPath = p ? `${p}/${fileName}` : fileName;
                   await Filesystem.writeFile({
                       ...androidPlaylistLocation(fullPath, dir),
                       data: html,
                       encoding: Encoding.UTF8
                   });
                   if (!isAutoSave) setSaveSuccessModal({ isOpen: true, location: `Android: ${fullPath}`, fileName });
                   fullPathForPlaylist = fullPath;
               } catch(e:any) {
                   if (!isAutoSave) alert("Errore salvataggio copione: " + e.message);
                   return;
               }
           } else if (isElectron()) {
               try {
                   const electron = (window as any).electronAPI;
                   const dir = AppGlobals.Playlistpath || (await electron.getPath('downloads')).replace(/\\/g, '/');
                   const fullPath = `${dir}/${fileName}`.replace(/\/\//g, '/');
                   await electron.writeFile(fullPath, html);
                   if (!isAutoSave) setSaveSuccessModal({ isOpen: true, location: fullPath, fileName });
                   fullPathForPlaylist = fullPath;
               } catch (e: any) {
                   if (!isAutoSave) alert("Errore salvataggio copione: " + e.message);
                   return;
               }
           }
      }

      if (revision !== playlistActions.getLoadRevision()) return;
      const script: AtzScript = {
          file: fileReference(fullPathForPlaylist, isAndroid),
          window: { width: Math.round(size.width), height: Math.round(size.height), x: Math.round(pos.x), y: Math.round(pos.y) }
      };
      playlistActions.setScript(script);

      const source = playlistState.sourceFilePath;
      if (source && (isAndroid || isElectron())) {
          try {
              await writePlaylist(atzCurrentSavePath(source), playlistActions.captureSaveSnapshot(script), playlistState.sourceDirectory, source);
          } catch (error) {
              console.error("Autosave of playlist failed:", error);
              if (!isAutoSave) alert("Errore salvataggio scaletta: " + (error as Error).message);
          }
      }
  };

  const performPlay = useCallback((source: 'local' | 'remote' = 'local') => {
      if (hasTarget && (editingTarget as Song).type !== 'separator') {
          if (appMode === 'presentation' && editingSfxIndex === null) {
               if (playlistState.currentIndex === 0 && !showStartTimeRef.current) {
                   const now = Date.now();
                   showStartTimeRef.current = now;
                   // START TIMER
                   setShowStartTime(now);
                   setShowEndTime(null);
                   
                   logEvent("Inizio Spettacolo", "(Ho premuto play sulla prima traccia)", false, source === 'remote' ? "[client]" : "");
               }
               trackStartTimeRef.current = Date.now();
               const song = playlistState.songs[playlistState.currentIndex];
               if (song) {
                   logEvent(`avvio traccia ${playlistState.currentIndex + 1}`, `${song.title}; ${getTrackDetails(song)}`, false, source === 'remote' ? "[client]" : "");
               }
          }
          setPlaybackSource('html5');
          audioControls.play();
      }
  }, [hasTarget, editingTarget, appMode, editingSfxIndex, playlistState.currentIndex, playlistState.songs, logEvent, audioControls]);

  const performPause = useCallback((source: 'local' | 'remote' = 'local') => {
      if (appMode === 'presentation' && editingSfxIndex === null) {
          logEvent(`Traccia ${playlistState.currentIndex + 1}`, "Messa in Pausa", false, source === 'remote' ? "[client]" : "");
      }
      audioControls.pause();
  }, [appMode, editingSfxIndex, playlistState.currentIndex, logEvent, audioControls]);

  const performStop = useCallback((source: 'local' | 'remote' = 'local') => {
      if (appMode === 'presentation' && playerState.isPlaying && editingSfxIndex === null) {
          logEvent(`Traccia ${playlistState.currentIndex + 1}`, "Interrotta (STOP)", false, source === 'remote' ? "[client]" : "");
      }
      const startTime = audioControls.stop();
      if (appMode === 'presentation') {
           if (editingSfxIndex === null && playlistState.currentIndex < playlistState.songs.length) {
               playlistActions.nextSong();
           }
      } else {
           waveSeekRequestRef.current = startTime;
           setTimeout(() => { waveSeekRequestRef.current = null; }, 50);
      }
  }, [appMode, playerState.isPlaying, editingSfxIndex, playlistState.currentIndex, playlistState.songs.length, logEvent, audioControls, playlistActions]);

  const performManualFade = useCallback((source: 'local' | 'remote' = 'local') => {
      if (appMode === 'presentation' && editingSfxIndex === null) {
          logEvent(`Traccia ${playlistState.currentIndex + 1}`, `Fade manuale (${globalFadeDuration}s)`, false, source === 'remote' ? "[client]" : "");
      }
      // Pass stored global fade duration (in ms) to player
      audioControls.manualFade(globalFadeDuration * 1000);
  }, [appMode, editingSfxIndex, playlistState.currentIndex, logEvent, audioControls, globalFadeDuration]);

  const performNext = useCallback(() => {
      if (editingSfxIndex !== null) return;
      if (playlistActions.nextSong()) {
          audioControls.pause();
      }
  }, [editingSfxIndex, playlistActions, audioControls]);

  const performPrev = useCallback(() => {
      if (editingSfxIndex !== null) return;
      if (playlistActions.prevSong()) {
          audioControls.pause();
      }
  }, [editingSfxIndex, playlistActions, audioControls]);

  const performVolumeChange = useCallback((vol: number) => {
      audioControls.setVolume(vol);
  }, [audioControls]);

  const handleSfxMasterVolumeChange = useCallback((vol: number) => {
      setSfxMasterVolume(vol);
      sfxPlayback.setMasterGain(vol);
  }, [sfxPlayback]);

  const performReset = useCallback((source: 'local' | 'remote' = 'local') => {
      playlistActions.resetShow();
      setEditingSfxIndex(null);
      audioControls.hardReset();
      
      // FIX: Ensure reset handles separators correctly
      // Find first non-separator song
      const firstAudioIndex = playlistState.songs.findIndex(s => s.type !== 'separator');
      const firstSong = firstAudioIndex >= 0 ? playlistState.songs[firstAudioIndex] : null;

      if(firstSong) {
          const resetVol = firstSong.customGain || 1.0;
          if (audioRef.current) {
              audioRef.current.volume = resetVol;
              const start = firstSong.trimStart || 0;
              audioRef.current.currentTime = start;
              audioControls.updateState({ currentTime: start });
          }
          audioControls.setVolume(resetVol);
      }
      // RESET TIMER
      showStartTimeRef.current = null;
      setShowStartTime(null);
      setShowEndTime(null);
      
      logEvent("Reset", "(Show Reset)", true, source === 'remote' ? "[client]" : "");
  }, [playlistActions, audioControls, playlistState.songs, logEvent]);

  const sfxItemsRef = useRef(playlistState.sfxItems);
  useEffect(() => { sfxItemsRef.current = playlistState.sfxItems; }, [playlistState.sfxItems]);

  const performSfxPlay = useCallback((index: number, source: 'local' | 'remote' = 'local') => {
      if (editingSfxIndex === index) {
          if (playerState.isPlaying) performPause(source);
          else performPlay(source);
          return;
      }
      if (sfxPlayback.stop(index)) return;
      const item = sfxItemsRef.current[index];
      if (item && sfxIsPlayable(item)) {
          if (appMode === 'presentation') {
               logEvent(`Esecuzione effetto ${index + 1}`, `${item.label}; ${getTrackDetails(item)}`, false, source === 'remote' ? "[client]" : "");
          }
          sfxPlayback.start(index, item);
      }
  }, [editingSfxIndex, playerState.isPlaying, performPause, performPlay, appMode, logEvent, sfxPlayback]);

  const handleRemoteCommand = useCallback((cmd: any) => {
      if (cmd.type === 'PLAY') performPlay('remote');
      else if (cmd.type === 'PAUSE') performPause('remote');
      else if (cmd.type === 'STOP') performStop('remote');
      else if (cmd.type === 'NEXT') performNext();
      else if (cmd.type === 'PREV') performPrev();
      else if (cmd.type === 'FADE') performManualFade('remote');
      else if (cmd.type === 'SFX') performSfxPlay(cmd.index, 'remote');
      else if (cmd.type === 'SET_VOLUME') performVolumeChange(cmd.value);
      else if (cmd.type === 'SET_SFX_VOLUME') handleSfxMasterVolumeChange(cmd.value);
      else if (cmd.type === 'SET_MODE') {
          const newMode = cmd.value === 'presentation' ? 'presentation' : 'editing';
          setAppMode(newMode);
          if (newMode === 'presentation') {
               setEditingSfxIndex(null);
               setPlaybackSource('html5');
               logEvent("LIVE_MODE_START", "Switch to Live (from Client)", true, "[client]");
               performStop('remote'); 
          } else {
               performStop('remote');
          }
      } else if (cmd.type === 'SELECT_SONG') {
          playlistActions.setCurrentIndex(cmd.index);
          setEditingSfxIndex(null);
          performPause('remote');
      } else if (cmd.type === 'EXECUTE_SHOW') {
          if (padDownloadGate.current.waiting) {
              setNetworkModalOpen(true);
              return;
          }
          setNetworkModalOpen(false);
          setAppMode('presentation');
          setEditingSfxIndex(null);
          setPlaybackSource('html5');
          logEvent("LIVE_MODE_START", "Show Executed (from Master)", true, "[client]");
          performStop('remote');
      } else if (cmd.type === 'RESET') performReset('remote');
      else if (cmd.type === 'UPDATE_SONG') {
          // FIX BUG: Prevent Client URLs from corrupting Server Paths
          if (cmd.isSfx) {
              const oldItem = playlistState.sfxItems[cmd.index];
              playlistActions.updateSfx(cmd.index, {
                  ...cmd.data,
                  // Keep server-side paths
                  url: oldItem?.url || cmd.data.url,
                  path: oldItem?.path || cmd.data.path,
                  originalFileName: oldItem?.originalFileName || cmd.data.originalFileName
              });
          } else {
              playlistActions.updateSong(cmd.index, (s) => ({ 
                  ...s, 
                  ...cmd.data,
                  // Force keep server-side paths
                  url: s.url,
                  path: s.path,
                  originalFileName: s.originalFileName
              }));
          }
      } else if (cmd.type === 'SAVE_PLAYLIST') {
          const path = playlistState.sourceFilePath;
          if (path) {
              writePlaylist(atzCurrentSavePath(path), playlistActions.captureSaveSnapshot(), playlistState.sourceDirectory, path)
                  .catch(error => console.error("Silent save failed", error));
          }
      }
  }, [performPlay, performPause, performStop, performNext, performPrev, performManualFade, performSfxPlay, performVolumeChange, playlistActions, logEvent, performReset, playlistState.sourceFilePath, playlistState.sourceFileName, playlistState.sourceDirectory, playlistState.sfxItems]);

  const receivedPlaylistRevision = useRef(0);
  const remoteCacheOwners = useRef(new Map<string, string>());
  const remoteDownloadSession = useRef(0);
  const remotePlaylistPending = useRef<Promise<void>>();
  const loadedRemotePlaylist = useRef<{ masterPath?: string; loadRevision: number; session: number }>();

  const verifyRemoteAssets = async <T extends Song | SfxItem>(items: T[], masterPath?: string): Promise<T[]> => {
      const adapter = getAtzLoadAdapter(isAndroid);
      const verified: T[] = [];
      for (const item of items) {
          if (!item || ('type' in item && item.type === 'separator')) {
              verified.push(item);
              continue;
          }
          let path = item.path || item.url;
          const name = item.originalFileName;
          if (isAndroid && name && remoteCacheOwners.current.get(name.toLowerCase()) === remoteAssetKey(item, masterPath)) {
              try {
                  path = (await Filesystem.getUri({ directory: Directory.External, path: `${ASSETS_FOLDER}/${name}` })).uri;
              } catch {
                  // The exact received reference is still available for verification.
              }
          }
          const result = adapter ? await resolveAtzPath({ kind: 'absolute', path }, {}, adapter) : undefined;
          const readable = result?.status === 'found' && result.readability === 'verified';
          if (!readable) console.warn('Riferimento remoto non verificato', result ?? path);
          verified.push({ ...item, url: readable ? result.playbackUrl : '' });
      }
      return verified;
  };

  const handleRemotePlaylist = useCallback((songs: Song[], sfx: SfxItem[], masterPath?: string) => {
      const revision = ++receivedPlaylistRevision.current;
      const previousRemote = remotePlaylistPending.current;
      const pending = (async () => {
          const [processedSongs, processedSfx] = await Promise.all([verifyRemoteAssets(songs, masterPath), verifyRemoteAssets(sfx, masterPath)]);
          if (revision !== receivedPlaylistRevision.current) return;
          if (windowsPdfScript) await previousRemote?.catch(() => undefined);
          if (revision !== receivedPlaylistRevision.current) return;
          const priorRemote = loadedRemotePlaylist.current;
          const sameRemote = priorRemote?.loadRevision === playlistActions.getLoadRevision() && priorRemote?.masterPath === masterPath;
          if (windowsPdfScript && !sameRemote && !await beginPdfPlaylistSession()) return;
          if (revision !== receivedPlaylistRevision.current) return;
          playlistActions.loadPlaylist(processedSongs, processedSfx, "Remote Playlist", "/remote", undefined, true,
              windowsPdfScript && sameRemote ? playlistState.script : undefined);
          loadedRemotePlaylist.current = {
              masterPath,
              loadRevision: playlistActions.getLoadRevision(),
              session: remoteDownloadSession.current,
          };
          setAppMode('presentation');
          setRemoteMasterPath(masterPath);
      })();
      remotePlaylistPending.current = pending;
      return pending;
  }, [playlistActions, playlistState.script, isAndroid, windowsPdfScript, beginPdfPlaylistSession]);

  const remoteMedia = <T extends Song | SfxItem>(items: T[]): T[] => items.map(item => {
      const result = resolvedAtzFile(item);
      return result?.status === 'found' ? { ...item, path: result.physicalPath } : item;
  });

  const handleRemoteState = useCallback((state: any) => {
      // SLAVE: SYNC FADE CONFIG & STATE
      if (state.fadeDuration !== undefined) {
          setGlobalFadeDuration(state.fadeDuration);
      }
      if (state.sfxMasterVolume !== undefined && state.sfxMasterVolume !== sfxMasterVolume) {
          handleSfxMasterVolumeChange(state.sfxMasterVolume);
      }
      if (state.activeSfxIndices !== undefined) {
          setActiveSfxIndices(new Set(state.activeSfxIndices));
      }
      if (state.sfxProgress !== undefined) {
          setSfxProgressMap(state.sfxProgress);
      }
      if (state.sfxDurations !== undefined) {
          setRemoteSfxDurations(state.sfxDurations);
      }

      audioControls.updateState({
          currentTime: state.currentTime,
          isPlaying: state.isPlaying,
          volume: state.volume,
          isFading: state.isFading // SYNC RED BUTTON STATE
      });
      if (state.currentIndex !== undefined && state.currentIndex !== playlistState.currentIndex) {
          playlistActions.setCurrentIndex(state.currentIndex);
          setEditingSfxIndex(null);
      }
      if (state.appMode && state.appMode !== appMode) {
          setAppMode(state.appMode);
      }

      // --- SYNC SHOW TIMER (SLAVE LOGIC) ---
      if (state.showDuration !== undefined) {
          if (state.showDuration !== null) {
              // Show is running (or paused/ended). We receive "ElapsedTime".
              // Calculate local start time to drive the local Timer interval
              const derivedStart = Date.now() - state.showDuration;
              
              // Only update if unset or significantly drifted (>1s) to avoid jitter
              if (!showStartTimeRef.current || Math.abs(showStartTimeRef.current - derivedStart) > 1000) {
                  showStartTimeRef.current = derivedStart;
                  setShowStartTime(derivedStart);
              }

              // Check if show ended (Freeze Timer)
              if (state.isShowEnded) {
                  setShowEndTime(Date.now()); // Sets local end time to freeze display
              } else {
                  setShowEndTime(null);
              }
          } else {
              // Server sent reset (null)
              showStartTimeRef.current = null;
              setShowStartTime(null);
              setShowEndTime(null);
          }
      }
  }, [audioControls, playlistActions, playlistState.currentIndex, appMode, sfxMasterVolume, handleSfxMasterVolumeChange]);

  const handleRemoteChat = useCallback((type: string, payload?: any, sender?: string) => {
      if (type === 'CHAT_CALL_REQ') {
          if (callStatus === 'idle') {
              setCallStatus('ringing');
              setIsChatOpen(true);
              // --- AUTO PIN LOGIC FOR DESKTOP ---
              if (!isAndroid && notesPinned) setChatPinned(true);
              
              clearCallTimer();
              callTimerRef.current = setTimeout(() => {
                  setCallStatus('idle');
                  if (!chatPinned) setIsChatOpen(false); 
              }, callTimeout * 1000);
          }
      } else if (type === 'CHAT_CALL_ACC') {
          clearCallTimer();
          setCallStatus('connected');
          setIsChatOpen(true);
          // CHAT HISTORY IS NOW PERSISTED
          // --- AUTO PIN LOGIC FOR DESKTOP ---
          if (!isAndroid && notesPinned) setChatPinned(true);
      } else if (type === 'CHAT_CALL_END') {
          clearCallTimer();
          setCallStatus('idle');
          if (!chatPinned) setIsChatOpen(false);
      } else if (type === 'CHAT_CHAT_MSG') {
          if (callStatus === 'connected') {
              setIsChatOpen(true); 
              // --- AUTO PIN LOGIC FOR DESKTOP ---
              if (!isAndroid && notesPinned) setChatPinned(true);
              
              if (payload) {
                  setChatMessages(prev => [...prev, { text: payload, isMe: false, sender: sender, time: Date.now() }]);
              }
          }
      }
  }, [callStatus, callTimeout, chatPinned, notesPinned, isAndroid]);

  const remoteSync = useRemoteSync(
      handleRemoteCommand, 
      handleRemotePlaylist, 
      handleRemoteState,
      handleRemoteChat
  );
  
  const [padView, setPadView] = useState<'sfx' | 'script'>('sfx');
  const [offlineScriptOpen, setOfflineScriptOpen] = useState(false);
  const [padDocument, setPadDocument] = useState<{ key: string; document: LocalRemotePdf }>();
  const [completedPadDownloadKey, setCompletedPadDownloadKey] = useState<string>();
  const pdfDownload = useRef<AbortController>();
  const padPermission = isAndroid && remoteSync.role === 'slave' && isRemotePad(remoteSync.clientPermissionMode);
  const canUsePadScript = padPermission && canReadPadScript(remoteSync.clientPermissionMode);
  const bothPadFunctions = canUsePadScript && remoteSync.clientPermissionMode === 'pad-both';
  const scriptOffer = canUsePadScript ? remoteSync.remoteScript : null;
  const padKey = padPermission && remoteSync.myClientId
      ? JSON.stringify([remoteSync.myClientId, remoteSync.clientPermissionMode, scriptOffer?.id]) : null;
  const padDownloadRequired = padPermission && (padKey === null || completedPadDownloadKey !== padKey);
  const padDownloadPending = padDownloadRequired || (padPermission && isDownloading);
  const showConnectedScript = canUsePadScript && !padDownloadRequired && (!bothPadFunctions || padView === 'script');
  const canReadOfflineScript = isAndroid && remoteSync.role === 'none' && remoteSync.status === 'disconnected'
      && !!padDocument && padDocument.key === completedPadDownloadKey;
  const showPadScript = showConnectedScript || (canReadOfflineScript && offlineScriptOpen);
  const activePadDocument = (padKey === padDocument?.key || canReadOfflineScript) ? padDocument?.document : undefined;

  useLayoutEffect(() => {
      padDownloadGate.current = { key: padKey, waiting: padDownloadPending };
  }, [padKey, padDownloadPending]);

  useLayoutEffect(() => {
      pdfDownload.current?.abort();
      if (remoteSync.role !== 'slave') return;
      setPadDocument(previous => previous?.key === padKey ? previous : undefined);
      if (!canUsePadScript) {
          setPadView('sfx');
          setOfflineScriptOpen(false);
      }
      if (padKey) {
          setDownloadStatusText('');
          setErrorDetails([]);
          setShowErrorDialog(false);
          setDownloadProgress(0);
      }
  }, [remoteSync.role, canUsePadScript, padKey]);

  useEffect(() => {
      if (remoteSync.role === 'slave') setOfflineScriptOpen(showConnectedScript);
  }, [showConnectedScript, remoteSync.role]);


  // --- ADDED: FORCE CLOSE CHAT IF DISCONNECTED ---
  useEffect(() => {
      if (remoteSync.status !== 'connected') {
          setIsChatOpen(false);
          setCallStatus('idle');
      }
  }, [remoteSync.status]);
  
  // Keep the 200 ms timer independent of music time updates and take a fresh snapshot at each tick.
  const broadcastPlaybackState = useRef(() => {});
  useLayoutEffect(() => {
      broadcastPlaybackState.current = () => {
          const currentDuration = showStartTimeRef.current
              ? (showEndTime || Date.now()) - showStartTimeRef.current
              : null;
          const sfxProgress: { [index: number]: number } = {};
          for (const index of activeSfxIndices) {
              const position = sfxPlayback.getPosition(index);
              if (position !== undefined) sfxProgress[index] = position;
          }
          remoteSync.broadcastState({
              currentTime: playerState.currentTime,
              isPlaying: playerState.isPlaying,
              currentIndex: playlistState.currentIndex,
              volume: playerState.volume,
              appMode,
              showDuration: currentDuration,
              isShowEnded: !!showEndTime,
              fadeDuration: globalFadeDuration,
              isFading: playerState.isFading,
              sfxMasterVolume,
              activeSfxIndices: Object.keys(sfxProgress).map(Number),
              sfxProgress,
              sfxDurations,
          });
      };
  });
  useEffect(() => {
      if (remoteSync.role !== 'master') return;
      return startPlaybackStateBroadcast(() => broadcastPlaybackState.current());
  }, [remoteSync.role]);

  const readSfxRemaining = useCallback((index: number) => {
      if (remoteSync.role !== 'slave') return sfxPlayback.getRemaining(index);
      const item = playlistState.sfxItems[index];
      const position = sfxProgressMap[index];
      const segment = item && getSfxSegment(item, remoteSfxDurations[index]);
      if (segment && Number.isFinite(position)) return getSfxRemaining(segment, position);
  }, [remoteSync.role, sfxPlayback, playlistState.sfxItems, remoteSfxDurations, sfxProgressMap]);

  useLayoutEffect(() => {
      remoteDownloadSession.current += 1;
      remoteCacheOwners.current.clear();
  }, [remoteSync.connectedIP, remoteSync.role]);

  useEffect(() => {
      if (remoteSync.role === 'master' && remoteSync.clientCount > 0) {
          remoteSync.sendPlaylist(remoteMedia(playlistState.songs), remoteMedia(playlistState.sfxItems), playlistState.sourceFilePath || undefined, remoteScriptPath(playlistState.script));
      }
  }, [remoteSync.clientCount, remoteSync.role, playlistState.songs, playlistState.sfxItems, playlistState.sourceFilePath, playlistState.script]);

  // --- DOWNLOAD MANAGER (MOVED FROM NETWORK MODAL) ---
  const handleDownloadMedia = async () => {
        if (!remoteSync.connectedIP || isDownloading || !remoteSync.permissionConfirmed) return;
        setIsDownloading(true);
        setDownloadProgress(0);
        setDownloadStatusText(t.download_progress);
        setErrorDetails([]); 
        setShowErrorDialog(false);
        setNetworkModalOpen(true); // Ensure modal is open to show progress
        
        const allItems = [...playlistState.songs.filter(song => song.type !== 'separator'), ...playlistState.sfxItems.filter(s => s && (s.path || s.url))];
        const scriptOnly = canUsePadScript && !bothPadFunctions;
        const mediaItems = scriptOnly ? [] : allItems;
        const playlistPath = scriptOnly ? undefined : remoteMasterPath;
        const pdfOffer = scriptOffer && remoteSync.downloadToken ? scriptOffer : null;
        const headers = remoteSync.downloadToken ? { Authorization: 'Bearer ' + remoteSync.downloadToken } : undefined;
        const collisions = getRemoteAssetCollisions(mediaItems);
        const total = mediaItems.length + (playlistPath ? 1 : 0) + (pdfOffer ? 2 : 0);
        
        const finishInitialPadDownload = () => {
            if (!padKey || !padDownloadRequired) return false;
            setCompletedPadDownloadKey(padKey);
            setPadView(scriptOnly ? 'script' : 'sfx');
            setNetworkModalOpen(false);
            return true;
        };

        if ((scriptOnly && !pdfOffer) || total === 0) {
            const message = scriptOnly ? 'Il master non ha associato un copione da scaricare.' : 'Nessun file da scaricare.';
            setDownloadStatusText(message);
            if (scriptOnly) setErrorDetails([message]);
            finishInitialPadDownload();
            setIsDownloading(false);
            return;
        }

        let completed = 0;
        const errors: string[] = [];

        // --- WINDOWS SPECIFIC LOGIC ---
        if (!isAndroidPlatform()) {
            const electron = (window as any).electronAPI;
            if (electron) {
                try {
                    const downloadDir = await electron.getPath('downloads');
                    const targetDir = `${downloadDir.replace(/\\/g, '/')}/RegiaMusiche_Client`;
                    await electron.createDir(targetDir);
                    
                    const remappedSongs = playlistState.songs.map(s => ({...s})); 
                    const remappedSfx = playlistState.sfxItems.map(s => s ? {...s} : undefined); 

                    for (const item of allItems) {
                        if (!item || !item.originalFileName) continue;
                        const fileName = item.originalFileName;
                        const localFullPath = `${targetDir}/${fileName}`;
                        setDownloadStatusText(`${t.download_progress} ${fileName}`);
                        let masterUrl = ""; 

                        try {
                            if (collisions.has(fileName.toLowerCase())) throw new Error('Nome file remoto ambiguo');
                            masterUrl = `http://${remoteSync.connectedIP}:8081/stream?path=${encodeURIComponent(item.path || "")}`;
                            const response = await fetch(masterUrl, { headers });
                            if (!response.ok) throw new Error(`HTTP ${response.status}`);
                            const blob = await response.blob();
                            
                            const base64 = await new Promise<string>((resolve, reject) => {
                                const reader = new FileReader();
                                reader.onloadend = () => resolve((reader.result as string).split(',')[1]);
                                reader.onerror = reject;
                                reader.readAsDataURL(blob);
                            });

                            await electron.writeBinary(localFullPath, base64);

                            // REMAP IN MEMORY
                            remappedSongs.forEach(s => {
                                if (s.id === item.id) {
                                    s.path = localFullPath; 
                                    s.url = `file:///${localFullPath}`; 
                                }
                            });
                            remappedSfx.forEach(s => {
                                if (s && s.id === item.id) {
                                    s.path = localFullPath;
                                    s.url = `file:///${localFullPath}`;
                                }
                            });

                        } catch (e: any) {
                            console.error(`Error downloading ${fileName}`, e);
                            errors.push(`FILE: ${fileName}\nURL: ${masterUrl}\nORIG_PATH: ${item.path}\nDEST: ${localFullPath}\nERR: ${e.message}`);
                        }
                        
                        completed++;
                        setDownloadProgress(Math.round((completed / total) * 100));
                    }

                    if (remoteMasterPath) {
                        try {
                            const playlistName = extractFileName(remoteMasterPath);
                            const masterUrl = `http://${remoteSync.connectedIP}:8081/stream?path=${encodeURIComponent(remoteMasterPath)}`;
                            const response = await fetch(masterUrl, { headers });
                            if (response.ok) {
                                const text = await response.text();
                                await electron.writeFile(`${targetDir}/${playlistName}`, text);
                            }
                        } catch (e) {}
                        completed++;
                        setDownloadProgress(Math.round((completed / total) * 100));
                    }

                    setIsDownloading(false);
                    if (errors.length > 0) {
                        setDownloadStatusText(`${t.download_error}: ${errors.length} files failed.`);
                        setErrorDetails([`TARGET FOLDER: ${targetDir}`, ...errors]);
                        setShowErrorDialog(true);
                    } else {
                        setDownloadStatusText(t.download_complete);
                        handleReloadAssets(remappedSongs, remappedSfx as SfxItem[]);
                    }
                    return;

                } catch (mainErr: any) {
                    setIsDownloading(false);
                    setErrorDetails([`INIT ERROR: ${mainErr.message}`]);
                    setShowErrorDialog(true);
                    return;
                }
            }
        }

        // --- ANDROID LOGIC ---
        const session = remoteDownloadSession.current;
        const isCurrent = () => remoteDownloadSession.current === session && padDownloadGate.current.key === padKey;
        const scriptAbort = pdfOffer ? new AbortController() : undefined;
        pdfDownload.current = scriptAbort;
        if (pdfOffer && scriptAbort && padKey && remoteSync.downloadToken) {
            const report = () => setDownloadProgress(Math.round((++completed / total) * 100));
            const initialCompleted = completed;
            try {
                const result = await downloadRemotePdf(remoteSync.connectedIP, remoteSync.downloadToken, pdfOffer,
                    scriptAbort.signal, label => setDownloadStatusText(t.download_progress + ' ' + label), report);
                if (isCurrent() && !scriptAbort.signal.aborted) {
                    setPadDocument({ key: padKey, document: result.document });
                    if (result.annotationsError) errors.push(pdfOffer.name + '.annotazioni.json: ' + result.annotationsError);
                }
            } catch (error) {
                if (isCurrent() && !scriptAbort.signal.aborted) {
                    errors.push(pdfOffer.name + ': ' + (error instanceof Error ? error.message : String(error)));
                }
            } finally {
                while (completed < initialCompleted + 2 && isCurrent()) report();
                if (pdfDownload.current === scriptAbort) pdfDownload.current = undefined;
            }
        }

        if (!isCurrent()) { setIsDownloading(false); return; }
        const adapter = getAtzLoadAdapter(true);
        if (playlistPath) {
            const playlistName = extractFileName(playlistPath);
            setDownloadStatusText(`Scaricamento Playlist: ${playlistName}`);
            try {
                const masterUrl = `http://${remoteSync.connectedIP}:8081/stream?path=${encodeURIComponent(playlistPath)}`;
                const response = await fetch(masterUrl, { headers });
                if (!response.ok) throw new Error("Server response " + response.status);
                const textContent = await response.text();
                if(isAndroidPlatform()) {
                     await writeTextFile(`${ASSETS_FOLDER}/${playlistName}`, playlistName, textContent, Directory.External);
                } 
            } catch (e: any) {
                console.error(`Error downloading playlist ${playlistName}`, e);
                errors.push(`PLAYLIST: ${playlistName}\nPATH: ${playlistPath}\nERR: ${e.message}`);
            }
            completed++;
            setDownloadProgress(Math.round((completed / total) * 100));
        }

        if (padKey && mediaItems.some(item => !item.originalFileName)) errors.push('Una risorsa non ha un nome file.');
        const result = await downloadRemoteAssets(mediaItems, {
            masterPath: remoteMasterPath,
            owners: remoteCacheOwners.current,
            collisions,
            isCurrent,
            verify: async (fileName, expectedSize) => {
                if (!adapter) return;
                const file = { directory: Directory.External, path: `${ASSETS_FOLDER}/${fileName}` };
                const { size, type, uri } = await Filesystem.stat(file);
                if (type !== 'file' || size <= 0 || (expectedSize !== undefined && size !== expectedSize)) return;
                const resolved = await resolveAtzPath({ kind: 'absolute', path: uri }, {}, adapter);
                if (resolved.status === 'found' && resolved.readability === 'verified') return resolved.playbackUrl;
            },
            download: async (item, fileName) => {
                const masterUrl = `http://${remoteSync.connectedIP}:8081/stream?path=${encodeURIComponent(item.path || '')}`;
                const response = await fetch(masterUrl, { headers });
                if (!response.ok) throw new Error('Server response ' + response.status);
                const blob = await response.blob();
                if (blob.size === 0) throw new Error('File scaricato vuoto');
                const base64 = await new Promise<string>((resolve, reject) => {
                    const reader = new FileReader();
                    reader.onload = () => resolve((reader.result as string).split(',')[1]);
                    reader.onerror = () => reject(reader.error);
                    reader.readAsDataURL(blob);
                });
                if (isCurrent()) await saveDownloadedAssetUniversal(fileName, base64);
                return blob.size;
            },
            onItem: fileName => setDownloadStatusText(`${t.download_progress} ${fileName}`),
            onProgress: () => setDownloadProgress(Math.round((++completed / total) * 100)),
        });

        if (result.urls.size > 0) {
            // Apply after any playlist already being imported so its earlier probes cannot overwrite these URLs.
            let pending = remotePlaylistPending.current;
            while (pending && isCurrent()) {
                await pending.catch(() => undefined);
                if (pending === remotePlaylistPending.current) break;
                pending = remotePlaylistPending.current;
            }
            const loaded = loadedRemotePlaylist.current;
            if (isCurrent() && loaded?.session === session && loaded.masterPath === remoteMasterPath
                && loaded.loadRevision === playlistActions.getLoadRevision()) {
                playlistActions.updateRemoteAssetUrls(remoteMasterPath, result.urls);
            }
        }

        for (const { item, fileName, error } of result.errors) {
            console.error(`Error downloading ${fileName}`, error);
            errors.push(`FILE: ${fileName}\nREMOTE PATH: ${item.path}\nERR: ${error instanceof Error ? error.message : String(error)}`);
        }

        setIsDownloading(false);
        if (!isCurrent()) return;
        const openedPad = finishInitialPadDownload();
        if (errors.length > 0) {
             setDownloadStatusText(`${t.download_error}: ${errors.length} files failed.`);
             setErrorDetails(errors);
             if (!openedPad) setShowErrorDialog(true);
        } else {
             setDownloadStatusText(t.download_complete);
        }
  };

  // --- AUTO DOWNLOAD WATCHER ---
  const prevReadOnly = useRef(remoteSync.isReadOnly);
  useEffect(() => {
      // If we transition from ReadOnly(Locked) -> Full Control(Unlocked) AND we are a Slave
      if (prevReadOnly.current === true && remoteSync.isReadOnly === false && remoteSync.role === 'slave') {
          // AND we have media to download
          if (playlistState.songs.length > 0) {
              console.log("Auto-starting download due to permission grant...");
              handleDownloadMedia();
          }
      }
      prevReadOnly.current = remoteSync.isReadOnly;
  }, [remoteSync.isReadOnly, remoteSync.role, playlistState.songs]);


  const handleStartCall = () => {
      if (callStatus === 'idle') {
          setCallStatus('calling');
          setIsChatOpen(true); 
          
          // --- AUTO PIN LOGIC FOR DESKTOP ---
          if (!isAndroid && notesPinned) setChatPinned(true);

          remoteSync.sendChatCommand('CALL_REQ');
          clearCallTimer();
          callTimerRef.current = setTimeout(() => {
              setCallStatus('idle');
              remoteSync.sendChatCommand('CALL_END'); 
          }, callTimeout * 1000);
      }
  };

  const handleAnswerCall = () => {
      if (callStatus === 'ringing') {
          clearCallTimer();
          setCallStatus('connected');
          // CHAT HISTORY IS NOW PERSISTED
          remoteSync.sendChatCommand('CALL_ACC');
      }
  };

  const handleEndCall = () => {
      clearCallTimer();
      setCallStatus('idle');
      // If pinned, we might keep it open, but for now we close unless pinned logic is specific
      if (!chatPinned) setIsChatOpen(false);
      remoteSync.sendChatCommand('CALL_END');
  };

  // --- NEW: HANDLE LOCAL WINDOW CLOSE ---
  const handleCloseChatWindow = () => {
      setIsChatOpen(false);
      // FIX: Force Unpin if user closes the chat explicitly
      if (chatPinned) {
          setChatPinned(false);
          // Also handle layout resizing if notes aren't pinned
          if (!notesPinned) setLeftPanelWidth(40);
      }
  };

  const handleSendChatMessage = (text: string) => {
      setChatMessages(prev => [...prev, { text, isMe: true, time: Date.now() }]);
      remoteSync.sendChatCommand('CHAT_MSG', text);
  };

  // --- READ ONLY CHECK ---
  const isControlsDisabled = remoteSync.role === 'slave' && remoteSync.clientPermissionMode !== 'full';
  const isPadForced = remoteSync.role === 'slave' && (remoteSync.clientPermissionMode === 'pad' || remoteSync.clientPermissionMode === 'pad-both');
  const shouldShowPad = !padDownloadRequired && (isSfxPadMode || isPadForced) && (!canUsePadScript || bothPadFunctions);

  // --- RELOAD / REMAP ASSETS HANDLER ---
  // UPDATED: Now accepts optional remapped lists for Windows Client Logic
  const handleReloadAssets = async (remappedSongs?: Song[], remappedSfx?: SfxItem[]) => {
     if (remappedSongs || remappedSfx) {
         // LOCAL REMAP MODE (WINDOWS)
         const revision = ++receivedPlaylistRevision.current;
         const [songs, sfx] = await Promise.all([
             verifyRemoteAssets(remappedSongs || playlistState.songs),
             verifyRemoteAssets(remappedSfx || playlistState.sfxItems)
         ]);
         if (revision !== receivedPlaylistRevision.current) return;
         playlistActions.loadPlaylist(
             songs,
             sfx,
             "Remote Playlist (Local)", 
             playlistState.sourceFilePath ?? undefined,
             playlistState.sourceDirectory,
             true,
             playlistState.script,
             playlistState.workspace
         );
         // Keep app in presentation mode
         setAppMode('presentation');
     } else if (remoteSync.role === 'slave' && remoteMasterPath) {
          // REMOTE RELOAD MODE (ANDROID/DEFAULT)
          handleRemotePlaylist(playlistState.songs, playlistState.sfxItems, remoteMasterPath);
     }
  };

  const requestMainPlay = () => {
      if (isControlsDisabled) return; // BLOCKED
      if (remoteSync.role === 'slave') {
          remoteSync.sendMasterCommand({ type: 'PLAY' });
          audioControls.updateState({ isPlaying: true });
      } else {
          performPlay('local');
      }
  };

  const requestPause = () => {
      if (isControlsDisabled) return; // BLOCKED
      if (remoteSync.role === 'slave') {
          remoteSync.sendMasterCommand({ type: 'PAUSE' });
          audioControls.updateState({ isPlaying: false });
      } else {
          performPause('local');
      }
  };

  const requestStop = () => {
      if (isControlsDisabled) return; // BLOCKED
      if (remoteSync.role === 'slave') {
          remoteSync.sendMasterCommand({ type: 'STOP' });
          audioControls.updateState({ isPlaying: false, currentTime: 0 });
      } else {
          performStop('local');
      }
  };

  const requestNext = () => {
      if (isControlsDisabled) return; // BLOCKED
      if (remoteSync.role === 'slave') remoteSync.sendMasterCommand({ type: 'NEXT' });
      else performNext();
  };

  const requestPrev = () => {
      if (isControlsDisabled) return; // BLOCKED
      if (remoteSync.role === 'slave') remoteSync.sendMasterCommand({ type: 'PREV' });
      else performPrev();
  };

  const requestManualFade = () => {
      if (isControlsDisabled) return; // BLOCKED
      if (remoteSync.role === 'slave') remoteSync.sendMasterCommand({ type: 'FADE' });
      else performManualFade('local');
  };

  const requestVolumeChange = (vol: number) => {
      if (isControlsDisabled) return; // BLOCKED
      if (remoteSync.role === 'slave') {
          audioControls.setVolume(vol); 
          remoteSync.sendMasterCommand({ type: 'SET_VOLUME', value: vol });
      } else {
          performVolumeChange(vol);
      }
  };

  const requestSfxVolumeChange = (vol: number) => {
      if (remoteSync.role === 'slave' && (remoteSync.clientPermissionMode === 'chat' || remoteSync.clientPermissionMode === 'pad-script')) return;
      if (remoteSync.role === 'slave') {
          handleSfxMasterVolumeChange(vol);
          remoteSync.sendMasterCommand({ type: 'SET_SFX_VOLUME', value: vol });
      } else {
          handleSfxMasterVolumeChange(vol);
      }
  };

  const requestSfxPlay = (index: number, forcePlay: boolean = false) => {
      if (remoteSync.role === 'slave' && (remoteSync.clientPermissionMode === 'chat' || remoteSync.clientPermissionMode === 'pad-script')) return;
      const item = playlistState.sfxItems[index];

      // If we are in editing mode and NO pad is shown, handle editing UI
      if (appMode === 'editing' && !shouldShowPad) {
          if (!item || !item.url) {
              handleOpenPicker('sfx', index);
              return;
          } else if (!forcePlay && !useDedicatedSfxEditor) {
              setEditingSfxIndex(index);
              performStop('local');
              return;
          }
      }
      
      // Live Mode or Pad Forced (Slave) or Force Play
      if (item && sfxIsPlayable(item)) {
          if (remoteSync.role === 'slave') remoteSync.sendMasterCommand({ type: 'SFX', index });
          else performSfxPlay(index, 'local');
      }
  };

  const confirmSfxNavigation = (action: () => void) => {
      if (!sfxEditorRef.current?.hasPendingChanges()) {
          action();
          return;
      }
      setConfirmModal({
          isOpen: true,
          title: language === 'it' ? 'Modifiche SFX non salvate' : 'Unsaved SFX changes',
          message: language === 'it' ? 'Vuoi scartare le modifiche allo slot SFX?' : 'Discard the changes to this SFX slot?',
          confirmText: language === 'it' ? 'Scarta' : 'Discard',
          cancelText: t.btn_cancel,
          action: () => {
              setConfirmModal(previous => ({ ...previous, isOpen: false }));
              action();
          },
      });
  };

  const requestSongSelect = (idx: number) => {
      if (isControlsDisabled) return; // BLOCKED
      confirmSfxNavigation(() => {
          if (useDedicatedSfxEditor) setEditingSfxIndex(null);
          if (remoteSync.role === 'slave') remoteSync.sendMasterCommand({ type: 'SELECT_SONG', index: idx });
          else {
              playlistActions.setCurrentIndex(idx);
              setEditingSfxIndex(null);
              performPause('local');
          }
      });
  };

  const requestReset = () => {
      if (isControlsDisabled) return; // BLOCKED
      setConfirmModal({
          isOpen: true, 
          title: t.reset_show, 
          message: t.reset_show_msg,
          confirmText: t.btn_confirm,
          cancelText: t.btn_cancel,
          action: () => {
              if (remoteSync.role === 'slave') remoteSync.sendMasterCommand({ type: 'RESET' });
              else performReset('local');
              setConfirmModal(prev => ({...prev, isOpen: false}));
          }
      });
  };

  const handleEditorPlay = () => {
      if (hasTarget) {
          setPlaybackSource('waveform');
          audioControls.play(); 
      }
  };

  const handleSeek = (time: number) => {
      if (remoteSync.role === 'slave') return; // Slave cannot seek freely except visually
      audioControls.seek(time);
      waveSeekRequestRef.current = time; 
      setTimeout(() => { waveSeekRequestRef.current = null; }, 100);
  };

  const requestPlayPauseAction = useCallback(() => {
      if (isControlsDisabled) return;
      if (playerState.isPlaying && playbackSource === 'html5') requestPause();
      else requestMainPlay();
  }, [playerState.isPlaying, playbackSource, requestPause, requestMainPlay, isControlsDisabled]);

  const requestPlayPauseRef = useRef(requestPlayPauseAction);
  useEffect(() => { requestPlayPauseRef.current = requestPlayPauseAction; }, [requestPlayPauseAction]);
  const requestSfxPlayRef = useRef((idx: number, forcePlay?: boolean) => {});
  useEffect(() => { requestSfxPlayRef.current = requestSfxPlay; }, [requestSfxPlay]);

  useEffect(() => {
      if (isAndroid) return;
      const handleKeyDown = (e: KeyboardEvent) => {
          const target = e.target as HTMLElement;
          if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') return;
          const num = parseInt(e.key);
          if (!isNaN(num)) {
              if (num >= 1 && num <= 9) requestSfxPlayRef.current(num - 1, true);
          }
          if (e.code === 'Space') {
              e.preventDefault();
              requestPlayPauseRef.current();
          }
      };
      window.addEventListener('keydown', handleKeyDown);
      return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isAndroid]);

  const updateTargetItem = (updater: (item: Song | SfxItem) => Song | SfxItem) => {
      if (editingSfxIndex !== null) playlistActions.updateSfx(editingSfxIndex, updater(playlistState.sfxItems[editingSfxIndex]) as SfxItem);
      else playlistActions.updateSong(playlistState.currentIndex, (s) => updater(s) as Song);
  };

  // --- NEW FADE TOGGLE HANDLER ---
  const handleToggleFade = () => {
      if (!editingTarget) return;
      
      // If currently ON, turn OFF
      if (editingTarget.hasFadeOut) {
          updateTargetItem(i => ({...i, hasFadeOut: false}));
      } else {
          // If currently OFF, open Modal to ask duration (Default 5s)
          setTimeEditModal({ 
              isOpen: true, 
              type: 'fade_auto', 
              value: 5 // Default proposed value
          });
      }
  };

  const handlePlaylistLoaded = async (
      newSongs: Song[], 
      newSfx: SfxItem[], 
      fileName?: string, 
      path?: string, 
      directory?: Directory, 
      script?: AtzScript | null,
      workspace?: string,
      fromDisk: boolean = true
  ) => {
    if (windowsPdfScript && fromDisk && !await beginPdfPlaylistSession()) return false;
    audioControls.hardReset();
    if (audioRef.current) audioRef.current.src = "";
    // RESET TIMER ON LOAD
    showStartTimeRef.current = null;
    setShowStartTime(null);
    setShowEndTime(null);
    trackStartTimeRef.current = null;
    
    setEditingSfxIndex(null); 
    if (path) {
         const norm = path.replace(/\\/g, '/');
         const lastSlash = norm.lastIndexOf('/');
         if (lastSlash !== -1) setLastExplorerPath(norm.substring(0, lastSlash));
    }
    AppGlobals.Fullname = path || "";
    AppGlobals.Playlistfilename = fileName || "";
    if (path) {
         const norm = path.replace(/\\/g, '/');
         const lastSlash = norm.lastIndexOf('/');
         if (lastSlash !== -1) AppGlobals.Playlistpath = norm.substring(0, lastSlash + 1); 
         else AppGlobals.Playlistpath = "";
    } else {
        AppGlobals.Playlistpath = "";
    }
    AppGlobals.PlaylistLog = AppGlobals.Playlistpath + "Log_" + AppGlobals.Playlistfilename;
    sfxPlayback.stopAll();
    playlistActions.loadPlaylist(newSongs, newSfx, fileName, path, directory, fromDisk, script, workspace);
    const revision = playlistActions.getLoadRevision();
    if (remoteSync.role === 'master' && remoteSync.clientCount > 0) {
        remoteSync.sendPlaylist(remoteMedia(newSongs), remoteMedia(newSfx), path || undefined, remoteScriptPath(script));
    }
    checkLogFileExistence();

    const scriptChanged = script?.file.path !== playlistState.script?.file.path
        || script?.file.kind !== playlistState.script?.file.kind;
    const scriptResolution = resolvedAtzFile(script);
    const scriptPath = scriptResolution?.status === 'found' ? scriptResolution.physicalPath : script?.file.path;
    const scriptIsPdf = !!scriptPath && /\.pdf$/i.test(scriptPath);
    if (windowsPdfScript) {
        if (fromDisk) setPickerState(previous => previous.target === 'load' ? { ...previous, isOpen: false } : previous);
        if (script && !scriptIsPdf && (fromDisk || scriptChanged)) {
            window.alert('Questa scaletta fa riferimento a un copione in un formato precedente. Su Windows puoi aprire un PDF dal comando Copione.');
        }
        const session = pdfPlaylistSession.current;
        if (fromDisk && workspace) await windowsColumns.applyWorkspace(workspace, session);
        if (revision !== playlistActions.getLoadRevision() || session !== pdfPlaylistSession.current) return false;
        if (fromDisk && scriptIsPdf) {
            if (scriptResolution?.status === 'found' && scriptResolution.readability === 'verified') {
                void window.electronAPI?.openAssociatedPdf(scriptResolution.physicalPath, session).catch(error => {
                    console.error('Apertura copione associato:', error);
                    window.alert('Impossibile aprire il copione PDF associato alla scaletta.');
                });
            } else {
                window.alert('Il copione PDF associato alla scaletta non è disponibile. Puoi scegliere un altro PDF dal comando Copione.');
            }
        }
        return true;
    }
    if (script && !(isAndroid && scriptIsPdf) && (!scriptResolution || scriptResolution.status === 'found') && (fromDisk || scriptChanged)) {
        const actualPath = scriptResolution?.status === 'found' ? scriptResolution.physicalPath : script.file.path;
        const sFileName = extractFileName(actualPath);
        const readScript = isAndroid
            ? Filesystem.readFile({ ...androidPlaylistLocation(actualPath, directory), encoding: Encoding.UTF8 }).then(({ data }) => data)
            : scriptResolution && window.electronAPI
                ? window.electronAPI.readFile(actualPath)
                : readTextFile(actualPath, sFileName, directory);
        readScript.then(html => {
            if (revision !== playlistActions.getLoadRevision()) return;
            if (typeof html !== 'string') throw new Error('Contenuto del copione non leggibile.');
            setLoadedScriptHtml(html);
            setScriptPanelOpen(true);
            if (!isAndroid) {
                setNotesPinned(true);
            }
            // Ask electron to maximize optionally
            if (window.electronAPI && (window as any).electronAPI.maximize) {
                (window as any).electronAPI.maximize();
            }
        }).catch(err => {
            console.error("Errore caricamento copione:", err);
            if (revision === playlistActions.getLoadRevision()) setLoadedScriptHtml('');
        });
    } else if (fromDisk || scriptChanged) {
        setLoadedScriptHtml('');
        setScriptPanelOpen(false);
    }
  };

  const handleLoadSingle = async (file: File) => {
      if (windowsPdfScript && !await beginPdfPlaylistSession()) return;
      const newSong: Song = { id: `manual-${Date.now()}`, title: removeExtension(file.name), url: URL.createObjectURL(file), artist: 'Manual Load', originalFileName: file.name, type: 'audio' };
      audioControls.hardReset();
      setEditingSfxIndex(null);
      playlistActions.clearPlaylist();
      playlistActions.loadPlaylist([newSong], new Array(9).fill(undefined), undefined, undefined, undefined, false); // Manual load = Dirty
      playlistActions.setPlaylistSource(null);
  };

  // --- NEW SEPARATOR HANDLER ---
  const handleAddSeparator = (label: string) => {
      if (remoteSync.role === 'slave') return;
      
      const newSep: Song = {
          id: `sep-${Date.now()}`,
          title: label,
          url: '',
          type: 'separator',
          path: '',
          originalFileName: ''
      };
      
      playlistActions.addSong(newSep);
  };


  const handleOpenPicker = (target: 'track' | 'sfx' | 'relink', index?: number) => {
      if (remoteSync.role === 'slave') {
          alert("I Brani musicali ed effetti sono modificabili solo dal Server (Regia).");
          return;
      }
      if (!isAndroid && (target === 'track' || target === 'sfx' || target === 'relink')) {
          setPickerState({ isOpen: false, target, index }); 
          if (windowsFileInputRef.current) {
              // The native dialog reads this property immediately on click.
              windowsFileInputRef.current.multiple = target === 'track';
              windowsFileInputRef.current.value = ''; 
              windowsFileInputRef.current.click();
          }
      } else {
          setPickerState({ isOpen: true, target, index });
      }
  };

  const handlePickerSelect = (fileInfo: FileInfo, resolvedUrl: string, fullPath: string, trackId?: string) => {
      const target = pickerState.target;
      const index = pickerState.index;
      if (target === 'save' || target === 'save_config') return;
      if (target === 'track') {
          const newSong: Song = { 
              id: trackId ?? `added-${Date.now()}`,
              title: removeExtension(fileInfo.name), 
              url: resolvedUrl, 
              path: fullPath,
              artist: 'Added Track', 
              originalFileName: fileInfo.name,
              type: 'audio'
          };
          playlistActions.addSong(newSong);
      } else if (target === 'sfx' && index !== undefined) {
          const newSfx: SfxItem = {
                  id: `sfx-${Date.now()}`,
                  label: removeExtension(fileInfo.name).substring(0, 10),
                  url: resolvedUrl,
                  path: fullPath,
                  originalFileName: fileInfo.name,
                  trimStart: 0, trimEnd: 0, hasFadeOut: false, customGain: 1.0
          };
          playlistActions.updateSfx(index, newSfx);
      } else if (target === 'relink' && index !== undefined) {
           playlistActions.updateSong(index, (old) => ({
                ...old,
                url: resolvedUrl,
                path: fullPath,
                [ATZ_PATH_KIND]: undefined,
                [ATZ_RESOLUTION]: undefined,
                originalFileName: fileInfo.name,
                // FIX: Reset Metadata on Relink
                title: removeExtension(fileInfo.name),
                trimStart: 0,
                trimEnd: 0,
                customGain: 1.0,
                hasFadeOut: false
           }));
      }
      setPickerState(prev => ({ ...prev, isOpen: false }));
  };

  const handleWindowsFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
      const input = e.currentTarget;
      if (!input.files?.length) return;
      const files = windowsAudioSelection(input.files, pickerState.target);
      const batchId = files.length > 1 ? `added-${Date.now()}-batch-${++windowsTrackBatchId.current}` : undefined;
      files.forEach((file, index) => {
          const electronPath = (file as any).path;
          const fullPath = electronPath || file.name;
          const url = electronPath ? `file:///${electronPath.replace(/\\/g, '/')}` : URL.createObjectURL(file);
          const fileInfo: FileInfo = { name: file.name, type: 'file', size: file.size, mtime: file.lastModified, uri: '' };
          handlePickerSelect(fileInfo, url, fullPath, batchId ? `${batchId}-${index}` : undefined);
      });
      input.value = '';
  };

  const handleRequestSavePlaylist = () => {
      if (remoteSync.role === 'slave') {
          remoteSync.sendMasterCommand({ type: 'SAVE_PLAYLIST' });
          return;
      }
      
      setPickerState({ isOpen: true, target: 'save' });
  };

  const handleLoadNewRequest = () => {
      setConfirmModal({
          isOpen: true, 
          title: t.load_new_title, 
          message: t.load_new_msg,
          confirmText: t.btn_confirm,
          cancelText: t.btn_cancel,
          action: () => {
              if (windowsPdfScript) setPickerState({ isOpen: true, target: 'load' });
              else playlistActions.clearPlaylist();
              setConfirmModal(prev => ({...prev, isOpen: false}));
          }
      });
  };

  const handleSaveFromLoader = async (fileName: string, fullPath: string, directory?: Directory, verifyOverwrite = false) => {
      if (pickerState.target === 'save_config') {
          setPickerState(prev => ({ ...prev, isOpen: false }));
          return;
      }
      const snapshot = playlistActions.captureSaveSnapshot();
      const isRealWeb = Capacitor.getPlatform() === 'web' && !isElectron();
      try {
          if (isRealWeb) {
               const content = playlistActions.generatePlaylistContent();
               parseAtz(content, isAndroid);
               const blob = new Blob([content], { type: 'application/json' });
               const url = URL.createObjectURL(blob);
               const a = document.createElement('a');
               a.href = url;
               a.download = fileName;
               document.body.appendChild(a);
               a.click();
               document.body.removeChild(a);
               URL.revokeObjectURL(url);
               setSaveSuccessModal({ isOpen: true, location: 'Download Browser', fileName: fileName });
               setPickerState(prev => ({ ...prev, isOpen: false }));

               // MARK AS SAVED
               playlistActions.markAsSaved(content);
               return;
          }
          const revision = playlistActions.getLoadRevision();
          const save = async () => {
              try {
                  if (revision !== playlistActions.getLoadRevision()) return;
                  await writePlaylist(fullPath, snapshot, directory);
                  if (revision !== playlistActions.getLoadRevision()) return;
                  setSaveSuccessModal({ isOpen: true, location: fullPath, fileName });
                  setPickerState(prev => ({ ...prev, isOpen: false }));
              } catch (error) {
                  alert(t.error_save_playlist + (error as Error).message);
              }
          };
          if (verifyOverwrite && await playlistDestinationExists(fullPath, directory)) {
              if (revision !== playlistActions.getLoadRevision()) return;
              setConfirmModal({
                  isOpen: true,
                  title: t.overwrite_playlist_title,
                  message: t.overwrite_playlist_message.replace('{path}', fullPath),
                  confirmText: t.btn_confirm,
                  cancelText: t.btn_cancel,
                  action: () => {
                      setConfirmModal(prev => ({ ...prev, isOpen: false }));
                      void save();
                  }
              });
              return;
          }
          await save();
      } catch (error) {
          alert(t.error_save_playlist + (error as Error).message);
      }
  };

  const handleSaveCurrentPlaylist = () => {
      const source = playlistState.sourceFilePath;
      if (!source) return;
      const destination = atzCurrentSavePath(source);
      void handleSaveFromLoader(EstraiName(destination), destination, playlistState.sourceDirectory, destination !== source);
  };

  const handleLocalCommit = () => {
      if (localSaveBtnRef.current) {
          const btn = localSaveBtnRef.current;
          btn.classList.add('bg-emerald-500', 'text-white', 'border-emerald-400', 'scale-110');
          setTimeout(() => {
              btn.classList.remove('bg-emerald-500', 'text-white', 'border-emerald-400', 'scale-110');
          }, 400);
      }
      if (remoteSync.role === 'slave' && editingTarget) {
          remoteSync.sendMasterCommand({ 
              type: 'UPDATE_SONG', 
              index: editingSfxIndex !== null ? editingSfxIndex : playlistState.currentIndex,
              isSfx: editingSfxIndex !== null,
              data: editingTarget
          });
      }
  };

  // --- HANDLER IMPLEMENTATIONS ---
  const handleDeleteSong = (index: number) => {
    setConfirmModal({
        isOpen: true,
        title: t.delete_track_title,
        message: t.delete_track_msg,
        confirmText: t.btn_remove,
        cancelText: t.btn_cancel,
        action: () => {
            if (remoteSync.role === 'slave') {
                return;
            }
            playlistActions.deleteSong(index);
            setConfirmModal(prev => ({ ...prev, isOpen: false }));
        }
    });
  };

  const changeMode = () => {
    const targetMode = appMode === 'editing' ? 'presentation' : 'editing';
    const isSwitchToLive = targetMode === 'presentation';

    // 1. REMOTE CLIENT LOGIC
    if (remoteSync.role === 'slave') {
        remoteSync.sendMasterCommand({ type: 'SET_MODE', value: targetMode });
        // Optimistic update
        setAppMode(targetMode);
        if (isSwitchToLive) {
            setEditingSfxIndex(null);
            setPlaybackSource('html5');
        }
        return;
    }

    // 2. LOCAL / MASTER LOGIC
    setAppMode(targetMode);
    if (isSwitchToLive) {
        setEditingSfxIndex(null);
        setPlaybackSource('html5');
        audioControls.stop(); // Use controls wrapper for clean stop
        logEvent("LIVE_MODE_START", "Passaggio a modalità Live", true);
    } else {
        audioControls.stop();
        logEvent("EDIT_MODE_START", "Passaggio a modalità Editing", true);
        checkLogFileExistence(); // Restore Log Button visibility check
    }
    // Resize trigger for Waveform
    setTimeout(() => { window.dispatchEvent(new Event('resize')); }, 300);
  };

  const handleModeChangeRequest = () => confirmSfxNavigation(changeMode);

  const handleOpenRawEditor = () => {
     setRawEditorOpen(true);
  };

  const handleOpenLogViewer = async () => {
    const logPath = AppGlobals.Playlistpath;
    const logFileName = "Log_" + AppGlobals.Playlistfilename;
    try {
        let fullLogPath = logPath;
        if (fullLogPath && !fullLogPath.endsWith('/') && !fullLogPath.endsWith('\\')) {
             fullLogPath += '/';
        }
        fullLogPath += logFileName;
        
        const content = await readTextFile(fullLogPath, logFileName, playlistState.sourceDirectory);
        setLogContent(content);
        setLogViewerOpen(true);
    } catch (e) {
        alert("Impossibile leggere il log o file non trovato.");
    }
  };

  const handleUpdateRegion = (start: number, end: number) => {
     updateTargetItem(item => ({ ...item, trimStart: start, trimEnd: end }));
  };

  const handleCaptureMark = (type: 'in' | 'out') => {
     const currentTime = playerState.currentTime;
     if (type === 'in') {
         updateTargetItem(item => ({ ...item, trimStart: currentTime }));
     } else {
         updateTargetItem(item => ({ ...item, trimEnd: currentTime }));
     }
  };

  const handleManualAdjust = (field: 'start' | 'end' | 'duration', amount: number) => {
    if (!editingTarget) return;
    if (field === 'start') {
         const newVal = Math.max(0, (editingTarget.trimStart || 0) + amount);
         updateTargetItem(i => ({ ...i, trimStart: newVal }));
    } else if (field === 'end') {
         const currentEnd = (editingTarget.trimEnd && editingTarget.trimEnd > 0) ? editingTarget.trimEnd : playerState.duration;
         const newVal = Math.max((editingTarget.trimStart || 0) + 0.1, currentEnd + amount);
         updateTargetItem(i => ({ ...i, trimEnd: newVal }));
    } else if (field === 'duration') {
         const start = editingTarget.trimStart || 0;
         const currentEnd = (editingTarget.trimEnd && editingTarget.trimEnd > 0) ? editingTarget.trimEnd : playerState.duration;
         const currentDur = currentEnd - start;
         const newDur = Math.max(0.1, currentDur + amount);
         updateTargetItem(i => ({ ...i, trimEnd: start + newDur }));
    }
  };

  const handleOpenTimeModal = (type: 'start' | 'end' | 'duration') => {
    let val = 0;
    if (type === 'start') val = editingTarget?.trimStart || 0;
    else if (type === 'end') val = (editingTarget?.trimEnd && editingTarget.trimEnd > 0) ? editingTarget.trimEnd : playerState.duration;
    else if (type === 'duration') {
         const s = editingTarget?.trimStart || 0;
         const e = (editingTarget?.trimEnd && editingTarget.trimEnd > 0) ? editingTarget.trimEnd : playerState.duration;
         val = e - s;
    }
    setTimeEditModal({ isOpen: true, type, value: val });
  };

  const handleModalSave = (val: number) => {
     const type = timeEditModal.type;
     if (type === 'start') updateTargetItem(i => ({ ...i, trimStart: val }));
     else if (type === 'end') updateTargetItem(i => ({ ...i, trimEnd: val }));
     else if (type === 'duration') {
         const start = editingTarget?.trimStart || 0;
         updateTargetItem(i => ({ ...i, trimEnd: start + val }));
     } else if (type === 'fade_auto') {
         // ACTIVATE AUTO FADE WITH SPECIFIC DURATION - Force integer
         const intVal = Math.round(val);
         updateTargetItem(i => ({ ...i, hasFadeOut: true, fadeOutDuration: intVal }));
     } else if (type === 'fade_manual') {
         // UPDATE GLOBAL MANUAL FADE SETTING - Force integer
         const intVal = Math.round(val);
         setGlobalFadeDuration(intVal);
         saveSettings({ globalFadeDuration: intVal });
     }
  };

  const handleResetTrackConditions = () => {
     updateTargetItem(i => ({
         ...i,
         trimStart: 0,
         trimEnd: 0,
         customGain: 1.0,
         hasFadeOut: false,
         fadeOutDuration: 5.0 // Reset to default
     }));
  };

  const handleDeleteSfx = (index: number) => {
    setConfirmModal({
         isOpen: true,
         title: t.delete_sfx_title,
         message: t.delete_sfx_msg,
         confirmText: t.btn_remove,
         cancelText: t.btn_cancel,
         action: () => {
             playlistActions.updateSfx(index, undefined);
             if (selectedSfxIndex === index) setEditingSfxIndex(null);
             setConfirmModal(prev => ({ ...prev, isOpen: false }));
         }
     });
  };

  const handleRawSaveRequest = async (content: string) => {
      let parsed: ParsedAtz;
      try {
          parsed = parseAtz(content, isAndroid);
      } catch (error) {
          alert("Errore nella scaletta: " + (error as Error).message);
          return;
      }

      const sameReference = (old: Song | SfxItem, item: Song | SfxItem) => {
          const oldPath = old.path || old.originalFileName || old.url;
          return oldPath === item.path &&
              (old[ATZ_PATH_KIND] ?? fileReference(oldPath, isAndroid).kind) === item[ATZ_PATH_KIND];
      };
      const availableSongs = playlistState.songs.slice();
      const songs = parsed.songs.map(song => {
          if (song.type === 'separator') return song;
          const index = availableSongs.findIndex(old => old.type !== 'separator' && sameReference(old, song));
          if (index < 0) return song;
          const [old] = availableSongs.splice(index, 1);
          return { ...song, url: old.url, id: old.id };
      });
      const sfx = parsed.sfx.map((item, index) => {
          const old = playlistState.sfxItems[index];
          return item && old && sameReference(old, item) ? { ...item, url: old.url, id: old.id } : item;
      });

      const path = playlistState.sourceFilePath ?? undefined;
      const revision = playlistActions.getLoadRevision();
      const resolved = await resolvePlaylistForLoad({ ...parsed, songs, sfx },
          await getAtzLoadContext(isAndroid, path, playlistState.sourceDirectory), getAtzLoadAdapter(isAndroid));
      if (revision !== playlistActions.getLoadRevision()) return;
      if (resolved.issues.length) {
          alert(resolved.issues.map(describeAtzLoadIssue).join('\n'));
          return;
      }
      await handlePlaylistLoaded(resolved.songs, resolved.sfx, playlistState.sourceFileName, path,
          playlistState.sourceDirectory, resolved.script, playlistState.workspace, false);
      setRawEditorOpen(false);
  };

  const remoteSyncPath = playlistState.sourceFilePath || undefined;

  // --- RENDER VARS ---
  const currentDurationDisplay = editingTarget ? Math.max(0, ((editingTarget.trimEnd && editingTarget.trimEnd > 0) ? editingTarget.trimEnd : playerState.duration) - (editingTarget.trimStart || 0)) : 0;
  const currentTrimEndDisplay = editingTarget ? ((editingTarget.trimEnd && editingTarget.trimEnd > 0) ? editingTarget.trimEnd : playerState.duration) : 0;
  const currentTrimStartDisplay = editingTarget ? (editingTarget.trimStart || 0) : 0;
  const waveformHeightClass = showWaveform 
      ? (appMode === 'editing' ? 'h-32' : (isCompactView ? 'h-12' : 'h-20')) 
      : 'h-0 border-none';

  // --- PINNED LOGIC FOR DESKTOP ---
  const isPinnedDesktop = chatPinned && !isAndroid;
  const isNotesPinnedDesktop = (notesPinned || !!(loadedScriptHtml && loadedScriptHtml.trim())) && !isAndroid;

  const threeColumns = isPinnedDesktop || isNotesPinnedDesktop;
  const windowsColumns = useWindowsColumns(windowsPdfScript, threeColumns, notesPinned, setNotesPinned);
  const windowsGrid = threeColumns
      ? `${windowsColumns.left}% minmax(0, 1fr) ${windowsColumns.right}%`
      : `${windowsColumns.left}% minmax(0, 1fr)`;

  const scriptOverlay = isAndroid && AndroidPdfPanel && ((canUsePadScript && !padDownloadRequired) || canReadOfflineScript) && (
      <>
          {(showPadScript || activePadDocument) && (
              <div className="fixed inset-0 z-[110] bg-slate-950" style={{ visibility: showPadScript ? 'visible' : 'hidden' }}
                  aria-hidden={!showPadScript}>
                  <Suspense fallback={<p className="p-3 text-white">Apertura copione…</p>}>
                      <AndroidPdfPanel remoteDocument={activePadDocument ?? null} active={showPadScript}
                          onSwitchToSfx={bothPadFunctions ? () => setPadView('sfx') : undefined}
                          onCloseOffline={canReadOfflineScript ? () => setOfflineScriptOpen(false) : undefined} />
                  </Suspense>
              </div>
          )}
          {canReadOfflineScript && !showPadScript && (
              <button type="button" className="fixed right-2 top-1 z-[111] rounded border border-slate-600 bg-slate-900 p-1.5 text-xs font-bold text-white"
                  onClick={() => setOfflineScriptOpen(true)}>COPIONE</button>
          )}
      </>
  );

  const masterAwaitingAuthorization = windowsPdfScript && remoteSync.role === 'master'
      && remoteSync.status === 'connected' && remoteSync.clients.some(client => client.permissionConfirmed === false);

  if (!playlistState.isPlaylistLoaded) {
      return (
          <div className="h-screen w-screen bg-slate-950 flex justify-center overflow-hidden relative">
            <div className="h-full w-full flex flex-col transition-all duration-300">
                <FileLoader 
                    onPlaylistLoaded={handlePlaylistLoaded}
                    onOpenInfo={() => setInfoModalOpen(true)}
                    initialPath={lastExplorerPath}
                    onPathChange={setLastExplorerPath}
                    language={language}
                    onSettingsRequest={() => setSettingsModalOpen(true)} 
                    appVersion={APP_VERSION}
                />
            </div>
            
            {/* NETWORK ICON - LOADING SCREEN - FORCE VISIBILITY */}
            <div className="absolute bottom-6 right-6 z-[9999]">
                <button 
                    onClick={() => setNetworkModalOpen(true)}
                    className={`p-3 rounded-full shadow-lg border transition-all ${remoteSync.status === 'connected' ? 'bg-emerald-600 text-white border-emerald-500' : 'bg-slate-800 text-indigo-400 border-slate-700 hover:border-indigo-500'}`}
                >
                    <Wifi className="w-6 h-6" />
                </button>
            </div>
            
            <InfoModal isOpen={infoModalOpen} onClose={() => setInfoModalOpen(false)} t={t} appVersion={APP_VERSION} />
            {scriptOverlay}
            <NetworkModal 
                isOpen={networkModalOpen || padDownloadRequired}
                onClose={() => { if (!padDownloadPending) setNetworkModalOpen(false); }}
                sync={remoteSync} 
                t={t} 
                clientPin={clientPin}
                onChangeClientPin={(val) => { setClientPin(val); saveSettings({ clientPin: val }); }}
                serverPin={serverPin}
                clientName={clientName}
                // PASS DOWNLOAD STATE & HANDLERS
                isDownloading={isDownloading} padDownloadRequired={padDownloadRequired}
                downloadProgress={downloadProgress}
                downloadStatusText={downloadStatusText}
                errorDetails={errorDetails}
                showErrorDialog={showErrorDialog}
                onDownloadRequest={handleDownloadMedia}
                onShowErrorDialog={() => setShowErrorDialog(true)}
                onCloseErrorDialog={() => setShowErrorDialog(false)}
            />
            <SettingsModal 
                isOpen={settingsModalOpen} 
                onClose={() => setSettingsModalOpen(false)}
                currentLang={language}
                onSelectLang={(lang) => { setLanguage(lang); saveSettings({ language: lang }); }}
                enableNetwork={enableNetwork}
                onToggleNetwork={(val) => { setEnableNetwork(val); saveSettings({ enableNetwork: val }); }}
                enableBeep={enableBeep}
                onToggleBeep={(val) => { setEnableBeep(val); saveSettings({ enableBeep: val }); }}
                callTimeout={callTimeout}
                onChangeTimeout={(val) => { setCallTimeout(val); saveSettings({ callTimeout: val }); }}
                serverPin={serverPin}
                onChangeServerPin={(val) => { setServerPin(val); saveSettings({ serverPin: val }); }}
                clientName={clientName}
                onChangeClientName={(val) => { setClientName(val); saveSettings({ clientName: val }); }}
            />
          </div>
      );
  }

  return (
    <div className={`h-screen w-screen bg-black flex overflow-hidden relative transition-all duration-500
        ${isControlsDisabled ? 'ring-8 ring-inset ring-indigo-900/50 opacity-90' : ''}`}>
      <div className={`h-full w-full flex flex-col ${appMode === 'presentation' ? 'bg-black' : 'bg-slate-950'} transition-all duration-300`}>
          <input type="file" ref={windowsFileInputRef} onChange={handleWindowsFileSelect} className="hidden" accept="audio/*,.mp3,.wav,.ogg,.m4a" />

          {pickerState.isOpen && (
              <div className="fixed inset-0 z-[200] bg-black/50 backdrop-blur-sm animate-in fade-in duration-200">
                  <div className="w-full h-full flex items-center justify-center p-6">
                      <div className="w-full h-full max-w-5xl bg-slate-950 rounded-2xl shadow-2xl overflow-hidden border border-slate-800">
                          <FileLoader 
                              pickerMode={pickerState.target !== 'save' && pickerState.target !== 'save_config' && pickerState.target !== 'load'}
                              onClose={() => setPickerState(prev => ({...prev, isOpen: false}))}
                              onFileSelect={handlePickerSelect}
                              onPlaylistLoaded={pickerState.target === 'load' ? handlePlaylistLoaded : () => {}}
                              onOpenInfo={() => {}} 
                              initialPath={pickerState.target === 'save' && playlistState.sourceFilePath
                                  ? EstraiPath(playlistState.sourceFilePath) || (isAndroid ? '.' : '') : lastExplorerPath}
                              onPathChange={setLastExplorerPath}
                              saveMode={pickerState.target === 'save' || pickerState.target === 'save_config'}
                              defaultFileName={pickerState.target === 'save_config' ? 'settings.json' : playlistState.sourceFileName}
                              onSaveCurrent={pickerState.target === 'save' && playlistState.sourceFilePath ? handleSaveCurrentPlaylist : undefined}
                              onSave={handleSaveFromLoader}
                              language={language}
                          />
                      </div>
                  </div>
              </div>
          )}

          {windowsColumns.configurationNotice && (
              <div role="status" className={`pointer-events-none fixed bottom-28 right-4 z-[105] max-w-sm rounded-lg border px-4 py-2 text-sm text-white shadow-lg ${
                  windowsColumns.configurationNotice.error ? 'border-amber-500 bg-slate-900' : 'border-emerald-500 bg-slate-900'
              }`}>
                  {windowsColumns.configurationNotice.message}
              </div>
          )}

          <div className={`flex-1 min-h-0 overflow-hidden relative ${windowsPdfScript ? 'grid' : 'flex'}`}
              style={windowsPdfScript ? { gridTemplateColumns: windowsGrid } : undefined}
              onMouseMove={(e) => (!isPinnedDesktop && !isNotesPinnedDesktop) && isDragging.current && handleDragMove(e.nativeEvent)} onMouseUp={handleDragEnd}>
              <div 
                style={windowsPdfScript ? undefined : { width: threeColumns ? '30%' : (appMode === 'editing' ? `${leftPanelWidth}%` : '40%') }}
                className={`flex flex-col border-r border-slate-800 relative z-10 bg-slate-900/50 overflow-hidden ${windowsPdfScript ? 'min-w-0' : 'min-w-[250px] transition-[width] duration-300 ease-in-out'}`}
              >
                <PlaylistView 
                    songs={playlistState.songs}
                    currentIndex={playlistState.currentIndex}
                    isPlaying={playerState.isPlaying && editingSfxIndex === null} 
                    onSongSelect={(idx) => requestSongSelect(idx)}
                    onLoadNew={handleLoadNewRequest} 
                    onLoadSingle={handleLoadSingle}
                    onAddTrack={() => handleOpenPicker('track')} 
                    onAddSeparator={handleAddSeparator} // PASS HANDLER
                    onReorder={playlistActions.reorderSongs}
                    onDeleteSong={handleDeleteSong}
                    appMode={appMode}
                    onRequestModeChange={handleModeChangeRequest} 
                    playedSongIds={playlistState.playedSongIds}
                    onRequestReset={requestReset}
                    onSavePlaylist={handleRequestSavePlaylist} 
                    showWaveform={showWaveform}
                    onToggleWaveform={() => setShowWaveform(!showWaveform)}
                    onOpenRawEditor={handleOpenRawEditor}
                    onReloadConfiguration={windowsPdfScript ? windowsColumns.reloadConfiguration : undefined}
                    workspaceMenu={windowsPdfScript ? {
                        names: windowsColumns.workspaces,
                        active: windowsColumns.activeWorkspace,
                        onApply: windowsColumns.applyWorkspace,
                        onSave: windowsColumns.saveWorkspace,
                        onSaveAs: () => setWorkspaceNameOpen(true),
                        onAssociate: () => setWorkspaceAssociationOpen(true),
                    } : undefined}
                    onOpenInfo={() => setInfoModalOpen(true)}
                    onRelink={(idx) => handleOpenPicker('relink', idx)} 
                    language={language}
                    onLanguageRequest={() => setSettingsModalOpen(true)} 
                    playlistFileName={playlistState.sourceFileName} 
                    isCompactView={isCompactView}
                    compactSfxWarnings={isCompactView && appMode === 'presentation' && playlistState.sfxItems.some(sfxFileIsMissing) ? (
                        <div className="grid grid-cols-2 gap-2">
                            {playlistState.sfxItems.map((item, index) => item && sfxFileIsMissing(item) && (
                                <div key={index} className="min-w-0 flex items-center gap-2 rounded-xl border border-[#D99B37] bg-[#29211B] p-2"
                                    title={item.path || item.originalFileName}>
                                    <AlertTriangle className="w-6 h-6 shrink-0 text-[#FFC34D]" strokeWidth={2.5} aria-hidden="true" />
                                    <div className="min-w-0">
                                        <div className="truncate text-xs font-bold text-white">{item.label || `SFX ${index + 1}`}</div>
                                        <div className="truncate text-[10px] font-bold text-[#FFC34D]">{t.missing_file}</div>
                                    </div>
                                </div>
                            ))}
                        </div>
                    ) : undefined}
                    onToggleCompactView={() => setIsCompactView(!isCompactView)}
                    onToggleSfxPad={() => setIsSfxPadMode(!isSfxPadMode)}
                    isSfxPadMode={isSfxPadMode}
                    isPadForced={isPadForced}
                    appVersion={APP_VERSION}
                    isAndroid={isAndroid}
                    onOpenLog={(!isAndroid && logFileExists && appMode === 'editing') ? handleOpenLogViewer : undefined}
                    readOnly={isControlsDisabled} 
                    onRenameSong={(idx) => setRenameModal({isOpen: true, index: idx, name: playlistState.songs[idx].title})}
                    hasUnsavedChanges={playlistState.hasUnsavedChanges}
                    // PASS TIMER PROPS
                    showStartTime={showStartTime}
                    showEndTime={showEndTime}
                    // PIN NOTES PROPS
                    onTogglePinNotes={() => {
                        const newVal = !notesPinned;
                        setNotesPinned(newVal);
                        if (!newVal && !chatPinned) setLeftPanelWidth(40);
                    }}
                    isNotesPinned={notesPinned || !!(loadedScriptHtml && loadedScriptHtml.trim())}
                    hasScript={!!(loadedScriptHtml && loadedScriptHtml.trim())}
                    onRequestOpenScript={() => {
                        if (windowsPdfScript) {
                            showPdfScript();
                            return;
                        }
                        setScriptPanelOpen(true);
                        if (!isAndroid) setNotesPinned(true);
                    }}
                    // PASS REPOSITION HANDLER
                    onRepositionRequest={handleRepositionRequest}
                />
              </div>

              {windowsPdfScript && (threeColumns ? (['left', 'right'] as const) : (['two'] as const)).map(divider => (
                  <div key={divider} onPointerDown={event => windowsColumns.startDrag(event, divider)}
                      role="separator" aria-orientation="vertical"
                      aria-label={divider === 'right' ? 'Divisore note e chat' : 'Divisore scaletta'}
                      className="absolute inset-y-0 w-4 -translate-x-1/2 z-20 cursor-col-resize hover:bg-emerald-500/20 active:bg-emerald-500/50 transition-colors flex items-center justify-center group touch-none"
                      style={{ left: `${divider === 'right' ? 100 - windowsColumns.right : windowsColumns.left}%` }}>
                      <div className="w-1 h-8 bg-slate-700 rounded-full group-hover:bg-emerald-400 group-active:bg-emerald-300"></div>
                  </div>
              ))}

              {!windowsPdfScript && appMode === 'editing' && !threeColumns && (
                  <div
                      onMouseDown={handleDragStart}
                      onTouchStart={handleDragStart}
                      className="w-4 -ml-2 z-20 cursor-col-resize hover:bg-emerald-500/20 active:bg-emerald-500/50 transition-colors flex items-center justify-center group"
                      style={{ touchAction: 'none' }} 
                  >
                      <div className="w-1 h-8 bg-slate-700 rounded-full group-hover:bg-emerald-400 group-active:bg-emerald-300"></div>
                  </div>
              )}

              <div className="flex-1 flex flex-col bg-slate-900 border-l border-slate-800 min-w-0 overflow-hidden relative">
                
                {/* --- RELOCATED NETWORK & CHAT BUTTONS (ABSOLUTE POSITIONING) --- */}
                {!pickerState.isOpen && (
                    <div className="absolute top-4 right-4 z-50 flex gap-2">
                        <button 
                            onClick={() => setNetworkModalOpen(true)}
                            className={`p-1.5 rounded-full border transition-all shadow-lg flex items-center gap-2 px-3 ${
                                masterAwaitingAuthorization
                                    ? 'bg-orange-500 text-white border-orange-400 hover:bg-orange-400'
                                        + (networkModalOpen ? '' : ' motion-safe:animate-[pulse_1s_ease-in-out_infinite]')
                                    : remoteSync.status === 'connected'
                                        ? 'bg-emerald-600/90 text-white border-emerald-500 hover:bg-emerald-500'
                                        : 'bg-slate-800/80 text-indigo-400 border-slate-600 hover:border-indigo-500'
                            }`}
                        >
                            <Wifi className="w-4 h-4" />
                            {remoteSync.status === 'connected' && <span className="text-xs font-bold uppercase">{remoteSync.role === 'master' ? `Master (${remoteSync.clientCount})` : 'Slave'}</span>}
                        </button>
                        {remoteSync.status === 'connected' && (
                            <button 
                                onClick={() => {
                                    if (callStatus === 'connected' && !isChatOpen) {
                                        // HANDLE GHOST WINDOW LOGIC
                                        setIsChatOpen(true);
                                        if (!isAndroid && notesPinned) setChatPinned(true);
                                    } else {
                                        handleStartCall();
                                    }
                                }}
                                className={`p-2 rounded-full border transition-all shadow-lg flex items-center justify-center ${
                                    callStatus === 'ringing'
                                        ? 'bg-amber-500 text-white border-amber-400 animate-pulse ring-4 ring-amber-500/30'
                                        : callStatus === 'calling'
                                            ? 'bg-emerald-600 text-white border-emerald-500 animate-pulse'
                                            : callStatus === 'connected'
                                                ? 'bg-emerald-500 text-white border-emerald-400'
                                                : 'bg-white text-slate-900 border-slate-300 hover:bg-slate-100'
                                }`}
                                title={callStatus === 'ringing' ? t.call_answer : t.chat_title}
                            >
                                {callStatus === 'ringing' ? <PhoneIncoming className="w-5 h-5" /> : (callStatus === 'calling' ? <PhoneCall className="w-5 h-5" /> : <Phone className="w-5 h-5" />)}
                            </button>
                        )}
                    </div>
                )}

                {dedicatedSfx && selectedSfxIndex !== null && isDedicatedSfxOpen && (
                    <SfxEditor
                        ref={sfxEditorRef}
                        key={`${selectedSfxIndex}:${dedicatedSfx.id}:${dedicatedSfx.url}`}
                        index={selectedSfxIndex}
                        item={dedicatedSfx}
                        language={language}
                        disabled={isControlsDisabled}
                        onSave={(changes) => {
                            const data = { ...dedicatedSfx, ...changes };
                            playlistActions.updateSfx(selectedSfxIndex, data);
                            if (remoteSync.role === 'slave') {
                                remoteSync.sendMasterCommand({ type: 'UPDATE_SONG', index: selectedSfxIndex, isSfx: true, data });
                            }
                            setEditingSfxIndex(null);
                        }}
                        onExit={() => setEditingSfxIndex(null)}
                    />
                )}
                <div className={`${waveformHeightClass} shrink-0 border-b border-slate-800 relative bg-black/40 transition-[height] duration-300 overflow-hidden${isDedicatedSfxOpen ? ' hidden' : ''}`}>
                    {showWaveform ? (
                        <Waveform 
                            url={editingTarget?.url || ''}
                            isPlaying={playerState.isPlaying && playbackSource === 'waveform'} 
                            volume={playerState.volume}
                            trimStart={editingTarget?.trimStart}
                            trimEnd={editingTarget?.trimEnd}
                            isEditing={appMode === 'editing'}
                            hasFadeOut={editingTarget?.hasFadeOut} 
                            onReady={(d) => audioControls.updateState({ duration: d })}
                            onFinish={handleTrackEnd}
                            onTimeUpdate={(t) => {
                                if (playbackSource === 'waveform') audioControls.updateState({ currentTime: t });
                                else if (appMode === 'editing' && !playerState.isPlaying) audioControls.updateState({ currentTime: t });
                            }}
                            onRegionChange={handleUpdateRegion}
                            onCursorMove={(t) => {}}
                            seekRequest={waveSeekRequestRef.current}
                            syncTime={playbackSource === 'html5' ? playerState.currentTime : null} 
                            language={language}
                        />
                    ) : (
                        <div className="w-full h-full flex items-center justify-center text-slate-600 font-mono text-xs">{t.waveform_hidden}</div>
                    )}
                </div>

                {(!isCompactView || appMode === 'editing') && (
                    <div className={`shrink-0 p-3 border-b border-slate-800 bg-slate-800/20 ${isDedicatedSfxOpen ? 'hidden' : 'flex'} flex-col gap-2`}>
                        {appMode === 'editing' && (
                            <div className="flex items-center gap-2">
                                <Scissors className="w-4 h-4 text-emerald-400" />
                                <span className="text-xs font-bold text-slate-400 uppercase tracking-wider flex items-center gap-2">
                                    Editor {editingSfxIndex !== null ? 'SFX' : (language === 'it' ? 'Traccia' : 'Track')}
                                    {editingTarget && (
                                        <span className="text-emerald-400 font-normal normal-case truncate max-w-[200px]">
                                            ({editingSfxIndex !== null ? (editingTarget as SfxItem).label : (editingTarget as Song).title})
                                        </span>
                                    )}
                                </span>
                            </div>
                        )}
                        
                        <div className={`flex items-center justify-center gap-4 w-full ${isControlsDisabled ? 'pointer-events-none' : ''}`}>
                            <div className="flex flex-col items-center gap-1">
                                <span className="text-[9px] text-slate-500 font-bold uppercase">{t.time_start}</span>
                                <div className="flex items-center gap-2">
                                    <button onClick={() => handleCaptureMark('in')} disabled={appMode !== 'editing'} className="p-2.5 bg-slate-800 border border-slate-600 rounded-lg text-emerald-400 shadow-md hover:bg-emerald-900/50 hover:text-white disabled:opacity-0 transition-colors" title={t.mark_in}><MapPin className="w-5 h-5" /></button>
                                    <div className="relative flex items-center bg-slate-900 rounded-lg border border-slate-700 p-0.5 gap-0">
                                        <button onClick={() => handleManualAdjust('start', -1)} disabled={appMode !== 'editing'} className="p-1.5 hover:bg-slate-800 rounded-l-md text-slate-400 hover:text-white disabled:opacity-30"><Minus className="w-3 h-3" /></button>
                                        <div onClick={() => handleOpenTimeModal('start')} className="w-20 bg-transparent text-center font-mono text-emerald-400 font-bold text-sm cursor-pointer py-1 select-none">
                                            {formatTimeDetail(currentTrimStartDisplay)}
                                        </div>
                                        <button onClick={() => handleManualAdjust('start', +1)} disabled={appMode !== 'editing'} className="p-1.5 hover:bg-slate-800 rounded-r-md text-slate-400 hover:text-white disabled:opacity-30"><Plus className="w-3 h-3" /></button>
                                    </div>
                                </div>
                            </div>

                            <div className="flex flex-col items-center gap-1">
                                <span className="text-[9px] text-slate-500 font-bold uppercase">{t.time_duration}</span>
                                <div className="flex items-center bg-slate-800 rounded-lg border border-slate-600 p-0.5 shadow-inner gap-0 h-[34px]">
                                    <button onClick={() => handleManualAdjust('duration', -1)} disabled={appMode !== 'editing'} className="p-1.5 hover:bg-slate-700 rounded-l-md text-slate-400 hover:text-white disabled:opacity-30"><Minus className="w-3 h-3" /></button>
                                    <div onClick={() => handleOpenTimeModal('duration')} className="w-20 bg-transparent text-center font-mono text-white font-black text-sm cursor-pointer py-1 select-none">
                                        {formatTimeDetail(currentDurationDisplay)}
                                    </div>
                                    <button onClick={() => handleManualAdjust('duration', +1)} disabled={appMode !== 'editing'} className="p-1.5 hover:bg-slate-700 rounded-r-md text-slate-400 hover:text-white disabled:opacity-30"><Plus className="w-3 h-3" /></button>
                                </div>
                            </div>

                            <div className="flex flex-col items-center gap-1">
                                <span className="text-[9px] text-slate-500 font-bold uppercase">{t.time_end}</span>
                                <div className="flex items-center gap-2">
                                    <div className="relative flex items-center bg-slate-900 rounded-lg border border-slate-700 p-0.5 gap-0">
                                        <button onClick={() => handleManualAdjust('end', -1)} disabled={appMode !== 'editing'} className="p-1.5 hover:bg-slate-800 rounded-l-md text-slate-400 hover:text-white disabled:opacity-30"><Minus className="w-3 h-3" /></button>
                                        <div onClick={() => handleOpenTimeModal('end')} className="w-20 bg-transparent text-center font-mono text-red-400 font-bold text-sm cursor-pointer py-1 select-none">
                                            {formatTimeDetail(currentTrimEndDisplay)}
                                        </div>
                                        <button onClick={() => handleManualAdjust('end', +1)} disabled={appMode !== 'editing'} className="p-1.5 hover:bg-slate-800 rounded-r-md text-slate-400 hover:text-white disabled:opacity-30"><Plus className="w-3 h-3" /></button>
                                    </div>
                                    <button onClick={() => handleCaptureMark('out')} disabled={appMode !== 'editing'} className="p-2.5 bg-slate-800 border border-slate-600 rounded-lg text-red-400 shadow-md hover:bg-red-900/50 hover:text-white disabled:opacity-0 transition-colors" title={t.mark_out}><MapPin className="w-5 h-5" /></button>
                                </div>
                            </div>
                        </div>

                        {appMode === 'editing' && (
                            <>
                                <div className="w-full h-px bg-slate-800/50" />
                                <div className="flex items-center justify-center gap-4 w-full animate-in fade-in slide-in-from-top-2">
                                    
                                    {/* WRAPPER PER CONTROLLI DISABILITATI IN SOLA LETTURA */}
                                    <div className={`flex items-center gap-4 ${isControlsDisabled ? 'pointer-events-none opacity-50' : ''}`}>
                                        <button
                                            onClick={() => (playerState.isPlaying && playbackSource === 'waveform' ? requestPause() : handleEditorPlay())}
                                            className={`w-10 h-10 rounded-full flex items-center justify-center transition-all ${playerState.isPlaying && playbackSource === 'waveform' ? 'bg-indigo-500/20 text-indigo-400 border border-indigo-500/50' : 'bg-slate-800 text-slate-300 border border-slate-600 hover:text-white hover:border-white'}`}
                                            title={t.play_raw_tooltip}
                                        >
                                            {playerState.isPlaying && playbackSource === 'waveform' ? <PauseCircle className="w-6 h-6" /> : <PlayCircle className="w-6 h-6" />}
                                        </button>

                                        <button onClick={handleResetTrackConditions} className="h-10 w-10 flex items-center justify-center rounded-lg border border-slate-700 bg-slate-900 text-slate-500 hover:text-white hover:border-white transition-all shadow-sm" title={t.reset_track_tooltip}><RefreshCcw className="w-4 h-4" /></button>
                                        
                                        <div className="flex items-center gap-3 bg-slate-900 p-2 rounded-xl border border-slate-700">
                                            <span className="text-[10px] text-slate-500 font-bold uppercase w-12 text-right">{t.volume}</span>
                                            <input type="range" min="0" max="1" step="0.01" value={editingTarget?.customGain || 1.0} onChange={(e) => updateTargetItem(i => ({...i, customGain: parseFloat(e.target.value)}))} className="w-32 h-1 bg-slate-700 rounded-lg appearance-none cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:bg-indigo-400 [&::-webkit-slider-thumb]:rounded-full hover:[&::-webkit-slider-thumb]:bg-white" />
                                            <span className="font-mono text-xs w-10 text-center text-indigo-400 font-bold">{Math.round((editingTarget?.customGain || 1)*100)}%</span>
                                        </div>

                                        {/* MODIFIED FADE BUTTON */}
                                        <button 
                                            onClick={handleToggleFade}
                                            className={`h-10 px-4 rounded-lg border flex items-center gap-2 transition-all ${editingTarget?.hasFadeOut ? 'bg-rose-900/40 border-rose-500 text-rose-400' : 'bg-slate-900 border-slate-700 text-slate-500 opacity-60'}`}
                                            title={editingTarget?.hasFadeOut ? `Fade attivo: ${editingTarget.fadeOutDuration || 5}s (Clicca per modificare)` : "Clicca per attivare Fade"}
                                        >
                                            <Wind className="w-4 h-4" />
                                            <span className="text-xs font-bold">{t.fade_btn}</span>
                                            {editingTarget?.hasFadeOut && (
                                                <span className="bg-black/30 px-1.5 py-0.5 rounded text-[10px] font-mono border border-rose-500/30">
                                                    {editingTarget.fadeOutDuration || 5}s
                                                </span>
                                            )}
                                        </button>

                                        {editingSfxIndex === null && (
                                            <button 
                                                onClick={() => setNoteModalOpen(true)}
                                                className="h-10 w-10 ml-2 rounded-xl border border-slate-600 bg-slate-800 text-amber-400 hover:text-white hover:border-amber-500 transition-all flex items-center justify-center"
                                                title={t.edit_note_tooltip}
                                            >
                                                <StickyNote className="w-5 h-5" />
                                            </button>
                                        )}
                                    </div>

                                    {/* --- REMOTE SYNC BUTTON (Visible ONLY in SLAVE Mode) --- */}
                                    {/* FIX: MOVED OUTSIDE POINTER-EVENTS-NONE CONTAINER TO BE CLICKABLE */}
                                    {remoteSync.role === 'slave' && (
                                        <button
                                            ref={localSaveBtnRef}
                                            onClick={handleLocalCommit}
                                            className="h-10 w-10 ml-2 rounded-xl border border-emerald-500/50 bg-slate-800 text-emerald-400 hover:text-white hover:bg-emerald-600 transition-all flex items-center justify-center shadow-lg"
                                            title={t.commit_tooltip}
                                        >
                                            <Send className="w-5 h-5" />
                                        </button>
                                    )}
                                </div>
                            </>
                        )}
                    </div>
                )}

                <div className={`flex flex-col min-h-0 bg-slate-900/50 ${isCompactView && appMode === 'presentation' && !scriptPanelOpen ? 'shrink-0 border-b border-slate-800' : 'flex-1'} ${isControlsDisabled ? 'pointer-events-none' : ''}`}>
                    {appMode === 'editing' && (
                        <div className="p-2 border-b border-slate-800 flex items-center gap-2 bg-slate-800/30">
                            <Zap className="w-4 h-4 text-amber-400" />
                            <span className="text-xs font-bold text-slate-400 uppercase tracking-wider">{t.sfx_section}</span>
                        </div>
                    )}
                    <div className={`overflow-y-auto relative ${isCompactView && appMode === 'presentation' && !scriptPanelOpen ? 'p-1' : 'flex-1 p-2'}`}>
                        <div className={`${scriptPanelOpen && appMode === 'presentation' ? 'flex flex-col w-56 gap-2 absolute top-2 left-2 z-10' : (isCompactView && appMode === 'presentation' ? 'flex flex-row w-full justify-evenly items-center' : 'grid grid-cols-3 gap-2 h-full')}`}>
                            {playlistState.sfxItems.map((sfx, idx) => {
                                if (isCompactView && appMode === 'presentation' && (!sfx || !sfx.url)) return null;
                                const isPlaying = activeSfxIndices.has(idx); 
                                const isEditingThis = useDedicatedSfxEditor ? isDedicatedSfxOpen && selectedSfxIndex === idx : editingSfxIndex === idx;
                                const hasFile = sfx && sfxIsPlayable(sfx);
                                const showPlaybackIndicator = useDedicatedSfxEditor && isPlaying && hasFile;
                                const missingFile = sfxFileIsMissing(sfx);
                                const hasGain = sfx && sfx.customGain !== 1.0;
                                const hasCuts = sfx && ((sfx.trimStart && sfx.trimStart > 0) || (sfx.trimEnd && sfx.trimEnd > 0));
                                const hasFade = sfx && sfx.hasFadeOut;
                                return (
                                    <div
                                        key={idx}
                                        role="button"
                                        tabIndex={0}
                                        title={showPlaybackIndicator ? sfx?.label || `SFX ${idx + 1}` : undefined}
                                        onClick={() => requestSfxPlay(idx, true)}
                                        className={`relative group rounded-xl border-2 flex flex-col items-center justify-center p-2 transition-all cursor-pointer active:scale-95 shadow-lg
                                            ${scriptPanelOpen && appMode === 'presentation' ? 'w-full h-20 shrink-0' : (isCompactView && appMode === 'presentation' ? 'w-24 h-12' : 'h-20')} 
                                            ${missingFile ? 'bg-[#29211B] border-[#D99B37]' : hasFile
                                                ? (isPlaying 
                                                    ? 'bg-lime-900/40 border-lime-500/80 shadow-[0_0_15px_rgba(132,204,22,0.2)]' 
                                                    : isEditingThis 
                                                        ? 'bg-indigo-900/40 border-indigo-500 ring-2 ring-indigo-500/20' 
                                                        : 'bg-slate-800 border-slate-700 hover:border-amber-500 hover:bg-slate-700') 
                                                : 'bg-slate-900/50 border-slate-800 opacity-60 hover:opacity-100 hover:border-slate-600'
                                            } ${useDedicatedSfxEditor && isEditingThis && isPlaying ? 'ring-2 ring-indigo-500' : ''}`}
                                    >
                                        {!isAndroid && (
                                            <div className="absolute top-1 left-2 text-sm font-black text-slate-500 group-hover:text-white transition-colors pointer-events-none z-10">
                                                {idx + 1}
                                            </div>
                                        )}
                                        {hasFile ? (
                                            <>
                                                {showPlaybackIndicator ? <SfxPlaybackIndicator index={idx} read={readSfxRemaining} /> : (
                                                <div className="flex items-center gap-2 mb-1">
                                                    <div className={`rounded-full flex items-center justify-center transition-colors 
                                                        ${isCompactView && appMode === 'presentation' ? 'w-4 h-4' : 'w-6 h-6'}
                                                        ${isPlaying ? 'bg-lime-500 text-slate-900' : (isEditingThis ? 'bg-indigo-500 text-white' : 'bg-amber-500/10 group-hover:bg-amber-500/20')}`}>
                                                        {isPlaying ? <Volume2 className="w-3 h-3 fill-current" /> : (isEditingThis ? <Play className="w-3 h-3 fill-white" /> : <Zap className="w-3 h-3 text-amber-500" />)}
                                                    </div>
                                                    {!isCompactView && (
                                                        <div className="flex items-center gap-0.5 opacity-80 pointer-events-none">
                                                            {hasGain && <SignalHigh className={`w-3 h-3 ${isEditingThis ? 'text-indigo-300' : 'text-slate-400'}`} />}
                                                            {hasCuts && <Scissors className={`w-3 h-3 ${isEditingThis ? 'text-indigo-300' : 'text-slate-400'}`} />}
                                                            {hasFade && <Wind className={`w-3 h-3 ${isEditingThis ? 'text-indigo-300' : 'text-slate-400'}`} />}
                                                        </div>
                                                    )}
                                                </div>
                                                )}
                                                {!showPlaybackIndicator && sfxDurations[idx] && (
                                                    <div className="absolute bottom-1 right-1 md:bottom-1 md:right-2 text-[9px] md:text-[10px] font-mono text-slate-500 z-10 pointer-events-none">
                                                        {formatTimeDetail(sfxDurations[idx])}
                                                    </div>
                                                )}
                                                <span className={`font-bold truncate w-full text-center pointer-events-none ${showPlaybackIndicator ? 'text-lime-100' : isPlaying ? 'text-lime-400' : (isEditingThis ? 'text-indigo-300' : 'text-white')} ${isCompactView && appMode === 'presentation' ? 'text-[10px] leading-none' : 'text-xs'}`}>{sfx.label || `SFX ${idx+1}`}</span>
                                                {appMode === 'editing' && (
                                                    <div className="absolute top-1 right-1 flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                                                        <div 
                                                            onClick={(e) => { e.stopPropagation(); setRenameModal({isOpen: true, index: idx, name: sfx.label || `SFX ${idx+1}`, type: 'sfx'}); }}
                                                            className="p-1 bg-amber-900/80 rounded-full text-amber-200 hover:bg-amber-600 hover:text-white"
                                                            title="Rinomina"
                                                        >
                                                            <Type className="w-3 h-3" />
                                                        </div>
                                                        <div 
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                if (useDedicatedSfxEditor) {
                                                                    if (idx !== selectedSfxIndex) confirmSfxNavigation(() => setEditingSfxIndex(idx));
                                                                } else {
                                                                    setEditingSfxIndex(idx);
                                                                    performStop('local');
                                                                }
                                                            }}
                                                            className="p-1 bg-indigo-900/80 rounded-full text-indigo-200 hover:bg-indigo-600 hover:text-white"
                                                            title="Proprietà"
                                                        >
                                                            <Edit2 className="w-3 h-3" />
                                                        </div>
                                                        <div 
                                                            onClick={(e) => { e.stopPropagation(); handleDeleteSfx(idx); }}
                                                            className="p-1 bg-red-900/80 rounded-full text-red-200 hover:bg-red-600 hover:text-white"
                                                            title="Rimuovi"
                                                        >
                                                            <X className="w-3 h-3" />
                                                        </div>
                                                    </div>
                                                )}
                                            </>
                                        ) : (
                                            <>
                                                {missingFile ? (
                                                    <div className="flex flex-col items-center justify-center gap-0.5 overflow-hidden w-full h-full px-1"
                                                        title={sfx?.path || sfx?.originalFileName}>
                                                        <AlertTriangle className="w-6 h-6 shrink-0 text-[#FFC34D]" strokeWidth={2.5} aria-hidden="true" />
                                                        <span className="text-xs font-bold text-white text-center truncate w-full">{sfx?.label || `SFX ${idx + 1}`}</span>
                                                        <span className="text-[9px] leading-none font-bold text-[#FFC34D] truncate w-full text-center">{t.missing_file}</span>
                                                    </div>
                                                ) : (
                                                    <div className="flex flex-col items-center justify-center gap-1 opacity-50 group-hover:opacity-100 text-slate-500 overflow-hidden w-full h-full p-1">
                                                        <Plus className="w-5 h-5 shrink-0" />
                                                        <span className="text-[10px] font-bold text-center truncate w-full">
                                                            {sfx && sfx.label ? sfx.label : 'ADD SFX'}
                                                        </span>
                                                    </div>
                                                )}
                                                {appMode === 'editing' && (
                                                    <div className="absolute top-1 right-1 flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                                                        <div 
                                                            onClick={(e) => { e.stopPropagation(); setRenameModal({isOpen: true, index: idx, name: (sfx && sfx.label) ? sfx.label : `SFX ${idx+1}`, type: 'sfx'}); }}
                                                            className="p-1 bg-amber-900/80 rounded-full text-amber-200 hover:bg-amber-600 hover:text-white"
                                                            title="Testo / Rinomina"
                                                        >
                                                            <Type className="w-3 h-3" />
                                                        </div>
                                                        {sfx && sfx.label && (
                                                            <div 
                                                                onClick={(e) => { e.stopPropagation(); playlistActions.updateSfx(idx, undefined); }}
                                                                className="p-1 bg-red-900/80 rounded-full text-red-200 hover:bg-red-600 hover:text-white"
                                                                title="Rimuovi Testo"
                                                            >
                                                                <X className="w-3 h-3" />
                                                            </div>
                                                        )}
                                                    </div>
                                                )}
                                            </>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                </div>

                {/* --- BOTTOM NOTE PREVIEW (ONLY IF NOT PINNED) --- */}
                {editingSfxIndex === null && !isNotesPinnedDesktop && (appMode === 'presentation' || !isAndroid) && (editingTarget as Song)?.type !== 'separator' && (
                    <div className="shrink-0 bg-slate-900 p-3 border-t border-slate-800">
                        <div className={`flex items-start gap-3 ${isCompactView ? 'h-24' : 'h-20'}`}>
                            <button 
                                disabled={true}
                                className="p-2 rounded-lg border border-amber-500/30 shrink-0 transition-all bg-amber-900/20 text-amber-400 cursor-default"
                            >
                                <StickyNote className="w-5 h-5" />
                            </button>
                            <div className="flex-1 h-full">
                                <div className={`w-full h-full rounded-lg p-2 text-sm font-bold leading-relaxed overflow-y-auto custom-scrollbar ${
                                    (editingTarget as Song)?.note 
                                    ? 'bg-amber-500/10 border border-amber-500/30 text-amber-200' 
                                    : 'bg-slate-800/50 border border-slate-800 text-slate-600 italic'
                                }`}>
                                    <span className="whitespace-pre-wrap">
                                        {(editingTarget as Song)?.note || t.no_note_placeholder}
                                    </span>
                                </div>
                            </div>
                        </div>
                    </div>
                )}
              </div>

              {/* --- RIGHT COLUMN CONTAINER (CHAT & NOTES PINNED) --- */}
              {(isPinnedDesktop || isNotesPinnedDesktop) && (
                  <div className={`border-l border-slate-800 bg-slate-950 flex flex-col ${windowsPdfScript ? 'min-w-0 overflow-hidden' : 'w-[25%] shrink-0 transition-all duration-300 ease-in-out'}`}>
                      {/* 1. NOTES PANEL (Top) */}
                      {isNotesPinnedDesktop && (
                          <div className={`flex-1 min-h-0 ${isPinnedDesktop ? 'border-b border-slate-800' : ''}`}>
                              <NotesPanel 
                                  targetItem={editingTarget} 
                                  isSfx={editingSfxIndex !== null}
                                  onUpdateNote={(val) => {
                                      if (remoteSync.role === 'slave' && editingSfxIndex === null) { 
                                          remoteSync.sendMasterCommand({ type: 'UPDATE_SONG', index: playlistState.currentIndex, isSfx: false, data: { ...editingTarget, note: val } }); 
                                      } else { 
                                          updateTargetItem(i => ({...i, note: val})); 
                                      }
                                  }}
                                  readOnly={isControlsDisabled}
                                  onClose={!!(loadedScriptHtml && loadedScriptHtml.trim()) ? undefined : () => {
                                      setNotesPinned(false);
                                      if (!chatPinned) setLeftPanelWidth(40);
                                  }}
                              />
                          </div>
                      )}

                      {/* 2. CHAT PANEL (Bottom) */}
                      {isPinnedDesktop && isChatOpen && (
                          <div className={`${isNotesPinnedDesktop ? 'flex-1 min-h-0' : 'flex-1 h-full'}`}>
                                <ChatModal 
                                  isOpen={true} 
                                  messages={chatMessages}
                                  onSendMessage={handleSendChatMessage}
                                  onEndCall={handleEndCall}
                                  onCloseWindow={handleCloseChatWindow} // NEW PROP PASSED
                                  t={t}
                                  isPinned={chatPinned}
                                  onTogglePin={(val) => setChatPinned(val)}
                                  displayMode="docked"
                                  connectedStatus={callStatus}
                                  onAnswerCall={handleAnswerCall}
                              />
                          </div>
                      )}
                  </div>
              )}
          </div>

          <div className={`shrink-0 h-24 bg-slate-900 border-t border-slate-800 z-20 shadow-[0_-5px_15px_rgba(0,0,0,0.5)] ${isControlsDisabled ? 'pointer-events-none' : ''}`}>
             <PlayerControls 
                state={playerState}
                onPlayPause={() => playerState.isPlaying && playbackSource === 'html5' ? requestPause() : requestMainPlay()} 
                onNext={() => requestNext()}
                onPrev={() => requestPrev()}
                onStop={() => requestStop()}
                onSeek={handleSeek}
                onVolumeChange={(v) => requestVolumeChange(v)} 
                onFade={() => requestManualFade()} 
                onFadeConfig={() => setTimeEditModal({isOpen: true, type: 'fade_manual', value: globalFadeDuration})}
                manualFadeDuration={Math.round(globalFadeDuration)} // PASS PROP
                title={editingTarget ? (editingSfxIndex !== null ? (editingTarget as SfxItem).label : (editingTarget as Song).title) : t.no_track_title}
                startTime={editingTarget?.trimStart || 0}
                endTime={editingTarget?.trimEnd || 0}
                appMode={appMode}
                language={language}
                readOnly={isControlsDisabled} // Pass ReadOnly prop
             />
          </div>
          
      </div>

      <ConfirmModal isOpen={confirmModal.isOpen} title={confirmModal.title} message={confirmModal.message} confirmText={confirmModal.confirmText} cancelText={confirmModal.cancelText} onConfirm={confirmModal.action} onCancel={() => setConfirmModal(prev => ({...prev, isOpen: false}))} />
      <SaveSuccessModal isOpen={saveSuccessModal.isOpen} fileName={saveSuccessModal.fileName} location={saveSuccessModal.location} title={t.saved_title} msgFileUpdated={t.file_updated} onClose={() => setSaveSuccessModal(prev => ({ ...prev, isOpen: false }))} />
      
      {/* UPDATE: Use TimeEditModal for Fade Config */}
      <TimeEditModal 
          isOpen={timeEditModal.isOpen} 
          type={timeEditModal.type as any} // Cast to satisfy type definition
          initialValue={timeEditModal.value} 
          onSave={handleModalSave} 
          onClose={() => setTimeEditModal(prev => ({...prev, isOpen: false}))} 
          t={t} 
      />
      
      <NoteModal isOpen={noteModalOpen} initialValue={(editingTarget as Song)?.note || ''} onSave={(val) => { if (remoteSync.role === 'slave' && editingSfxIndex === null) { remoteSync.sendMasterCommand({ type: 'UPDATE_SONG', index: playlistState.currentIndex, isSfx: false, data: { ...editingTarget, note: val } }); } else { updateTargetItem(i => ({...i, note: val})); }}} onClose={() => setNoteModalOpen(false)} t={t} />
      <RawEditorModal isOpen={rawEditorOpen} initialContent={playlistActions.generatePlaylistContent()} onSave={handleRawSaveRequest} onClose={() => setRawEditorOpen(false)} t={t} />
      <RawEditorModal isOpen={logViewerOpen} initialContent={logContent} onSave={() => {}} onClose={() => setLogViewerOpen(false)} t={t} readOnly={true} title="File log della playlist" /> 
      <NetworkModal 
          isOpen={networkModalOpen || padDownloadRequired}
          onClose={() => { if (!padDownloadPending) setNetworkModalOpen(false); }}
          sync={remoteSync} 
          t={t} 
          clientPin={clientPin} 
          onChangeClientPin={(val) => { setClientPin(val); saveSettings({ clientPin: val }); }} 
          serverPin={serverPin} 
          clientName={clientName} 
          songs={playlistState.songs} 
          sfx={playlistState.sfxItems} 
          masterFilePath={remoteSyncPath} 
          onAssetsUpdated={handleReloadAssets} // UPDATED HANDLER
          // PASS DOWNLOAD STATE & HANDLERS
          isDownloading={isDownloading} padDownloadRequired={padDownloadRequired}
          downloadProgress={downloadProgress}
          downloadStatusText={downloadStatusText}
          errorDetails={errorDetails}
          showErrorDialog={showErrorDialog}
          onDownloadRequest={handleDownloadMedia}
          onShowErrorDialog={() => setShowErrorDialog(true)}
          onCloseErrorDialog={() => setShowErrorDialog(false)}
      /> 
      {windowsPdfScript && workspaceAssociationOpen && (
          <WorkspaceAssociationModal names={windowsColumns.workspaces} active={windowsColumns.activeWorkspace}
              associated={playlistState.workspace} onClose={() => setWorkspaceAssociationOpen(false)}
              onConfirm={associatePlaylistWorkspace} />
      )}
      {windowsPdfScript && workspaceNameOpen && (
          <RenameModal isOpen initialValue="" title="Salva come nuovo Workspace" label="Nome Workspace"
              placeholder="Nome del Workspace" onSave={windowsColumns.saveWorkspace}
              onClose={() => setWorkspaceNameOpen(false)} t={t} />
      )}
      <RenameModal 
          isOpen={renameModal.isOpen}
          initialValue={renameModal.name}
          onClose={() => setRenameModal(prev => ({...prev, isOpen: false}))}
          onSave={(val) => {
              if (renameModal.index !== -1) {
                  if (renameModal.type === 'sfx') {
                      const oldItem = playlistState.sfxItems[renameModal.index];
                      playlistActions.updateSfx(renameModal.index, oldItem ? { ...oldItem, label: val } : { id: `sfx-${Date.now()}`, label: val, url: '' });
                  } else {
                      playlistActions.updateSong(renameModal.index, s => ({...s, title: val}));
                  }
              }
          }}
          t={t}
      />

      {/* ADDED MISSING MODALS TO MAIN VIEW */}
      <InfoModal isOpen={infoModalOpen} onClose={() => setInfoModalOpen(false)} t={t} appVersion={APP_VERSION} />
      <SettingsModal 
          isOpen={settingsModalOpen} 
          onClose={() => setSettingsModalOpen(false)}
          currentLang={language}
          onSelectLang={(lang) => { setLanguage(lang); saveSettings({ language: lang }); }}
          enableNetwork={enableNetwork}
          onToggleNetwork={(val) => { setEnableNetwork(val); saveSettings({ enableNetwork: val }); }}
          enableBeep={enableBeep}
          onToggleBeep={(val) => { setEnableBeep(val); saveSettings({ enableBeep: val }); }}
          callTimeout={callTimeout}
          onChangeTimeout={(val) => { setCallTimeout(val); saveSettings({ callTimeout: val }); }}
          serverPin={serverPin}
          onChangeServerPin={(val) => { setServerPin(val); saveSettings({ serverPin: val }); }}
          clientName={clientName}
          onChangeClientName={(val) => { setClientName(val); saveSettings({ clientName: val }); }}
      />

      {!isPinnedDesktop && (
          <ChatModal 
              isOpen={isChatOpen} 
              messages={chatMessages}
              onSendMessage={handleSendChatMessage}
              onEndCall={handleEndCall}
              onCloseWindow={handleCloseChatWindow} // NEW PROP PASSED
              t={t}
              isPinned={chatPinned}
              onTogglePin={(val) => setChatPinned(val)}
              displayMode="floating"
              connectedStatus={callStatus}
              onAnswerCall={handleAnswerCall}
          />
      )}

      {/* SCRIPT WINDOW (Fase 1) */}
      {windowsPdfScript && pdfScriptPaused && (
          <div className="fixed bottom-28 right-4 z-[110]">
              <button type="button" onClick={showPdfScript}
                  className="flex items-center gap-2 px-4 py-2 bg-slate-800 border border-emerald-500/50 hover:border-emerald-500 rounded-full shadow-lg shadow-emerald-900/20 text-emerald-400 font-bold transition-all">
                  <ExternalLink className="w-4 h-4" aria-hidden="true" />
                  Copione in pausa
              </button>
          </div>
      )}
      {!windowsPdfScript && scriptPanelOpen && (() => {
          const geometry = playlistState.script?.window;

          return (
              <ScriptPanel 
                  isOpen={scriptPanelOpen} 
                  onClose={() => setScriptPanelOpen(false)}
                  appMode={appMode}
                  leftPanelWidth={leftPanelWidth}
                  isCompactView={isCompactView}
                  onSaveScript={handleSaveScript}
                  initialPosition={geometry && { x: geometry.x, y: geometry.y }}
                  initialSize={geometry && { width: geometry.width, height: geometry.height }}
                  initialHtml={loadedScriptHtml}
                  language={language}
              />
          );
      })()}

      {scriptOverlay}
      {shouldShowPad && isAndroid && (
          <SfxPad 
              sfxItems={playlistState.sfxItems}
              activeSfxIndices={activeSfxIndices}
              requestSfxPlay={(idx) => requestSfxPlayRef.current(idx)}
              sfxMasterVolume={sfxMasterVolume}
              onSfxMasterVolumeChange={requestSfxVolumeChange}
              language={language}
              isControlsDisabled={remoteSync.clientPermissionMode === 'chat'} // Readonly only blocks pad if in 'chat' mode
              onClose={() => setIsSfxPadMode(false)}
              isAndroid={isAndroid}
              isPadForced={isPadForced}
              onOpenScript={bothPadFunctions ? () => setPadView('script') : undefined}
              getSfxRemaining={readSfxRemaining}
              sfxDurations={remoteSync.role === 'slave' ? { ...sfxDurations, ...remoteSfxDurations } : sfxDurations}
          />
      )}
    </div>
  );
};

export default App;
