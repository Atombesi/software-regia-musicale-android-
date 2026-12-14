
import { useState, useCallback, useMemo, useRef } from 'react';
import { Song, SfxItem } from '../types';
import { isAndroidPlatform } from '../utils/platformUtils';
import { ATZ_SLOT_COUNT, serializeAtz, type AtzScript } from '../utils/atzFormat';
import { Directory } from '@capacitor/filesystem';
import { resolvedAtzFile } from '../utils/atzPlaylistLoad';
import { mergeSavedAtzMedia, mergeSavedAtzScript, type AtzSaveSnapshot } from '../utils/atzPlaylistSave';
import { applyRemoteAssetUrls } from '../utils/remoteAssetDownload';

export const usePlaylistManager = () => {
    // --- STATE ---
    const [songs, setSongs] = useState<Song[]>([]);
    const [sfxItems, setSfxItems] = useState<SfxItem[]>(new Array(ATZ_SLOT_COUNT).fill(undefined));
    const [currentIndex, setCurrentIndex] = useState(0);
    const [playedSongIds, setPlayedSongIds] = useState<Set<string>>(new Set());
    
    // File metadata
    const [sourceFileName, setSourceFileName] = useState<string>("playlist.ATZ");
    const [source, setSource] = useState<{ path: string | null; directory?: Directory }>({ path: null });
    const sourceRef = useRef(source);
    const setPlaylistSource = useCallback((path: string | null, directory?: Directory) => {
        sourceRef.current = { path, directory };
        setSource(sourceRef.current);
    }, []);
    const [isPlaylistLoaded, setIsPlaylistLoaded] = useState(false);
    const [workspace, setWorkspaceState] = useState<string>();
    const workspaceRef = useRef<string>(undefined);
    const setWorkspace = useCallback((name?: string) => {
        workspaceRef.current = name;
        setWorkspaceState(name);
    }, []);
    const [script, setScript] = useState<AtzScript | null>(null);
    const loadRevision = useRef(0);
    const getLoadRevision = useCallback(() => loadRevision.current, []);

    // Dirty state tracking (Snapshot of the file on disk)
    const [savedContentSnapshot, setSavedContentSnapshot] = useState<string>("");

    // Calculate current content string on every change
    const currentContent = useMemo(() => {
        return serializeAtz(songs, sfxItems, script, isAndroidPlatform());
    }, [songs, sfxItems, script]);

    // Derived state: True if current state differs from the saved snapshot
    const hasUnsavedChanges = isPlaylistLoaded && (currentContent !== savedContentSnapshot
        || songs.some(item => resolvedAtzFile(item)?.relocated)
        || sfxItems.some(item => resolvedAtzFile(item)?.relocated)
        || !!resolvedAtzFile(script)?.relocated);

    // --- ACTIONS ---

    const loadPlaylist = useCallback((
        newSongs: Song[], 
        newSfx: SfxItem[], 
        fileName?: string, 
        path?: string, 
        directory?: Directory,
        fromDisk: boolean = true, // If true, updates the saved snapshot (reset dirty state)
        loadedScript?: AtzScript | null,
        loadedWorkspace?: string
    ) => {
        if (fromDisk) loadRevision.current += 1;
        setSongs(newSongs);
        const slots = Array.from({ length: ATZ_SLOT_COUNT }, (_, index) => newSfx[index]);
        setSfxItems(slots);
        
        // Find first actual song (skip separators at start if any)
        let firstIndex = 0;
        while(firstIndex < newSongs.length && newSongs[firstIndex].type === 'separator') {
            firstIndex++;
        }
        setCurrentIndex(firstIndex < newSongs.length ? firstIndex : 0);
        
        setPlayedSongIds(new Set());
        
        setSourceFileName(fileName || "playlist.ATZ");
        setPlaylistSource(path || null, directory);
        const nextScript = loadedScript ?? null;
        setScript(nextScript);
        setWorkspace(loadedWorkspace);
        
        if (fromDisk) {
            setSavedContentSnapshot(serializeAtz(newSongs, slots, nextScript, isAndroidPlatform()));
        }


        setIsPlaylistLoaded(true);
    }, [setPlaylistSource, setWorkspace]);

    const markAsSaved = useCallback((content: string = currentContent) => {
        const { workspace: _workspace, ...playlist } = JSON.parse(content);
        setSavedContentSnapshot(JSON.stringify(playlist, null, 2) + '\n');
    }, [currentContent]);

    const captureSaveSnapshot = (scriptOverride: AtzScript | null = script): AtzSaveSnapshot => ({
        songs, sfx: sfxItems, script: scriptOverride, workspace
    });

    const applySavedReferences = (before: AtzSaveSnapshot, saved: AtzSaveSnapshot) => {
        setSongs(current => mergeSavedAtzMedia(current, before.songs, saved.songs));
        setSfxItems(current => mergeSavedAtzMedia(current, before.sfx, saved.sfx));
        setScript(current => mergeSavedAtzScript(current, before.script, saved.script));
        setWorkspace(saved.workspace);
        setSavedContentSnapshot(serializeAtz(saved.songs, saved.sfx, saved.script, isAndroidPlatform()));
    };

    const resetShow = useCallback(() => {
        setPlayedSongIds(new Set());
        // Find first actual song
        let firstIndex = 0;
        while(firstIndex < songs.length && songs[firstIndex].type === 'separator') {
            firstIndex++;
        }
        setCurrentIndex(firstIndex < songs.length ? firstIndex : 0);
    }, [songs]);

    const addSong = useCallback((song: Song) => {
        setSongs(prev => [...prev, song]);
    }, []);

    const updateSong = useCallback((index: number, updater: (song: Song) => Song) => {
        setSongs(prev => {
            const copy = [...prev];
            if (copy[index]) {
                copy[index] = updater(copy[index]);
            }
            return copy;
        });
    }, []);

    const deleteSong = useCallback((index: number) => {
        setSongs(prev => {
            const copy = [...prev];
            copy.splice(index, 1);
            return copy;
        });
        // Adjust index if needed
        setCurrentIndex(prev => {
            if (index < prev) return Math.max(0, prev - 1);
            if (index === prev && prev >= songs.length - 1) return Math.max(0, prev - 1);
            return prev;
        });
    }, [songs.length]);

    const reorderSongs = useCallback((fromIndex: number, toIndex: number) => {
        setSongs(prev => {
            const copy = [...prev];
            const [moved] = copy.splice(fromIndex, 1);
            copy.splice(toIndex, 0, moved);
            return copy;
        });
        
        // Adjust current index to follow the song or stay put
        setCurrentIndex(prev => {
            if (prev === fromIndex) return toIndex;
            if (prev > fromIndex && prev <= toIndex) return prev - 1;
            if (prev < fromIndex && prev >= toIndex) return prev + 1;
            return prev;
        });
    }, []);

    const updateSfx = useCallback((index: number, item: SfxItem | undefined) => {
        setSfxItems(prev => {
            const copy = [...prev];
            // @ts-ignore
            copy[index] = item;
            return copy;
        });
    }, []);

    const updateRemoteAssetUrls = useCallback((masterPath: string | undefined, urls: ReadonlyMap<string, string>) => {
        if (urls.size === 0) return;
        setSongs(previous => applyRemoteAssetUrls(previous, masterPath, urls));
        setSfxItems(previous => applyRemoteAssetUrls(previous, masterPath, urls));
    }, []);

    const nextSong = useCallback(() => {
        let nextIndex = currentIndex + 1;
        
        // Skip Separators
        while (nextIndex < songs.length && songs[nextIndex].type === 'separator') {
            nextIndex++;
        }

        if (nextIndex < songs.length) {
            setCurrentIndex(nextIndex);
            return true;
        }
        
        // End of show logic
        // If we are at the last audio song, we can technically go to "End"
        if (currentIndex < songs.length && nextIndex >= songs.length) {
             setCurrentIndex(songs.length); // End state
             return true;
        }
        
        return false;
    }, [currentIndex, songs]);

    const prevSong = useCallback(() => {
        let prevIndex = currentIndex - 1;

        // Skip Separators going backwards
        while (prevIndex >= 0 && songs[prevIndex].type === 'separator') {
            prevIndex--;
        }

        if (prevIndex >= 0) {
            setCurrentIndex(prevIndex);
            return true;
        }
        return false;
    }, [currentIndex, songs]);

    const markAsPlayed = useCallback((id: string) => {
        setPlayedSongIds(prev => new Set(prev).add(id));
    }, []);

    // NEW: Clears played status for all songs starting from `startIndex` onwards
    const rewindPlayedStatus = useCallback((startIndex: number) => {
        setPlayedSongIds(prev => {
            const next = new Set(prev);
            for(let i = startIndex; i < songs.length; i++) {
                if (songs[i].id) next.delete(songs[i].id);
            }
            return next;
        });
    }, [songs]);

    // --- FILE GENERATION ---
    const generatePlaylistContent = useCallback((scriptOverride: AtzScript | null = script) => {
        return serializeAtz(songs, sfxItems, scriptOverride, isAndroidPlatform(), workspace);
    }, [songs, sfxItems, script, workspace]);

    const clearPlaylist = useCallback(() => {
        loadRevision.current += 1;
        setSongs([]);
        setSfxItems(new Array(ATZ_SLOT_COUNT).fill(undefined));
        setSourceFileName("playlist.ATZ");
        setPlaylistSource(null);
        setSavedContentSnapshot(""); 
        setIsPlaylistLoaded(false);
        setScript(null);
        setWorkspace(undefined);
    }, [setPlaylistSource, setWorkspace]);

    return {
        state: {
            songs,
            sfxItems,
            currentIndex,
            playedSongIds,
            sourceFileName,
            sourceFilePath: source.path,
            sourceDirectory: source.directory,
            isPlaylistLoaded,
            hasUnsavedChanges, // Expose dirty state
            script,
            workspace
        },
        actions: {
            loadPlaylist,
            getLoadRevision,
            addSong,
            updateSong,
            deleteSong,
            reorderSongs,
            updateSfx,
            updateRemoteAssetUrls,
            setCurrentIndex,
            nextSong,
            prevSong,
            resetShow,
            markAsPlayed,
            rewindPlayedStatus, // NEW EXPORT
            generatePlaylistContent,
            captureSaveSnapshot,
            applySavedReferences,
            clearPlaylist,
            setSourceFileName, 
            setPlaylistSource,
            getPlaylistSource: () => sourceRef.current,
            getWorkspace: () => workspaceRef.current,
            setScript,
            setWorkspace,
            markAsSaved // Expose save action
        }
    };
};
