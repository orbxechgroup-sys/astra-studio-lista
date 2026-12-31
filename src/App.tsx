import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Disc3,
  Download,
  HelpCircle,
  Magnet,
  Mic,
  Music2,
  Pause,
  Play,
  Redo2,
  Repeat,
  Settings,
  SkipBack,
  SlidersHorizontal,
  Sparkles,
  Square,
  Undo2,
  Volume2,
  X,
} from 'lucide-react';
import type {
  AppSettings,
  AudioClip,
  AutoTuneSettings,
  ChannelStripSettings,
  MelodyneClipData,
  PitchTelemetry,
  ScaleId,
  SleeveColorId,
  StudioFolder,
  StudioProject,
  StudioTrack,
  TrackMeterLevel,
} from './types/studio';
import {
  TRACK_COLORS,
  createDefaultAppSettings,
  createNewFolder,
  createNewProject,
  createTrack,
  generateId,
} from './audio/defaults';
import {
  NOTE_NAMES,
  SCALE_DEFINITIONS,
  buildScaleMask,
  formatBarsBeats,
  formatTimeMs,
} from './audio/pitchMath';
import { studioAudio, type LiveRecordingState } from './audio/audioEngine';
import { generateDemoInstrumental } from './audio/demoBeat';
import { detectMusicalKey } from './audio/keyDetector';
import {
  clearAllStudioData,
  deleteAudioBufferFromDb,
  deleteFolderFromDb,
  deleteProjectFromDb,
  duplicateAudioBufferInDb,
  listFoldersFromDb,
  listProjectsFromDb,
  loadAudioBufferFromDb,
  loadSettingsFromDb,
  saveAudioBufferToDb,
  saveFolderToDb,
  saveProjectToDb,
  saveSettingsToDb,
} from './storage/sessionDb';
import { ProjectsLibraryView } from './components/ProjectsLibraryView';
import { TimelineView } from './components/TimelineView';
import { ClipInspectorCard } from './components/ClipInspectorCard';
import { MelodyneView } from './components/MelodyneView';
import { AutoTuneWheelView } from './components/AutoTuneWheelView';
import { MixFxView } from './components/MixFxView';
import { ExportModal } from './components/ExportModal';
import { SettingsView } from './components/SettingsView';

type AppRoute = 'library' | 'studio' | 'settings';
type StudioTab = 'tracks' | 'melodyne' | 'autotune' | 'mix';

export function App() {
  const [hydrated, setHydrated] = useState(false);
  const [route, setRoute] = useState<AppRoute>('library');
  const [studioTab, setStudioTab] = useState<StudioTab>('tracks');

  const [projects, setProjects] = useState<StudioProject[]>([]);
  const [folders, setFolders] = useState<StudioFolder[]>([]);
  const [settings, setSettings] = useState<AppSettings>(() => createDefaultAppSettings());
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);

  // Undo / Redo for active project
  const [past, setPast] = useState<StudioProject[]>([]);
  const [future, setFuture] = useState<StudioProject[]>([]);

  // Selection & UI state
  const [selectedTrackId, setSelectedTrackId] = useState<string | null>(null);
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [pixelsPerSecond, setPixelsPerSecond] = useState(56);
  const [showExportModal, setShowExportModal] = useState(false);
  const [showSessionPopover, setShowSessionPopover] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [saving, setSaving] = useState(false);
  const [bufferVersion, setBufferVersion] = useState(0);

  // Live audio / transport state
  const [isPlaying, setIsPlaying] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [countInRemaining, setCountInRemaining] = useState(0);
  const playheadSecRef = useRef(0);
  const playheadListenersRef = useRef<Set<(sec: number) => void>>(new Set());
  const timeCounterRef = useRef<HTMLSpanElement | null>(null);
  const barsCounterRef = useRef<HTMLSpanElement | null>(null);
  const trackMeterElsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const [meters, setMeters] = useState<Record<string, TrackMeterLevel>>({});
  const [compReductions, setCompReductions] = useState<Record<string, number>>({});
  const [masterMeter, setMasterMeter] = useState<TrackMeterLevel>({
    peak: 0,
    rms: 0,
    peakL: 0,
    peakR: 0,
    clipped: false,
  });
  const [telemetry, setTelemetry] = useState<PitchTelemetry | null>(null);
  const [liveRecording, setLiveRecording] = useState<LiveRecordingState | null>(null);

  // Toast notifications
  const [toast, setToast] = useState<{ msg: string; error?: boolean } | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const tapTimesRef = useRef<number[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const importTargetTrackRef = useRef<string | null>(null);
  const isCountingInRef = useRef(false);

  const showToast = useCallback((msg: string, error = false) => {
    setToast({ msg, error });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  const activeProject = useMemo(
    () => projects.find((p) => p.id === activeProjectId) ?? null,
    [projects, activeProjectId]
  );

  // Keep latest refs so RAF loop never restarts on every slider/clip edit!
  const activeProjectRef = useRef<StudioProject | null>(activeProject);
  const routeRef = useRef<AppRoute>(route);
  const studioTabRef = useRef<StudioTab>(studioTab);
  useEffect(() => {
    activeProjectRef.current = activeProject;
  }, [activeProject]);
  useEffect(() => {
    routeRef.current = route;
  }, [route]);
  useEffect(() => {
    studioTabRef.current = studioTab;
  }, [studioTab]);

  const setPlayheadSec = useCallback((sec: number) => {
    playheadSecRef.current = sec;
    if (timeCounterRef.current) {
      timeCounterRef.current.textContent = formatTimeMs(sec);
    }
    const proj = activeProjectRef.current;
    if (barsCounterRef.current && proj) {
      barsCounterRef.current.textContent = formatBarsBeats(
        sec,
        proj.bpm,
        proj.timeSignatureNumerator
      );
    }
    playheadListenersRef.current.forEach((cb) => cb(sec));
  }, []);

  const subscribePlayhead = useCallback((cb: (sec: number) => void) => {
    playheadListenersRef.current.add(cb);
    cb(playheadSecRef.current);
    return () => {
      playheadListenersRef.current.delete(cb);
    };
  }, []);

  const registerTrackMeterEl = useCallback((trackId: string, el: HTMLDivElement | null) => {
    if (el) trackMeterElsRef.current.set(trackId, el);
    else trackMeterElsRef.current.delete(trackId);
  }, []);

  // Hydrate projects, folders, and settings from IndexedDB
  useEffect(() => {
    let mounted = true;
    (async () => {
      const [loadedSettings, loadedFolders, loadedProjects] = await Promise.all([
        loadSettingsFromDb(),
        listFoldersFromDb(),
        listProjectsFromDb(),
      ]);
      if (!mounted) return;
      const effectiveSettings = loadedSettings
        ? { ...createDefaultAppSettings(), ...loadedSettings }
        : createDefaultAppSettings();
      setSettings(effectiveSettings);
      setFolders(loadedFolders);

      if (loadedProjects.length > 0) {
        setProjects(loadedProjects);
      } else {
        // Seed one clean starter session (empty, zero presets) so user immediately sees the tactile vinyl sleeve card
        const starter = createNewProject(
          { name: 'Session #1', sleeveColor: 'coral' },
          effectiveSettings
        );
        await saveProjectToDb(starter);
        setProjects([starter]);
      }
      setHydrated(true);
    })();
    return () => {
      mounted = false;
    };
  }, []);

  // Load AudioBuffers into AudioEngine whenever user opens a project
  const openProject = useCallback(
    async (projectId: string, openTab: StudioTab = 'tracks') => {
      const proj = projects.find((p) => p.id === projectId);
      if (!proj) return;

      studioAudio.stop();
      setIsPlaying(false);
      setIsRecording(false);
      setPlayheadSec(0);
      setPast([]);
      setFuture([]);
      setActiveProjectId(projectId);
      setSelectedTrackId(proj.tracks.find((t) => t.kind === 'vocal')?.id ?? proj.tracks[0]?.id ?? null);
      setSelectedClipId(null);
      setStudioTab(openTab);
      setRoute('studio');

      try {
        const ctx = await studioAudio.ensureContext(proj.sampleRate);
        const loads: Promise<void>[] = [];
        for (const t of proj.tracks) {
          for (const c of t.clips) {
            if (!studioAudio.getBuffer(c.bufferId)) {
              loads.push(
                loadAudioBufferFromDb(c.bufferId, ctx).then((buf) => {
                  if (buf) studioAudio.setBuffer(c.bufferId, buf);
                })
              );
            }
          }
        }
        await Promise.all(loads);
        studioAudio.syncProject(proj);
        setBufferVersion((v) => v + 1);
      } catch {
        // AudioContext might wait for user gesture
      }
    },
    [projects]
  );

  // Wire telemetry, live recording & transport auto-stop callbacks
  useEffect(() => {
    studioAudio.setTelemetryListener((t) => {
      setTelemetry(t);
    });
    studioAudio.setLiveRecordingListener((state) => {
      setLiveRecording(state);
    });
    studioAudio.setTransportEndListener(() => {
      setIsPlaying(false);
      setPlayheadSec(studioAudio.getCurrentTime());
    });
    return () => {
      studioAudio.setTelemetryListener(null);
      studioAudio.setLiveRecordingListener(null);
      studioAudio.setTransportEndListener(null);
    };
  }, []);

  // Warn before closing tab while recording or saving
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isRecording || saving) {
        e.preventDefault();
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [isRecording, saving]);

  // Sync active project changes into AudioEngine & auto-save to IndexedDB
  const saveTimeoutRef = useRef<number | null>(null);
  const startSaveTimeoutRef = useRef<number | null>(null);
  useEffect(() => {
    if (!activeProject) return;
    studioAudio.syncProject(activeProject);
    if (!settings.autoSaveEnabled) return;

    if (startSaveTimeoutRef.current) window.clearTimeout(startSaveTimeoutRef.current);
    if (saveTimeoutRef.current) window.clearTimeout(saveTimeoutRef.current);

    startSaveTimeoutRef.current = window.setTimeout(() => setSaving(true), 0);
    saveTimeoutRef.current = window.setTimeout(async () => {
      await saveProjectToDb(activeProject);
      setSaving(false);
    }, 350);

    return () => {
      if (startSaveTimeoutRef.current) window.clearTimeout(startSaveTimeoutRef.current);
    };
  }, [activeProject, settings.autoSaveEnabled]);

  // Real-time 60fps animation loop for playhead & meters (ZERO root React re-renders during playback!)
  useEffect(() => {
    let raf = 0;
    let lastMeterUpdate = 0;
    const tick = (now: number) => {
      if (studioAudio.isPlaying() || studioAudio.isRecording()) {
        setPlayheadSec(studioAudio.getCurrentTime());
      }
      if (routeRef.current === 'studio' && activeProjectRef.current && now - lastMeterUpdate > 55) {
        lastMeterUpdate = now;
        const proj = activeProjectRef.current;
        const tab = studioTabRef.current;

        if (tab === 'tracks') {
          // Imperative DOM width update — ZERO React re-renders!
          for (const t of proj.tracks) {
            const el = trackMeterElsRef.current.get(t.id);
            if (el) {
              const m = studioAudio.getTrackMeter(t.id);
              const pct = m.peak > 0.0005 ? Math.min(100, Math.round(Math.pow(m.peak, 0.55) * 100)) : 0;
              el.style.width = `${pct}%`;
            }
          }
        } else if (tab === 'mix') {
          // Only trigger React meter updates on the Mix Console when audio is active
          const nextMeters: Record<string, TrackMeterLevel> = {};
          const nextGr: Record<string, number> = {};
          for (const t of proj.tracks) {
            nextMeters[t.id] = studioAudio.getTrackMeter(t.id);
            nextGr[t.id] = studioAudio.getCompressorReduction(t.id);
          }
          setMeters(nextMeters);
          setCompReductions(nextGr);
          setMasterMeter(studioAudio.getMasterMeter());
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [setPlayheadSec]);

  // Helper to mutate active project with optional Undo history snapshot
  const mutateProject = useCallback(
    (updater: (p: StudioProject) => StudioProject, pushHistory = true) => {
      if (!activeProjectId) return;
      setProjects((prev) =>
        prev.map((p) => {
          if (p.id !== activeProjectId) return p;
          if (pushHistory) {
            setPast((h) => [...h.slice(-29), p]);
            setFuture([]);
          }
          return { ...updater(p), updatedAt: Date.now() };
        })
      );
    },
    [activeProjectId]
  );

  // -------- Undo / Redo --------
  const handleUndo = useCallback(() => {
    if (!activeProject || past.length === 0) return;
    const previous = past[past.length - 1];
    setPast((p) => p.slice(0, -1));
    setFuture((f) => [activeProject, ...f.slice(0, 29)]);
    setProjects((all) => all.map((p) => (p.id === activeProject.id ? previous : p)));
    saveProjectToDb(previous);
  }, [activeProject, past]);

  const handleRedo = useCallback(() => {
    if (!activeProject || future.length === 0) return;
    const next = future[0];
    setFuture((f) => f.slice(1));
    setPast((p) => [...p, activeProject]);
    setProjects((all) => all.map((p) => (p.id === activeProject.id ? next : p)));
    saveProjectToDb(next);
  }, [activeProject, future]);

  // -------- Settings CRUD --------
  const handleUpdateSettings = useCallback((patch: Partial<AppSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      saveSettingsToDb(next);
      return next;
    });
  }, []);

  // -------- Projects & Folders CRUD --------
  const handleCreateProject = useCallback(
    async (data: {
      name: string;
      bpm: number;
      keyRoot: number;
      scale: ScaleId;
      folderId: string | null;
      sleeveColor: SleeveColorId;
    }) => {
      const proj = createNewProject(
        {
          name: data.name,
          bpm: data.bpm,
          folderId: data.folderId,
          sleeveColor: data.sleeveColor,
        },
        settings
      );
      // Apply chosen key/scale to vocal tracks
      proj.tracks = proj.tracks.map((t) =>
        t.kind === 'vocal'
          ? {
              ...t,
              autoTune: {
                ...t.autoTune,
                keyRoot: data.keyRoot,
                scale: data.scale,
                enabledNotes: buildScaleMask(data.keyRoot, data.scale),
              },
            }
          : t
      );
      await saveProjectToDb(proj);
      setProjects((prev) => [proj, ...prev]);
      setActiveProjectId(proj.id);
      setSelectedTrackId(proj.tracks.find((t) => t.kind === 'vocal')?.id ?? proj.tracks[0].id);
      setSelectedClipId(null);
      setPlayheadSec(0);
      setStudioTab('tracks');
      setRoute('studio');
      showToast(`Created "${proj.name}"`);
    },
    [settings, showToast]
  );

  const handleUpdateProjectMeta = useCallback(async (projectId: string, patch: Partial<StudioProject>) => {
    setProjects((prev) =>
      prev.map((p) => {
        if (p.id !== projectId) return p;
        const next = { ...p, ...patch, updatedAt: Date.now() };
        saveProjectToDb(next);
        return next;
      })
    );
  }, []);

  const handleDuplicateProject = useCallback(
    async (projectId: string) => {
      const src = projects.find((p) => p.id === projectId);
      if (!src) return;
      const now = Date.now();
      const clonedTracks: StudioTrack[] = [];
      for (const t of src.tracks) {
        const clonedClips: AudioClip[] = [];
        for (const c of t.clips) {
          const newBufId = generateId('buf');
          await duplicateAudioBufferInDb(c.bufferId, newBufId);
          clonedClips.push({
            ...c,
            id: generateId('clip'),
            bufferId: newBufId,
            createdAt: now,
          });
        }
        clonedTracks.push({
          ...t,
          id: generateId(t.kind === 'instrumental' ? 'inst' : 'vox'),
          clips: clonedClips,
        });
      }
      // Update clip.trackId references
      clonedTracks.forEach((t) => {
        t.clips = t.clips.map((c) => ({ ...c, trackId: t.id }));
      });

      const copy: StudioProject = {
        ...src,
        id: generateId('proj'),
        name: `${src.name} (Copy)`,
        tracks: clonedTracks,
        createdAt: now,
        updatedAt: now,
      };
      await saveProjectToDb(copy);
      setProjects((prev) => [copy, ...prev]);
      showToast(`Duplicated "${src.name}"`);
    },
    [projects, showToast]
  );

  const handleDeleteProject = useCallback(
    async (projectId: string) => {
      const target = projects.find((p) => p.id === projectId);
      if (target) {
        for (const t of target.tracks) {
          for (const c of t.clips) {
            await deleteAudioBufferFromDb(c.bufferId);
            studioAudio.deleteBuffer(c.bufferId);
          }
        }
      }
      await deleteProjectFromDb(projectId);
      setProjects((prev) => prev.filter((p) => p.id !== projectId));
      if (activeProjectId === projectId) {
        studioAudio.stop();
        setActiveProjectId(null);
        setRoute('library');
      }
      showToast('Project deleted');
    },
    [projects, activeProjectId, showToast]
  );

  const handleCreateFolder = useCallback(
    async (name: string, color: SleeveColorId) => {
      const fld = createNewFolder(name, color);
      await saveFolderToDb(fld);
      setFolders((prev) => [fld, ...prev]);
      showToast(`Created folder "${fld.name}"`);
    },
    [showToast]
  );

  const handleUpdateFolder = useCallback(async (folderId: string, patch: Partial<StudioFolder>) => {
    setFolders((prev) =>
      prev.map((f) => {
        if (f.id !== folderId) return f;
        const next = { ...f, ...patch, updatedAt: Date.now() };
        saveFolderToDb(next);
        return next;
      })
    );
  }, []);

  const handleDeleteFolder = useCallback(
    async (folderId: string) => {
      await deleteFolderFromDb(folderId);
      setFolders((prev) => prev.filter((f) => f.id !== folderId));
      setProjects((prev) =>
        prev.map((p) => {
          if (p.folderId !== folderId) return p;
          const next = { ...p, folderId: null, updatedAt: Date.now() };
          saveProjectToDb(next);
          return next;
        })
      );
      showToast('Folder removed (projects kept under Unfiled)');
    },
    [showToast]
  );

  const handleQuickRecord = useCallback(async () => {
    const proj = createNewProject(
      {
        name: `Quick Take #${projects.length + 1}`,
        sleeveColor: 'coral',
      },
      settings
    );
    await saveProjectToDb(proj);
    setProjects((prev) => [proj, ...prev]);
    setActiveProjectId(proj.id);
    const vox = proj.tracks.find((t) => t.kind === 'vocal');
    setSelectedTrackId(vox?.id ?? proj.tracks[0].id);
    setSelectedClipId(null);
    setPlayheadSec(0);
    setStudioTab('tracks');
    setRoute('studio');
    await studioAudio.ensureContext(proj.sampleRate);
    studioAudio.syncProject(proj);
    showToast('Ready — click Record to capture vocals');
  }, [projects.length, settings, showToast]);

  // -------- Track & Clip CRUD --------
  const handleAddTrack = useCallback(
    (kind: StudioTrack['kind']) => {
      if (!activeProject) return;
      const count = activeProject.tracks.filter((t) => t.kind === kind).length + 1;
      const name = kind === 'vocal' ? `Vocal ${count}` : `Instrumental ${count}`;
      const track = createTrack(kind, name, activeProject.tracks.length, { armed: false }, settings);
      mutateProject((p) => ({ ...p, tracks: [...p.tracks, track] }));
      setSelectedTrackId(track.id);
      showToast(`Added ${name}`);
    },
    [activeProject, mutateProject, settings, showToast]
  );

  const handleUpdateTrack = useCallback(
    (trackId: string, patch: Partial<StudioTrack>) => {
      mutateProject(
        (p) => ({
          ...p,
          tracks: p.tracks.map((t) => (t.id === trackId ? { ...t, ...patch } : t)),
        }),
        patch.volumeDb === undefined && patch.pan === undefined
      );
    },
    [mutateProject]
  );

  const handleDuplicateTrack = useCallback(
    (trackId: string) => {
      if (!activeProject) return;
      const src = activeProject.tracks.find((t) => t.id === trackId);
      if (!src) return;
      const newTrackId = generateId(src.kind === 'instrumental' ? 'inst' : 'vox');
      const copy: StudioTrack = {
        ...src,
        id: newTrackId,
        name: `${src.name} Copy`,
        color: TRACK_COLORS[activeProject.tracks.length % TRACK_COLORS.length],
        armed: false,
        clips: src.clips.map((c) => ({ ...c, id: generateId('clip'), trackId: newTrackId })),
      };
      mutateProject((p) => ({ ...p, tracks: [...p.tracks, copy] }));
      setSelectedTrackId(newTrackId);
      showToast(`Duplicated "${src.name}"`);
    },
    [activeProject, mutateProject, showToast]
  );

  const handleDeleteTrack = useCallback(
    (trackId: string) => {
      if (!activeProject || activeProject.tracks.length <= 1) return;
      mutateProject((p) => ({
        ...p,
        tracks: p.tracks.filter((t) => t.id !== trackId),
      }));
      if (selectedTrackId === trackId) {
        const next = activeProject.tracks.find((t) => t.id !== trackId);
        setSelectedTrackId(next?.id ?? null);
        setSelectedClipId(null);
      }
      showToast('Track deleted');
    },
    [activeProject, selectedTrackId, mutateProject, showToast]
  );

  const handleMoveTrack = useCallback(
    (trackId: string, dir: -1 | 1) => {
      mutateProject((p) => {
        const idx = p.tracks.findIndex((t) => t.id === trackId);
        const target = idx + dir;
        if (idx < 0 || target < 0 || target >= p.tracks.length) return p;
        const arr = [...p.tracks];
        const [item] = arr.splice(idx, 1);
        arr.splice(target, 0, item);
        return { ...p, tracks: arr };
      });
    },
    [mutateProject]
  );

  const handleUpdateAutoTune = useCallback(
    (trackId: string, patch: Partial<AutoTuneSettings>) => {
      mutateProject(
        (p) => ({
          ...p,
          tracks: p.tracks.map((t) =>
            t.id === trackId ? { ...t, autoTune: { ...t.autoTune, ...patch } } : t
          ),
        }),
        false
      );
    },
    [mutateProject]
  );

  const handleApplyKeyToAll = useCallback(
    (keyRoot: number, scale: ScaleId, enabledNotes: boolean[]) => {
      mutateProject((p) => ({
        ...p,
        tracks: p.tracks.map((t) =>
          t.kind === 'vocal'
            ? { ...t, autoTune: { ...t.autoTune, keyRoot, scale, enabledNotes: [...enabledNotes] } }
            : t
        ),
      }));
      showToast(`Applied ${NOTE_NAMES[keyRoot]} ${SCALE_DEFINITIONS[scale].label} to all vocal tracks`);
    },
    [mutateProject, showToast]
  );

  const handleUpdateChannel = useCallback(
    (trackId: string, patch: Partial<ChannelStripSettings>) => {
      mutateProject(
        (p) => ({
          ...p,
          tracks: p.tracks.map((t) =>
            t.id === trackId ? { ...t, channel: { ...t.channel, ...patch } } : t
          ),
        }),
        false
      );
    },
    [mutateProject]
  );

  const handleUpdateClip = useCallback(
    (clipId: string, patch: Partial<AudioClip>) => {
      mutateProject(
        (p) => ({
          ...p,
          tracks: p.tracks.map((t) => ({
            ...t,
            clips: t.clips.map((c) => (c.id === clipId ? { ...c, ...patch } : c)),
          })),
        }),
        false
      );
    },
    [mutateProject]
  );

  const handleDeleteClip = useCallback(
    (clipId: string) => {
      mutateProject((p) => ({
        ...p,
        tracks: p.tracks.map((t) => ({
          ...t,
          clips: t.clips.filter((c) => c.id !== clipId),
        })),
      }));
      if (selectedClipId === clipId) setSelectedClipId(null);
      showToast('Clip deleted');
    },
    [mutateProject, selectedClipId, showToast]
  );

  const handleDuplicateClip = useCallback(
    (clipId: string) => {
      if (!activeProject) return;
      for (const t of activeProject.tracks) {
        const c = t.clips.find((x) => x.id === clipId);
        if (c) {
          const dup: AudioClip = {
            ...c,
            id: generateId('clip'),
            name: `${c.name} Copy`,
            startTime: c.startTime + c.duration,
            createdAt: Date.now(),
          };
          mutateProject((p) => ({
            ...p,
            tracks: p.tracks.map((tr) =>
              tr.id === t.id ? { ...tr, clips: [...tr.clips, dup] } : tr
            ),
          }));
          setSelectedClipId(dup.id);
          showToast('Clip duplicated');
          return;
        }
      }
    },
    [activeProject, mutateProject, showToast]
  );

  const handleUpdateClipMelodyne = useCallback(
    (clipId: string, melodyne: MelodyneClipData) => {
      mutateProject(
        (p) => ({
          ...p,
          tracks: p.tracks.map((t) => ({
            ...t,
            clips: t.clips.map((c) => (c.id === clipId ? { ...c, melodyne } : c)),
          })),
        }),
        false
      );
    },
    [mutateProject]
  );

  const handleOpenMelodyneForClip = useCallback(
    (clipId: string) => {
      if (!activeProject) return;
      const track = activeProject.tracks.find((t) => t.clips.some((c) => c.id === clipId));
      if (track) setSelectedTrackId(track.id);
      setSelectedClipId(clipId);
      setStudioTab('melodyne');
    },
    [activeProject]
  );

  const handleSplitClipAtPlayhead = useCallback(() => {
    if (!activeProject || !selectedClipId) {
      showToast('Select a clip first to split', true);
      return;
    }
    const splitTime = studioAudio.isPlaying() ? studioAudio.getCurrentTime() : playheadSecRef.current;
    for (const t of activeProject.tracks) {
      const c = t.clips.find((x) => x.id === selectedClipId);
      if (!c) continue;
      if (splitTime <= c.startTime + 0.08 || splitTime >= c.startTime + c.duration - 0.08) {
        showToast('Move playhead inside the selected clip to split', true);
        return;
      }
      const leftDur = splitTime - c.startTime;
      const rightDur = c.duration - leftDur;
      const leftClip: AudioClip = { ...c, duration: leftDur, fadeOut: 0.01 };
      const rightClip: AudioClip = {
        ...c,
        id: generateId('clip'),
        name: `${c.name} (2)`,
        startTime: splitTime,
        offset: c.offset + leftDur,
        duration: rightDur,
        fadeIn: 0.01,
        melodyne: undefined,
        createdAt: Date.now(),
      };
      mutateProject((p) => ({
        ...p,
        tracks: p.tracks.map((tr) =>
          tr.id === t.id
            ? { ...tr, clips: tr.clips.flatMap((x) => (x.id === c.id ? [leftClip, rightClip] : [x])) }
            : tr
        ),
      }));
      setSelectedClipId(rightClip.id);
      showToast('Split clip at playhead');
      return;
    }
  }, [activeProject, selectedClipId, mutateProject, showToast]);

  // -------- Audio File Import & Demo Beat --------
  const importAudioFileToTrack = useCallback(
    async (file: File, targetTrackId?: string) => {
      if (!activeProject) return;
      try {
        showToast(`Decoding ${file.name}…`);
        const buf = await studioAudio.decodeAudioFile(file);
        const bufId = generateId('imp');
        studioAudio.setBuffer(bufId, buf);
        await saveAudioBufferToDb(bufId, buf);

        const targetTrack =
          (targetTrackId && activeProject.tracks.find((t) => t.id === targetTrackId)) ||
          activeProject.tracks.find((t) => t.kind === 'instrumental') ||
          activeProject.tracks[0];

        const baseName = file.name.replace(/\.[^/.]+$/, '');
        const clip: AudioClip = {
          id: generateId('clip'),
          trackId: targetTrack.id,
          name: baseName,
          bufferId: bufId,
          startTime: 0,
          offset: 0,
          duration: buf.duration,
          sourceDuration: buf.duration,
          gain: 1.0,
          fadeIn: 0,
          fadeOut: 0,
          createdAt: Date.now(),
        };

        mutateProject((p) => ({
          ...p,
          loop: {
            ...p.loop,
            end: Math.max(p.loop.end, buf.duration),
          },
          tracks: p.tracks.map((t) =>
            t.id === targetTrack.id ? { ...t, clips: [...t.clips, clip] } : t
          ),
        }));
        setSelectedTrackId(targetTrack.id);
        setSelectedClipId(clip.id);
        setBufferVersion((v) => v + 1);
        showToast(`Imported "${baseName}" (${Math.round(buf.sampleRate / 1000)} kHz)`);
      } catch (err) {
        console.error(err);
        showToast('Could not decode audio file. Try WAV, MP3, FLAC, M4A, or OGG.', true);
      }
    },
    [activeProject, mutateProject, showToast]
  );

  const handleLoadDemoBeat = useCallback(async () => {
    if (!activeProject) return;
    try {
      showToast('Generating studio demo beat (Am · 96 BPM)…');
      const demo = await generateDemoInstrumental(activeProject.sampleRate || 48000, 96);
      const bufId = generateId('demo');
      studioAudio.setBuffer(bufId, demo.buffer);
      await saveAudioBufferToDb(bufId, demo.buffer);

      const instTrack =
        activeProject.tracks.find((t) => t.kind === 'instrumental') ?? activeProject.tracks[0];
      const clip: AudioClip = {
        id: generateId('clip'),
        trackId: instTrack.id,
        name: demo.name,
        bufferId: bufId,
        startTime: 0,
        offset: 0,
        duration: demo.buffer.duration,
        sourceDuration: demo.buffer.duration,
        gain: 1.0,
        fadeIn: 0,
        fadeOut: 0.05,
        createdAt: Date.now(),
      };

      mutateProject((p) => ({
        ...p,
        bpm: demo.bpm,
        loop: { enabled: true, start: 0, end: demo.buffer.duration },
        tracks: p.tracks.map((t) => {
          if (t.id === instTrack.id) return { ...t, clips: [...t.clips, clip] };
          if (t.kind === 'vocal') {
            return {
              ...t,
              autoTune: {
                ...t.autoTune,
                keyRoot: demo.keyRoot,
                scale: 'minor',
                enabledNotes: buildScaleMask(demo.keyRoot, 'minor'),
              },
            };
          }
          return t;
        }),
      }));
      setSelectedTrackId(instTrack.id);
      setSelectedClipId(clip.id);
      setBufferVersion((v) => v + 1);
      showToast('Loaded Demo Beat (A Minor · 96 BPM)');
    } catch {
      showToast('Failed to generate demo beat', true);
    }
  }, [activeProject, mutateProject, showToast]);

  const triggerChooseFile = (trackId: string) => {
    importTargetTrackRef.current = trackId;
    fileInputRef.current?.click();
  };

  // -------- Transport Controls --------
  const handlePlayPause = useCallback(async () => {
    if (!activeProject) return;
    if (isRecording) {
      const clip = await studioAudio.stopRecording(settings);
      setIsRecording(false);
      setIsPlaying(false);
      if (clip) {
        mutateProject((p) => ({
          ...p,
          tracks: p.tracks.map((t) =>
            t.id === clip.trackId ? { ...t, clips: [...t.clips, clip] } : t
          ),
        }));
        setSelectedClipId(clip.id);
        setBufferVersion((v) => v + 1);
        showToast(`Saved "${clip.name}"`);
      }
      return;
    }

    if (isPlaying) {
      const pos = studioAudio.stop();
      setIsPlaying(false);
      setPlayheadSec(pos);
    } else {
      await studioAudio.play(activeProject, playheadSecRef.current);
      setIsPlaying(true);
    }
  }, [activeProject, isPlaying, isRecording, settings, mutateProject, showToast, setPlayheadSec]);

  const handleStop = useCallback(async () => {
    isCountingInRef.current = false;
    studioAudio.cancelCountIn();
    setCountInRemaining(0);
    if (isRecording) {
      const clip = await studioAudio.stopRecording(settings);
      setIsRecording(false);
      setIsPlaying(false);
      if (clip) {
        mutateProject((p) => ({
          ...p,
          tracks: p.tracks.map((t) =>
            t.id === clip.trackId ? { ...t, clips: [...t.clips, clip] } : t
          ),
        }));
        setSelectedClipId(clip.id);
        setBufferVersion((v) => v + 1);
        showToast(`Saved "${clip.name}"`);
      }
      return;
    }
    const pos = studioAudio.stop();
    setIsPlaying(false);
    setPlayheadSec(pos);
  }, [isRecording, settings, mutateProject, showToast, setPlayheadSec]);

  const handleRecordToggle = useCallback(async () => {
    if (!activeProject) return;
    if (isCountingInRef.current) {
      isCountingInRef.current = false;
      studioAudio.cancelCountIn();
      setCountInRemaining(0);
      return;
    }
    if (isRecording) {
      await handleStop();
      return;
    }
    const armedTrack =
      activeProject.tracks.find((t) => t.kind === 'vocal' && t.armed) ||
      activeProject.tracks.find((t) => t.id === selectedTrackId && t.kind === 'vocal') ||
      activeProject.tracks.find((t) => t.kind === 'vocal');

    if (!armedTrack) {
      showToast('Add a vocal track before recording', true);
      return;
    }

    if (!armedTrack.armed) {
      handleUpdateTrack(armedTrack.id, { armed: true });
    }

    try {
      await studioAudio.ensureContext(activeProject.sampleRate);
      await studioAudio.ensureMicrophone(settings);

      if (activeProject.countInBars > 0 && !isPlaying) {
        isCountingInRef.current = true;
        const proceed = await studioAudio.runCountIn(
          activeProject.bpm,
          activeProject.countInBars,
          activeProject.timeSignatureNumerator,
          (rem) => setCountInRemaining(rem)
        );
        isCountingInRef.current = false;
        setCountInRemaining(0);
        if (!proceed) return;
      }

      const startPos = isPlaying ? studioAudio.getCurrentTime() : playheadSecRef.current;
      await studioAudio.startRecording(activeProject, armedTrack.id, startPos, settings);
      setIsRecording(true);
      setIsPlaying(true);
      setSelectedTrackId(armedTrack.id);
    } catch (err) {
      isCountingInRef.current = false;
      setCountInRemaining(0);
      showToast(
        err instanceof Error
          ? `Mic error: ${err.message}`
          : 'Microphone access required to record vocals.',
        true
      );
    }
  }, [activeProject, isRecording, isPlaying, selectedTrackId, settings, handleStop, handleUpdateTrack, showToast]);

  const handleReturnToStart = useCallback(() => {
    studioAudio.seekTo(0);
    setPlayheadSec(0);
  }, [setPlayheadSec]);

  const handleTapTempo = useCallback(() => {
    const now = performance.now();
    const list = tapTimesRef.current.filter((t) => now - t < 2500);
    list.push(now);
    tapTimesRef.current = list;
    if (list.length >= 2) {
      const diffs = [];
      for (let i = 1; i < list.length; i++) diffs.push(list[i] - list[i - 1]);
      const avg = diffs.reduce((a, b) => a + b, 0) / diffs.length;
      const bpm = Math.max(40, Math.min(240, Math.round(60000 / avg)));
      mutateProject((p) => ({ ...p, bpm }), false);
    }
  }, [mutateProject]);

  const handleAutoDetectKey = useCallback(() => {
    if (!activeProject) return;
    const instClip = activeProject.tracks
      .filter((t) => t.kind === 'instrumental')
      .flatMap((t) => t.clips)
      .find((c) => studioAudio.getBuffer(c.bufferId));

    const anyClip =
      instClip ||
      activeProject.tracks.flatMap((t) => t.clips).find((c) => studioAudio.getBuffer(c.bufferId));

    if (!anyClip) {
      showToast('Import an instrumental or beat first to detect its key', true);
      return;
    }

    const buf = studioAudio.getBuffer(anyClip.bufferId);
    if (!buf) {
      showToast('Audio buffer not loaded yet — try again in a moment', true);
      return;
    }

    const result = detectMusicalKey(buf);
    const mask = buildScaleMask(result.keyRoot, result.scale);
    mutateProject((p) => ({
      ...p,
      tracks: p.tracks.map((t) =>
        t.kind === 'vocal'
          ? {
              ...t,
              autoTune: {
                ...t.autoTune,
                keyRoot: result.keyRoot,
                scale: result.scale,
                enabledNotes: [...mask],
              },
            }
          : t
      ),
    }));
    showToast(`Detected ${result.label} (${Math.round(result.confidence * 100)}% confidence)`);
  }, [activeProject, mutateProject, showToast]);

  const handleUpdateMaster = useCallback(
    (patch: { masterVolumeDb?: number; masterLimiterEnabled?: boolean }) => {
      mutateProject((p) => ({ ...p, ...patch }), false);
    },
    [mutateProject]
  );

  // Global keyboard shortcuts inside Studio
  useEffect(() => {
    if (route !== 'studio') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowExportModal(false);
        setShowSessionPopover(false);
        setShowShortcuts(false);
        return;
      }
      if (showExportModal || showSessionPopover || showShortcuts) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.code === 'Space') {
        e.preventDefault();
        handlePlayPause();
      } else if (e.key === 'r' || e.key === 'R') {
        if (!e.metaKey && !e.ctrlKey) {
          e.preventDefault();
          handleRecordToggle();
        }
      } else if (e.key === 'Enter' || e.key === 'Home') {
        e.preventDefault();
        handleReturnToStart();
      } else if (e.key === 'l' || e.key === 'L') {
        mutateProject((p) => ({ ...p, loop: { ...p.loop, enabled: !p.loop.enabled } }), false);
      } else if (e.key === 'c' || e.key === 'C') {
        mutateProject((p) => ({ ...p, metronomeEnabled: !p.metronomeEnabled }), false);
      } else if (e.key === 'm' || e.key === 'M') {
        if (selectedTrackId && activeProject) {
          const tr = activeProject.tracks.find((t) => t.id === selectedTrackId);
          if (tr) handleUpdateTrack(tr.id, { muted: !tr.muted });
        }
      } else if (e.key === '1') {
        setStudioTab('tracks');
      } else if (e.key === '2') {
        setStudioTab('melodyne');
      } else if (e.key === '3') {
        setStudioTab('autotune');
      } else if (e.key === '4') {
        setStudioTab('mix');
      } else if (e.key === 's' || e.key === 'S') {
        if (!e.metaKey && !e.ctrlKey) handleSplitClipAtPlayhead();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedClipId) {
        handleDeleteClip(selectedClipId);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    route,
    showExportModal,
    showSessionPopover,
    showShortcuts,
    selectedClipId,
    selectedTrackId,
    activeProject,
    handlePlayPause,
    handleRecordToggle,
    handleReturnToStart,
    handleSplitClipAtPlayhead,
    handleUpdateTrack,
    handleUndo,
    handleRedo,
    handleDeleteClip,
    mutateProject,
  ]);

  // Drag & Drop Instrumental import anywhere on the studio
  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    if (route !== 'studio' || !activeProject) return;
    const file = e.dataTransfer.files?.[0];
    if (file) {
      importAudioFileToTrack(file);
    }
  };

  // Export JSON backup of all metadata & settings
  const handleExportMetadataBackup = () => {
    const payload = {
      app: 'Sonex',
      version: 2,
      exportedAt: new Date().toISOString(),
      settings,
      folders,
      projects,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sonex-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    showToast('Downloaded Sonex JSON backup');
  };

  // Import JSON backup metadata (merges folders/projects and restores settings)
  const handleImportMetadataBackup = useCallback(
    async (file: File) => {
      try {
        const text = await file.text();
        const parsed = JSON.parse(text) as {
          settings?: Partial<AppSettings>;
          folders?: StudioFolder[];
          projects?: StudioProject[];
        };
        if (!parsed || (!Array.isArray(parsed.projects) && !Array.isArray(parsed.folders) && !parsed.settings)) {
          showToast('Invalid Sonex backup JSON file', true);
          return;
        }
        if (parsed.settings) {
          const mergedSettings = { ...createDefaultAppSettings(), ...parsed.settings };
          await saveSettingsToDb(mergedSettings);
          setSettings(mergedSettings);
        }
        if (Array.isArray(parsed.folders) && parsed.folders.length > 0) {
          const validFolders = parsed.folders.filter((f) => f && f.id && f.name);
          for (const f of validFolders) await saveFolderToDb(f);
          setFolders((prev) => {
            const map = new Map(prev.map((x) => [x.id, x]));
            for (const f of validFolders) map.set(f.id, f);
            return Array.from(map.values()).sort((a, b) => b.updatedAt - a.updatedAt);
          });
        }
        if (Array.isArray(parsed.projects) && parsed.projects.length > 0) {
          const validProjects = parsed.projects.filter((p) => p && p.id && p.name && Array.isArray(p.tracks));
          for (const p of validProjects) await saveProjectToDb(p);
          setProjects((prev) => {
            const map = new Map(prev.map((x) => [x.id, x]));
            for (const p of validProjects) map.set(p.id, p);
            return Array.from(map.values()).sort((a, b) => b.updatedAt - a.updatedAt);
          });
        }
        showToast('Backup metadata imported into Sonex');
      } catch {
        showToast('Failed to read backup JSON file', true);
      }
    },
    [showToast]
  );

  const handleResetAllData = async () => {
    studioAudio.stop();
    await clearAllStudioData();
    const freshSettings = createDefaultAppSettings();
    const starter = createNewProject({ name: 'Session #1', sleeveColor: 'coral' }, freshSettings);
    await saveSettingsToDb(freshSettings);
    await saveProjectToDb(starter);
    setSettings(freshSettings);
    setFolders([]);
    setProjects([starter]);
    setActiveProjectId(null);
    setRoute('library');
    showToast('Sonex data cleared');
  };

  // Selected track & clip lookup
  const selectedTrack = activeProject?.tracks.find((t) => t.id === selectedTrackId) ?? null;
  const selectedClip = useMemo(() => {
    if (!activeProject || !selectedClipId) return null;
    for (const t of activeProject.tracks) {
      const c = t.clips.find((x) => x.id === selectedClipId);
      if (c) return c;
    }
    return null;
  }, [activeProject, selectedClipId]);

  const vocalTracks = activeProject?.tracks.filter((t) => t.kind === 'vocal') ?? [];
  const activeKeyTrack = selectedTrack?.kind === 'vocal' ? selectedTrack : vocalTracks[0];
  const buffersMap = useMemo(() => {
    void bufferVersion;
    return studioAudio.getBuffersMap();
  }, [bufferVersion]);

  const hasInstrumentalAudio = useMemo(() => {
    if (!activeProject) return false;
    return activeProject.tracks.some((t) => t.clips.some((c) => buffersMap.has(c.bufferId)));
  }, [activeProject, buffersMap]);

  if (!hydrated) {
    return (
      <div className="app-frame" style={{ alignItems: 'center', justifyContent: 'center' }}>
        <div className="brand-disc" style={{ marginBottom: 12 }} />
        <strong style={{ fontSize: 15 }}>Loading Sonex…</strong>
      </div>
    );
  }

  return (
    <div
      className={`app-frame ${dragOver ? 'drag-over' : ''}`}
      onPointerDown={() => studioAudio.unlockAudio()}
      onDragOver={(e) => {
        if (route === 'studio') {
          e.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragOver(false);
      }}
      onDrop={handleDrop}
    >
      {/* Hidden file picker for audio imports */}
      <input
        ref={fileInputRef}
        type="file"
        accept="audio/*,.wav,.mp3,.flac,.m4a,.ogg,.aac,.webm"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) importAudioFileToTrack(f, importTargetTrackRef.current ?? undefined);
          e.target.value = '';
        }}
      />

      {/* ---------------- Route 1: Projects & Folders Library ---------------- */}
      {route === 'library' && (
        <ProjectsLibraryView
          projects={projects}
          folders={folders}
          onOpenProject={(id) => openProject(id, 'tracks')}
          onCreateProject={handleCreateProject}
          onUpdateProject={handleUpdateProjectMeta}
          onDuplicateProject={handleDuplicateProject}
          onDeleteProject={handleDeleteProject}
          onCreateFolder={handleCreateFolder}
          onUpdateFolder={handleUpdateFolder}
          onDeleteFolder={handleDeleteFolder}
          onOpenSettings={() => setRoute('settings')}
          onQuickRecord={handleQuickRecord}
        />
      )}

      {/* ---------------- Route 2: Full Settings ---------------- */}
      {route === 'settings' && (
        <SettingsView
          settings={settings}
          onUpdateSettings={handleUpdateSettings}
          onExportMetadataBackup={handleExportMetadataBackup}
          onImportMetadataBackup={handleImportMetadataBackup}
          onResetAllData={handleResetAllData}
          onBack={() => setRoute(activeProject ? 'studio' : 'library')}
        />
      )}

      {/* ---------------- Route 3: Recording Studio ---------------- */}
      {route === 'studio' && activeProject && (
        <div className="studio-view">
          {/* Studio Top Header */}
          <header className="studio-topbar">
            <div className="studio-topbar-left">
              <button
                className="circle-icon-btn sm"
                onClick={() => {
                  studioAudio.stop();
                  setIsPlaying(false);
                  setIsRecording(false);
                  setRoute('library');
                }}
                title="Back to Projects"
              >
                <ArrowLeft size={16} />
              </button>
              <span className="save-chip">
                <span className={`save-dot ${saving ? 'saving' : ''}`} />
                {saving ? 'Saving…' : 'Saved'}
              </span>
            </div>

            <div className="studio-title-center">
              <input
                className="studio-title-input"
                value={activeProject.name}
                onChange={(e) => mutateProject((p) => ({ ...p, name: e.target.value }), false)}
                aria-label="Session title"
              />
              <button
                className="studio-subtitle-btn"
                onClick={() => setShowSessionPopover((s) => !s)}
                title="Edit session tempo, time signature & count-in"
              >
                <span>{activeProject.bpm} BPM</span>
                <span>·</span>
                <span>
                  {activeProject.timeSignatureNumerator}/{activeProject.timeSignatureDenominator}
                </span>
                <span>·</span>
                <span>
                  {activeKeyTrack
                    ? `${NOTE_NAMES[activeKeyTrack.autoTune.keyRoot]} ${SCALE_DEFINITIONS[activeKeyTrack.autoTune.scale].label}`
                    : '—'}
                </span>
              </button>
            </div>

            <div className="studio-topbar-right">
              <button
                className="btn-coral"
                style={{ height: 34, padding: '0 12px', fontSize: 12 }}
                onClick={() => setShowExportModal(true)}
                title="Export Lossless Stems"
              >
                <Download size={14} />
                <span className="hide-xs">Export Stems</span>
              </button>
              <button
                className="circle-icon-btn sm hide-xs-flex"
                onClick={() => setShowShortcuts(true)}
                title="Keyboard Shortcuts"
                aria-label="Keyboard Shortcuts"
              >
                <HelpCircle size={15} />
              </button>
              <button
                className="circle-icon-btn sm"
                onClick={() => setRoute('settings')}
                title="All Studio Settings"
                aria-label="All Studio Settings"
              >
                <Settings size={15} />
              </button>
            </div>
          </header>

          {/* Studio Main Body */}
          <main className="studio-body">
            {/* Sub-View Pill Switcher */}
            <div className="studio-subnav-row">
              <div className="seg-switch studio-tabs-switch">
                <button
                  className={`seg-switch-btn ${studioTab === 'tracks' ? 'active' : ''}`}
                  onClick={() => setStudioTab('tracks')}
                >
                  <Disc3 size={14} />
                  <span>Tracks</span>
                </button>
                <button
                  className={`seg-switch-btn ${studioTab === 'melodyne' ? 'active' : ''}`}
                  onClick={() => setStudioTab('melodyne')}
                >
                  <Music2 size={14} />
                  <span>Melodyne</span>
                </button>
                <button
                  className={`seg-switch-btn ${studioTab === 'autotune' ? 'active' : ''}`}
                  onClick={() => setStudioTab('autotune')}
                >
                  <Sparkles size={14} />
                  <span className="hide-xs">Auto-</span><span>Tune</span>
                </button>
                <button
                  className={`seg-switch-btn ${studioTab === 'mix' ? 'active' : ''}`}
                  onClick={() => setStudioTab('mix')}
                >
                  <SlidersHorizontal size={14} />
                  <span>Mix</span>
                </button>
              </div>

              <div className="studio-subnav-right">
                <button
                  className={`btn-pill ${activeProject.snapEnabled ? 'active' : ''}`}
                  style={{ height: 30, fontSize: 11.5 }}
                  onClick={() => mutateProject((p) => ({ ...p, snapEnabled: !p.snapEnabled }), false)}
                >
                  <Magnet size={12} />
                  <span className="hide-xs">Snap</span>
                </button>
                <button
                  className={`btn-pill ${activeProject.metronomeEnabled ? 'active' : ''}`}
                  style={{ height: 30, fontSize: 11.5 }}
                  onClick={() =>
                    mutateProject((p) => ({ ...p, metronomeEnabled: !p.metronomeEnabled }), false)
                  }
                >
                  <Volume2 size={12} />
                  <span className="hide-xs">Click</span>
                </button>
              </div>
            </div>

            {studioTab === 'tracks' && (
              <div className="tracks-workspace">
                <TimelineView
                  project={activeProject}
                  buffers={buffersMap}
                  selectedTrackId={selectedTrackId}
                  selectedClipId={selectedClipId}
                  pixelsPerSecond={pixelsPerSecond}
                  liveRecording={liveRecording}
                  subscribePlayhead={subscribePlayhead}
                  registerTrackMeterEl={registerTrackMeterEl}
                  onZoomChange={setPixelsPerSecond}
                  onSeek={(sec) => {
                    studioAudio.seekTo(sec);
                    setPlayheadSec(sec);
                  }}
                  onSelectTrack={setSelectedTrackId}
                  onSelectClip={setSelectedClipId}
                  onAddTrack={handleAddTrack}
                  onUpdateTrack={handleUpdateTrack}
                  onDuplicateTrack={handleDuplicateTrack}
                  onDeleteTrack={handleDeleteTrack}
                  onMoveTrack={handleMoveTrack}
                  onUpdateClip={handleUpdateClip}
                  onUpdateLoop={(patch) =>
                    mutateProject((p) => ({ ...p, loop: { ...p.loop, ...patch } }), false)
                  }
                  onOpenAutoTuneForTrack={(tid) => {
                    setSelectedTrackId(tid);
                    setStudioTab('autotune');
                  }}
                  onOpenMelodyneForClip={handleOpenMelodyneForClip}
                  onImportAudioToTrack={triggerChooseFile}
                  onLoadDemoBeat={handleLoadDemoBeat}
                />

                <ClipInspectorCard
                  track={selectedTrack}
                  clip={selectedClip}
                  buffer={selectedClip ? buffersMap.get(selectedClip.bufferId) : undefined}
                  isPlaying={isPlaying}
                  isRecording={isRecording}
                  onRenameClip={(id, name) => handleUpdateClip(id, { name })}
                  onUpdateClip={handleUpdateClip}
                  onDeleteClip={handleDeleteClip}
                  onDuplicateClip={handleDuplicateClip}
                  onSplitClip={handleSplitClipAtPlayhead}
                  onOpenMelodyne={handleOpenMelodyneForClip}
                  onTriggerRecord={handleRecordToggle}
                  onTriggerChooseFile={triggerChooseFile}
                  onTriggerPlayPause={handlePlayPause}
                  onLoadDemoBeat={handleLoadDemoBeat}
                />
              </div>
            )}

            {studioTab === 'melodyne' && (
              <MelodyneView
                track={selectedTrack}
                vocalTracks={vocalTracks}
                selectedClip={selectedClip}
                buffers={buffersMap}
                isPlaying={isPlaying}
                bpm={activeProject.bpm}
                onSelectTrack={setSelectedTrackId}
                onSelectClip={setSelectedClipId}
                onUpdateClipMelodyne={handleUpdateClipMelodyne}
                onUpdateAutoTuneEnabled={(tid, enabled) => handleUpdateAutoTune(tid, { enabled })}
                onPlayPause={handlePlayPause}
                onSeek={(sec) => {
                  studioAudio.seekTo(sec);
                  setPlayheadSec(sec);
                }}
                subscribePlayhead={subscribePlayhead}
                onToast={showToast}
              />
            )}

            {studioTab === 'autotune' && (
              <AutoTuneWheelView
                track={selectedTrack}
                vocalTracks={vocalTracks}
                telemetry={telemetry}
                hasInstrumentalAudio={hasInstrumentalAudio}
                onSelectTrack={setSelectedTrackId}
                onUpdateTrack={handleUpdateTrack}
                onUpdateAutoTune={handleUpdateAutoTune}
                onApplyKeyToAll={handleApplyKeyToAll}
                onAutoDetectKey={handleAutoDetectKey}
              />
            )}

            {studioTab === 'mix' && (
              <MixFxView
                tracks={activeProject.tracks}
                selectedTrackId={selectedTrackId}
                meters={meters}
                compReductions={compReductions}
                masterMeter={masterMeter}
                masterVolumeDb={activeProject.masterVolumeDb ?? 0}
                masterLimiterEnabled={activeProject.masterLimiterEnabled !== false}
                onSelectTrack={setSelectedTrackId}
                onUpdateTrack={handleUpdateTrack}
                onUpdateChannel={handleUpdateChannel}
                onUpdateMaster={handleUpdateMaster}
                onResetMasterClip={() => studioAudio.resetMasterClip()}
              />
            )}
          </main>

          {/* Bottom Docked Tactile Transport Bar */}
          <footer className="transport-footer">
            <div className="tf-left">
              <button
                className="circle-icon-btn sm hide-xs-flex"
                onClick={handleUndo}
                disabled={past.length === 0}
                title="Undo (Ctrl+Z)"
              >
                <Undo2 size={15} />
              </button>
              <button
                className="circle-icon-btn sm hide-xs-flex"
                onClick={handleRedo}
                disabled={future.length === 0}
                title="Redo (Ctrl+Shift+Z)"
              >
                <Redo2 size={15} />
              </button>
              <button
                className="circle-icon-btn sm"
                onClick={handleReturnToStart}
                title="Return to start (Enter)"
              >
                <SkipBack size={14} />
              </button>
            </div>

            <div className="tf-center">
              <span ref={timeCounterRef} className="tf-counter-main">
                {formatTimeMs(playheadSecRef.current)}
              </span>
              <span ref={barsCounterRef} className="tf-counter-bars">
                {formatBarsBeats(
                  playheadSecRef.current,
                  activeProject.bpm,
                  activeProject.timeSignatureNumerator
                )}
              </span>
              <button
                className={`circle-icon-btn sm ${activeProject.loop.enabled ? 'ink' : ''}`}
                style={{ width: 28, height: 28, minWidth: 28 }}
                onClick={() =>
                  mutateProject(
                    (p) => ({ ...p, loop: { ...p.loop, enabled: !p.loop.enabled } }),
                    false
                  )
                }
                title="Toggle Loop (L)"
              >
                <Repeat size={13} />
              </button>
            </div>

            <div className="tf-right">
              <button
                className="circle-icon-btn sm hide-xs-flex"
                onClick={handleStop}
                title="Stop"
              >
                <Square size={12} fill="currentColor" />
              </button>
              <button
                className="circle-icon-btn"
                onClick={handlePlayPause}
                title="Play / Pause (Space)"
              >
                {isPlaying ? (
                  <Pause size={16} fill="currentColor" />
                ) : (
                  <Play size={16} fill="currentColor" style={{ marginLeft: 2 }} />
                )}
              </button>
              <button
                className={`circle-icon-btn ${isRecording ? 'recording' : 'coral'}`}
                onClick={handleRecordToggle}
                title="Record / Stop (R)"
              >
                {isRecording ? <Square size={14} fill="currentColor" /> : <Mic size={17} />}
              </button>
            </div>
          </footer>
        </div>
      )}

      {/* Session Quick Settings Popover Modal */}
      {showSessionPopover && activeProject && (
        <div className="modal-backdrop" onClick={() => setShowSessionPopover(false)}>
          <div className="modal-card narrow" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>Session Settings</h3>
              <button
                className="circle-icon-btn sm"
                onClick={() => setShowSessionPopover(false)}
              >
                <X size={15} />
              </button>
            </div>
            <div className="modal-body">
              <div className="grid-2">
                <div className="field-stack">
                  <label className="field-label">Tempo (BPM)</label>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      className="cer-input"
                      type="number"
                      min={40}
                      max={240}
                      value={activeProject.bpm}
                      onChange={(e) =>
                        mutateProject(
                          (p) => ({
                            ...p,
                            bpm: Math.max(40, Math.min(240, Number(e.target.value) || 96)),
                          }),
                          false
                        )
                      }
                    />
                    <button className="btn-pill" onClick={handleTapTempo}>
                      TAP
                    </button>
                  </div>
                </div>
                <div className="field-stack">
                  <label className="field-label">Count-In</label>
                  <select
                    className="cer-select"
                    style={{ width: '100%', minWidth: 0, height: 38 }}
                    value={activeProject.countInBars}
                    onChange={(e) =>
                      mutateProject(
                        (p) => ({ ...p, countInBars: Number(e.target.value) as 0 | 1 | 2 }),
                        false
                      )
                    }
                  >
                    <option value={0}>Off</option>
                    <option value={1}>1 Bar</option>
                    <option value={2}>2 Bars</option>
                  </select>
                </div>
              </div>
              <div className="grid-2">
                <div className="field-stack">
                  <label className="field-label">Time Signature</label>
                  <select
                    className="cer-select"
                    style={{ width: '100%', minWidth: 0, height: 38 }}
                    value={activeProject.timeSignatureNumerator}
                    onChange={(e) =>
                      mutateProject(
                        (p) => ({ ...p, timeSignatureNumerator: Number(e.target.value) }),
                        false
                      )
                    }
                  >
                    <option value={4}>4 / 4</option>
                    <option value={3}>3 / 4</option>
                    <option value={6}>6 / 8</option>
                  </select>
                </div>
                <div className="field-stack">
                  <label className="field-label">Sample Rate</label>
                  <select
                    className="cer-select"
                    style={{ width: '100%', minWidth: 0, height: 38 }}
                    value={activeProject.sampleRate}
                    onChange={(e) =>
                      mutateProject(
                        (p) => ({ ...p, sampleRate: Number(e.target.value) }),
                        false
                      )
                    }
                  >
                    <option value={48000}>48 kHz (Studio)</option>
                    <option value={44100}>44.1 kHz (CD)</option>
                  </select>
                </div>
              </div>
            </div>
            <div className="modal-foot">
              <span style={{ fontSize: 11.5, color: '#8c939f' }}>Auto-saved locally</span>
              <button className="btn-ink" onClick={() => setShowSessionPopover(false)}>
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Stem Export Modal */}
      {showExportModal && activeProject && (
        <ExportModal
          project={activeProject}
          buffers={buffersMap}
          defaultBitDepth={settings.defaultBitDepth}
          onClose={() => setShowExportModal(false)}
        />
      )}

      {/* Count-In Overlay */}
      {countInRemaining > 0 && (
        <div className="countin-overlay">
          <div className="countin-num">{countInRemaining}</div>
          <span style={{ fontSize: 12, fontWeight: 700, letterSpacing: '0.14em', textTransform: 'uppercase' }}>
            Get ready…
          </span>
        </div>
      )}

      {/* Keyboard Shortcuts Modal */}
      {showShortcuts && (
        <div className="modal-backdrop" onClick={() => setShowShortcuts(false)}>
          <div className="modal-card narrow" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>Keyboard Shortcuts</h3>
              <button
                className="circle-icon-btn sm"
                onClick={() => setShowShortcuts(false)}
                aria-label="Close shortcuts"
              >
                <X size={15} />
              </button>
            </div>
            <div className="modal-body" style={{ gap: 8 }}>
              {[
                ['Space', 'Play / Pause'],
                ['R', 'Record / Stop (or Cancel Count-In)'],
                ['Enter / Home', 'Return to Start'],
                ['L', 'Toggle Loop Region'],
                ['C', 'Toggle Metronome Click'],
                ['M', 'Mute / Unmute Selected Track'],
                ['S', 'Split Selected Clip at Playhead'],
                ['1 / 2 / 3 / 4', 'Tracks / Melodyne / Auto-Tune / Mix & FX'],
                ['Ctrl / Cmd + Z', 'Undo'],
                ['Ctrl / Cmd + Shift + Z', 'Redo'],
                ['Delete / Backspace', 'Delete Selected Clip'],
                ['Esc', 'Close Modal'],
              ].map(([key, action]) => (
                <div
                  key={key}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '6px 10px',
                    background: '#f4f4f1',
                    borderRadius: 8,
                    fontSize: 12,
                  }}
                >
                  <span style={{ color: '#5d6470' }}>{action}</span>
                  <kbd
                    style={{
                      fontFamily: 'var(--font-mono)',
                      fontSize: 11,
                      fontWeight: 600,
                      background: '#fff',
                      border: '1px solid rgba(17,19,21,0.14)',
                      borderRadius: 5,
                      padding: '2px 7px',
                    }}
                  >
                    {key}
                  </kbd>
                </div>
              ))}
            </div>
            <div className="modal-foot">
              <span style={{ fontSize: 11, color: '#8c939f' }}>Double-click mixer sliders to reset</span>
              <button className="btn-ink" onClick={() => setShowShortcuts(false)}>
                Got it
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Toast Notification */}
      {toast && <div className={`toast ${toast.error ? 'error' : ''}`}>{toast.msg}</div>}
    </div>
  );
}

export default App;
