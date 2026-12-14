
import { ATZ_PATH_KIND, type AtzPathKind } from './utils/atzFormat';
import type { WindowsAtzProbe } from './utils/atzWindowsPathAdapter';

export interface Song {
  id: string;
  title: string;
  url: string;
  type?: 'audio' | 'separator'; // NEW: Distinguish audio from visual separators
  artist?: string;
  originalFileName?: string; // New field to store actual filename for export
  path?: string; // New field to store the full path/string from the playlist file
  [ATZ_PATH_KIND]?: AtzPathKind;
  // Editing parameters
  trimStart?: number; // Seconds
  trimEnd?: number;   // Seconds
  hasFadeOut?: boolean;
  fadeOutDuration?: number; // NEW: Custom duration in seconds
  customGain?: number; // 0.0 to 1.0 (default 1.0)
  note?: string; // Director's note
}

export interface SfxItem {
  id: string;
  label: string;
  url: string;
  originalFileName?: string; // Stores the filename for saving/loading
  path?: string; // New field to store the full path
  [ATZ_PATH_KIND]?: AtzPathKind;
  color?: string; // Optional color for the button
  // Editing parameters matching Song
  trimStart?: number;
  trimEnd?: number;
  hasFadeOut?: boolean;
  fadeOutDuration?: number; // NEW
  customGain?: number;
}

export interface PlayerState {
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  volume: number;
  isFading?: boolean; // NEW: Track manual fade state
}

export type AppMode = 'editing' | 'presentation';

export type Language = 'it' | 'en';

// Estensione globale per Electron API
declare global {
  interface Window {
    electronAPI?: {
      atzPathProbe: WindowsAtzProbe;
      getConfiguration: () => Promise<{
        columns: { minWidthScaletta: number; maxWidthScaletta: number; minWidthSfx: number; minWidthNote: number };
        workspaces: string[];
        columnWidths?: import('./utils/windowsColumnWidths').ColumnWidths;
        script: import('./utils/pdfAnnotations').PdfScriptDefaults;
      }>;
      saveColumnWidths: (widths: import('./utils/windowsColumnWidths').ColumnWidths) => Promise<void>;
      reloadConfiguration: () => Promise<{ columns: import('./utils/windowsColumnWidths').ColumnLimits; workspaces: string[] } | { error: string }>;
      associateWorkspace: (path: string, workspace?: string) => Promise<void>;
      applyWorkspace: (name: string, playlistSession?: number) => Promise<{
        columns: import('./utils/windowsColumnWidths').ColumnWidths; notesPinned: boolean;
        limits: import('./utils/windowsColumnWidths').ColumnLimits;
      } | null>;
      saveWorkspace: (name: string, columns: import('./utils/windowsColumnWidths').ColumnWidths, notesPinned: boolean)
        => Promise<{ workspaces: string[] } | { canceled: true } | { error: string }>;
      openConfiguration: () => Promise<void>;
      showPdfScript: () => Promise<void>;
      newPdfPlaylist: () => Promise<number | null>;
      openAssociatedPdf: (file: string, sessionId: number) => Promise<void>;
      onPdfScriptOpened: (callback: (file: string, sessionId: number) => void) => () => void;
      isPdfScriptPaused: () => Promise<boolean>;
      onPdfScriptPaused: (callback: (paused: boolean) => void) => () => void;
      saveDialog: (defaultName: string) => Promise<string | null>;
      selectFolder: () => Promise<string | null>; // NEW: Select Folder Dialog
      readFile: (path: string) => Promise<string>;
      writeFile: (path: string, content: string) => Promise<boolean>;
      copyFile: (src: string, dest: string) => Promise<boolean>; // NEW: Copy File
      createDir: (path: string) => Promise<boolean>; // NEW: Create Directory
      exists: (path: string) => Promise<boolean>;
      
      // SERVER API (V2.0)
      server: {
        start: (pin?: string) => Promise<{ ips: {name: string, address: string}[]; port: number } | null>;
        stop: () => Promise<boolean>;
        getIP: () => Promise<{name: string, address: string}[]>;
        send: (data: any) => Promise<void>;
        onClientMessage: (callback: (data: any) => void) => void;
        onClientStatus: (callback: (clients: any[]) => void) => void;
        kick: (clientId: string) => Promise<boolean>;
      };
    };
  }
}
