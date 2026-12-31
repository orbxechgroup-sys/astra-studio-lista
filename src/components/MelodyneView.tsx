import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Magnet,
  Music2,
  Pause,
  Play,
  Power,
  RotateCcw,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  Volume2,
  Wand2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  AudioClip,
  MelodyneClipData,
  MelodyneNote,
  StudioTrack,
} from '../types/studio';
import {
  NOTE_NAMES,
  SCALE_DEFINITIONS,
  midiToNoteInfo,
} from '../audio/pitchMath';
import {
  analyzeBufferForMelodyneAsync,
  applyMelodyneMacro,
  playPitchAuditionTone,
  renderMelodyneBufferAsync,
  splitMelodyneNote,
} from '../audio/melodyneEngine';
import { studioAudio } from '../audio/audioEngine';

type MelodyneTool = 'pitch' | 'drift' | 'vibrato' | 'gain' | 'split';

interface MelodyneViewProps {
  track: StudioTrack | null;
  vocalTracks: StudioTrack[];
  selectedClip: AudioClip | null;
  buffers: Map<string, AudioBuffer>;
  isPlaying: boolean;
  bpm: number;
  onSelectTrack: (trackId: string) => void;
  onSelectClip: (clipId: string) => void;
  onUpdateClipMelodyne: (clipId: string, data: MelodyneClipData) => void;
  onUpdateAutoTuneEnabled: (trackId: string, enabled: boolean) => void;
  onPlayPause: () => void;
  onSeek: (sec: number) => void;
  subscribePlayhead: (cb: (sec: number) => void) => () => void;
  onToast: (msg: string, error?: boolean) => void;
}

const MIN_MIDI = 40; // E2
const MAX_MIDI = 84; // C6
const NUM_ROWS = MAX_MIDI - MIN_MIDI + 1;
const BLACK_PCS = new Set([1, 3, 6, 8, 10]);

export const MelodyneView: React.FC<MelodyneViewProps> = ({
  track,
  vocalTracks,
  selectedClip,
  buffers,
  isPlaying,
  bpm,
  onSelectTrack,
  onSelectClip,
  onUpdateClipMelodyne,
  onUpdateAutoTuneEnabled,
  onPlayPause,
  onSeek,
  subscribePlayhead,
  onToast,
}) => {
  const activeVocal =
    track?.kind === 'vocal'
      ? track
      : vocalTracks.find((t) => t.clips.some((c) => c.id === selectedClip?.id)) ??
        vocalTracks[0] ??
        null;

  const vocalClips = useMemo(() => activeVocal?.clips ?? [], [activeVocal]);
  const activeClip = useMemo(() => {
    if (selectedClip && vocalClips.some((c) => c.id === selectedClip.id)) return selectedClip;
    return vocalClips[0] ?? null;
  }, [selectedClip, vocalClips]);

  const rawBuffer = activeClip ? buffers.get(activeClip.bufferId) : undefined;
  const melodyne = activeClip?.melodyne;

  const [tool, setTool] = useState<MelodyneTool>('pitch');
  const [snapToScale, setSnapToScale] = useState(true);
  const [auditionOnDrag, setAuditionOnDrag] = useState(true);
  const [pxPerSec, setPxPerSec] = useState(140);
  const [rowHeight, setRowHeight] = useState(20);
  const [analyzing, setAnalyzing] = useState(false);
  const [analyzePct, setAnalyzePct] = useState(0);
  const [rendering, setRendering] = useState(false);
  const [macroOpen, setMacroOpen] = useState(false);
  const [macroCorrect, setMacroCorrect] = useState(melodyne?.correctAmount ?? 100);
  const [macroDrift, setMacroDrift] = useState(65);
  const [macroVibrato, setMacroVibrato] = useState(100);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const playheadRef = useRef<HTMLDivElement | null>(null);
  const lastAuditionMidiRef = useRef<number>(-1);
  const renderTimerRef = useRef<number | null>(null);

  const dragStateRef = useRef<{
    noteId: string;
    startX: number;
    startY: number;
    origTargetMidi: number;
    origDrift: number;
    origVibrato: number;
    origGainDb: number;
    latestNotes: MelodyneNote[] | null;
  } | null>(null);

  const [selectedNoteState, setSelectedNoteState] = useState<{ clipId: string | null; noteId: string | null }>({
    clipId: null,
    noteId: null,
  });
  const selectedNoteId =
    selectedNoteState.clipId === (activeClip?.id ?? null) ? selectedNoteState.noteId : null;
  const setSelectedNoteId = useCallback(
    (noteId: string | null) => {
      setSelectedNoteState({ clipId: activeClip?.id ?? null, noteId });
    },
    [activeClip?.id]
  );

  // Imperative 60fps playhead inside Melodyne view — zero React re-renders!
  useEffect(() => {
    return subscribePlayhead((sec) => {
      if (!playheadRef.current || !activeClip) return;
      const rel = sec - activeClip.startTime + activeClip.offset;
      if (rel < 0 || rel > activeClip.sourceDuration + 1) {
        playheadRef.current.style.opacity = '0.25';
      } else {
        playheadRef.current.style.opacity = '1';
      }
      const x = Math.max(0, rel * pxPerSec);
      playheadRef.current.style.transform = `translateX(${x}px)`;
    });
  }, [subscribePlayhead, activeClip, pxPerSec]);

  // Background debounced TD-PSOLA bounce into audioEngine cache so Play hears exact edits!
  const scheduleRender = useCallback(
    (clip: AudioClip, buf: AudioBuffer, nextData: MelodyneClipData) => {
      if (renderTimerRef.current) window.clearTimeout(renderTimerRef.current);
      if (!nextData.enabled || nextData.notes.length === 0) {
        studioAudio.clearMelodyneBuffer(clip.id);
        return;
      }
      renderTimerRef.current = window.setTimeout(async () => {
        setRendering(true);
        try {
          const rendered = await renderMelodyneBufferAsync(buf, nextData);
          studioAudio.setMelodyneBuffer(clip.id, nextData.revision, rendered);
        } finally {
          setRendering(false);
        }
      }, 160);
    },
    []
  );

  // Ensure cached buffer exists when opening a clip that already has Melodyne edits
  useEffect(() => {
    if (!activeClip || !rawBuffer || !melodyne?.enabled || melodyne.notes.length === 0) return;
    const effective = studioAudio.getEffectiveClipBuffer(activeClip);
    if (effective === rawBuffer) {
      scheduleRender(activeClip, rawBuffer, melodyne);
    }
  }, [activeClip, rawBuffer, melodyne, scheduleRender]);

  const commitMelodyne = useCallback(
    (nextData: MelodyneClipData, triggerRender = true) => {
      if (!activeClip) return;
      const stamped: MelodyneClipData = {
        ...nextData,
        revision: (nextData.revision ?? 0) + 1,
      };
      onUpdateClipMelodyne(activeClip.id, stamped);
      if (triggerRender && rawBuffer) {
        scheduleRender(activeClip, rawBuffer, stamped);
      }
    },
    [activeClip, rawBuffer, onUpdateClipMelodyne, scheduleRender]
  );

  const handleAnalyze = async () => {
    if (!activeClip || !rawBuffer) {
      onToast('Record or import a vocal clip first to open Melodyne.', true);
      return;
    }
    setAnalyzing(true);
    setAnalyzePct(8);
    try {
      const notes = await analyzeBufferForMelodyneAsync(rawBuffer, (frac) => {
        setAnalyzePct(Math.round(frac * 100));
      });
      if (notes.length === 0) {
        onToast('No clear vocal pitch detected — try a louder vocal clip.', true);
        return;
      }
      const next: MelodyneClipData = {
        enabled: true,
        formantShift: 0,
        correctAmount: 0,
        notes,
        revision: (activeClip.melodyne?.revision ?? 0) + 1,
      };
      onUpdateClipMelodyne(activeClip.id, next);
      scheduleRender(activeClip, rawBuffer, next);
      setSelectedNoteId(notes[0].id);

      // Auto-scroll vertically to singer's average pitch
      const avgMidi = notes.reduce((s, n) => s + n.originalMidi, 0) / notes.length;
      if (scrollRef.current) {
        const yCenter = (MAX_MIDI - avgMidi) * rowHeight;
        scrollRef.current.scrollTop = Math.max(0, yCenter - scrollRef.current.clientHeight / 2);
      }
      onToast(`Melodyne detected ${notes.length} editable note${notes.length === 1 ? '' : 's'}`);
    } finally {
      setAnalyzing(false);
    }
  };

  const snapPitch = useCallback(
    (midi: number) => {
      if (!snapToScale || !activeVocal) return Math.round(midi * 4) / 4; // quarter-tone smooth free mode
      const mask = activeVocal.autoTune.enabledNotes;
      const center = Math.round(midi);
      let best = center;
      let bestDist = Infinity;
      for (let c = center - 12; c <= center + 12; c++) {
        const pc = ((c % 12) + 12) % 12;
        if (!mask[pc]) continue;
        const d = Math.abs(midi - c);
        if (d < bestDist) {
          bestDist = d;
          best = c;
        }
      }
      return best;
    },
    [snapToScale, activeVocal]
  );

  const totalDur = Math.max(4, activeClip?.sourceDuration ?? 6);
  const canvasWidth = Math.max(480, Math.ceil(totalDur * pxPerSec) + 80);
  const canvasHeight = NUM_ROWS * rowHeight;

  const selectedNote = useMemo(
    () => melodyne?.notes.find((n) => n.id === selectedNoteId) ?? null,
    [melodyne?.notes, selectedNoteId]
  );

  // Draw the tactile Melodyne piano-roll grid & pitch blobs
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const drawW = Math.min(6000, canvasWidth);
    const drawH = canvasHeight;
    if (canvas.width !== Math.round(drawW * dpr) || canvas.height !== Math.round(drawH * dpr)) {
      canvas.width = Math.round(drawW * dpr);
      canvas.height = Math.round(drawH * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, drawW, drawH);

    const enabledMask = activeVocal?.autoTune.enabledNotes ?? new Array(12).fill(true);
    const keyRoot = activeVocal?.autoTune.keyRoot ?? 9;

    // Horizontal semitone rows
    for (let r = 0; r < NUM_ROWS; r++) {
      const midi = MAX_MIDI - r;
      const pc = ((midi % 12) + 12) % 12;
      const y = r * rowHeight;
      const inScale = enabledMask[pc];
      const isRoot = pc === keyRoot;

      if (isRoot) {
        ctx.fillStyle = 'rgba(234, 88, 43, 0.055)';
      } else if (BLACK_PCS.has(pc)) {
        ctx.fillStyle = inScale ? 'rgba(17, 19, 21, 0.032)' : 'rgba(17, 19, 21, 0.058)';
      } else {
        ctx.fillStyle = inScale ? '#fcfcfa' : 'rgba(17, 19, 21, 0.018)';
      }
      ctx.fillRect(0, y, drawW, rowHeight);

      ctx.strokeStyle =
        pc === 0
          ? 'rgba(17, 19, 21, 0.14)'
          : 'rgba(17, 19, 21, 0.05)';
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(drawW, y);
      ctx.stroke();
    }

    // Vertical beat grid lines
    const beatSec = 60 / Math.max(40, bpm);
    const totalBeats = Math.ceil(totalDur / beatSec);
    for (let b = 0; b <= totalBeats; b++) {
      const x = b * beatSec * pxPerSec;
      if (x > drawW) break;
      const isBar = b % 4 === 0;
      ctx.strokeStyle = isBar ? 'rgba(17, 19, 21, 0.13)' : 'rgba(17, 19, 21, 0.045)';
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, drawH);
      ctx.stroke();
    }

    const notes = melodyne?.notes ?? [];
    for (const note of notes) {
      const x = note.startTime * pxPerSec;
      const w = Math.max(10, note.duration * pxPerSec);
      const yCenter = (MAX_MIDI - note.targetMidi + 0.5) * rowHeight;
      const isSel = note.id === selectedNoteId;
      const pitchShift = note.targetMidi - note.originalMidi;
      const isEdited =
        Math.abs(pitchShift) > 0.02 ||
        note.pitchDrift > 0.5 ||
        Math.abs(note.pitchModulation - 100) > 1 ||
        Math.abs(note.gainDb) > 0.1;

      const gainScale = Math.pow(10, note.gainDb / 28);
      const blobHalfH = Math.max(
        5,
        Math.min(rowHeight * 0.62, (rowHeight * 0.34 + note.rms * 14) * gainScale)
      );

      // Subtle ghost outline showing original detected note if shifted
      if (Math.abs(pitchShift) > 0.08) {
        const origY = (MAX_MIDI - note.originalMidi + 0.5) * rowHeight;
        ctx.strokeStyle = 'rgba(17, 19, 21, 0.22)';
        ctx.setLineDash([3, 3]);
        ctx.lineWidth = 1;
        ctx.strokeRect(x, origY - rowHeight * 0.32, w, rowHeight * 0.64);
        ctx.setLineDash([]);

        // Connector line
        ctx.beginPath();
        ctx.moveTo(x + w * 0.5, origY);
        ctx.lineTo(x + w * 0.5, yCenter);
        ctx.stroke();
      }

      // Organic Melodyne pitch blob body
      ctx.beginPath();
      ctx.roundRect(x, yCenter - blobHalfH, w, blobHalfH * 2, Math.min(blobHalfH, 9));
      ctx.fillStyle = isSel
        ? 'rgba(234, 88, 43, 0.92)'
        : isEdited
          ? 'rgba(234, 88, 43, 0.72)'
          : 'rgba(217, 119, 6, 0.64)';
      ctx.fill();

      ctx.lineWidth = isSel ? 2 : 1;
      ctx.strokeStyle = isSel ? '#111315' : 'rgba(17, 19, 21, 0.28)';
      ctx.stroke();

      // Draw continuous internal pitch contour line (Melodyne signature curve!)
      if (note.contour.length > 1) {
        ctx.beginPath();
        const driftFactor = 1 - Math.max(0, Math.min(1, note.pitchDrift / 100));
        const vibScale = Math.max(0, Math.min(1.5, note.pitchModulation / 100));
        for (let k = 0; k < note.contour.length; k++) {
          const pt = note.contour[k];
          const px = x + Math.min(w, pt.t * pxPerSec);
          const rawDev = pt.midi - note.originalMidi;
          const drawnMidi = note.targetMidi + rawDev * vibScale * (0.45 + 0.55 * driftFactor);
          const py = (MAX_MIDI - drawnMidi + 0.5) * rowHeight;
          if (k === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.strokeStyle = isSel ? '#ffffff' : 'rgba(255, 255, 255, 0.9)';
        ctx.lineWidth = isSel ? 2 : 1.5;
        ctx.stroke();
      }

      // Note name label inside wider blobs
      if (w >= 26) {
        const info = midiToNoteInfo(note.targetMidi);
        ctx.font = '700 9.5px JetBrains Mono, monospace';
        ctx.fillStyle = '#ffffff';
        ctx.textBaseline = 'middle';
        ctx.fillText(info.label, x + 5, yCenter);
      }
    }
  }, [
    canvasWidth,
    canvasHeight,
    rowHeight,
    pxPerSec,
    bpm,
    totalDur,
    melodyne?.notes,
    selectedNoteId,
    activeVocal?.autoTune.enabledNotes,
    activeVocal?.autoTune.keyRoot,
  ]);

  const findNoteAt = (x: number, y: number): MelodyneNote | null => {
    const notes = melodyne?.notes ?? [];
    for (let i = notes.length - 1; i >= 0; i--) {
      const n = notes[i];
      const nx = n.startTime * pxPerSec;
      const nw = Math.max(14, n.duration * pxPerSec);
      const ny = (MAX_MIDI - n.targetMidi + 0.5) * rowHeight;
      if (x >= nx - 4 && x <= nx + nw + 4 && Math.abs(y - ny) <= Math.max(14, rowHeight * 0.72)) {
        return n;
      }
    }
    return null;
  };

  const getLocalCoords = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };
  };

  const handleCanvasPointerDown = async (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!melodyne || !activeClip) return;
    const { x, y } = getLocalCoords(e);
    const hit = findNoteAt(x, y);

    if (!hit) {
      // Tap empty grid seeks playhead directly to that spot!
      const relSec = Math.max(0, x / pxPerSec);
      onSeek(Math.max(0, activeClip.startTime + (relSec - activeClip.offset)));
      setSelectedNoteId(null);
      return;
    }

    setSelectedNoteId(hit.id);

    if (tool === 'split') {
      const splitSec = x / pxPerSec;
      const split = splitMelodyneNote(hit, splitSec);
      if (split) {
        const nextNotes = melodyne.notes.flatMap((n) => (n.id === hit.id ? split : [n]));
        commitMelodyne({ ...melodyne, notes: nextNotes });
        setSelectedNoteId(split[1].id);
        onToast('Split note');
      } else {
        onToast('Tap closer to the middle of the note to split', true);
      }
      return;
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    dragStateRef.current = {
      noteId: hit.id,
      startX: e.clientX,
      startY: e.clientY,
      origTargetMidi: hit.targetMidi,
      origDrift: hit.pitchDrift,
      origVibrato: hit.pitchModulation,
      origGainDb: hit.gainDb,
      latestNotes: null,
    };
    lastAuditionMidiRef.current = Math.round(hit.targetMidi);
    if (auditionOnDrag) {
      const ctx = await studioAudio.ensureContext();
      playPitchAuditionTone(ctx, hit.targetMidi, 0.14);
    }
  };

  const handleCanvasPointerMove = async (e: React.PointerEvent<HTMLCanvasElement>) => {
    const st = dragStateRef.current;
    if (!st || !melodyne) return;
    const dy = st.startY - e.clientY;

    let nextNotes: MelodyneNote[];
    if (tool === 'pitch') {
      const rawNextMidi = Math.max(
        MIN_MIDI,
        Math.min(MAX_MIDI, st.origTargetMidi + dy / rowHeight)
      );
      const nextMidi = e.shiftKey ? rawNextMidi : snapPitch(rawNextMidi);
      nextNotes = melodyne.notes.map((n) =>
        n.id === st.noteId ? { ...n, targetMidi: nextMidi } : n
      );
      if (auditionOnDrag && Math.round(nextMidi) !== lastAuditionMidiRef.current) {
        lastAuditionMidiRef.current = Math.round(nextMidi);
        const ctx = await studioAudio.ensureContext();
        playPitchAuditionTone(ctx, nextMidi, 0.09);
      }
    } else if (tool === 'drift') {
      const nextDrift = Math.max(0, Math.min(100, Math.round(st.origDrift + dy * 0.8)));
      nextNotes = melodyne.notes.map((n) =>
        n.id === st.noteId ? { ...n, pitchDrift: nextDrift } : n
      );
    } else if (tool === 'vibrato') {
      const nextVib = Math.max(0, Math.min(150, Math.round(st.origVibrato + dy * 1.1)));
      nextNotes = melodyne.notes.map((n) =>
        n.id === st.noteId ? { ...n, pitchModulation: nextVib } : n
      );
    } else {
      const nextGain = Math.max(-12, Math.min(12, Math.round((st.origGainDb + dy * 0.12) * 2) / 2));
      nextNotes = melodyne.notes.map((n) =>
        n.id === st.noteId ? { ...n, gainDb: nextGain } : n
      );
    }

    st.latestNotes = nextNotes;
    onUpdateClipMelodyne(activeClip!.id, {
      ...melodyne,
      notes: nextNotes,
      revision: melodyne.revision + 1,
    });
  };

  const handleCanvasPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const st = dragStateRef.current;
    if (!st || !melodyne || !activeClip) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    dragStateRef.current = null;
    if (st.latestNotes && rawBuffer) {
      const finalData: MelodyneClipData = {
        ...melodyne,
        notes: st.latestNotes,
        revision: melodyne.revision + 1,
      };
      onUpdateClipMelodyne(activeClip.id, finalData);
      scheduleRender(activeClip, rawBuffer, finalData);
    }
  };

  const handleCanvasDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!melodyne || !activeClip) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const hit = findNoteAt(e.clientX - rect.left, e.clientY - rect.top);
    if (!hit) return;
    const snapped = snapPitch(hit.originalMidi);
    const nextNotes = melodyne.notes.map((n) =>
      n.id === hit.id ? { ...n, targetMidi: snapped } : n
    );
    commitMelodyne({ ...melodyne, notes: nextNotes });
    onToast(`Snapped note to ${midiToNoteInfo(snapped).label}`);
  };

  const applyMacroNow = () => {
    if (!melodyne || !activeVocal) return;
    const selectedSet = selectedNoteId ? new Set([selectedNoteId]) : undefined;
    const nextNotes = applyMelodyneMacro(
      melodyne.notes,
      activeVocal.autoTune.enabledNotes,
      macroCorrect,
      macroDrift,
      macroVibrato,
      selectedSet
    );
    commitMelodyne({
      ...melodyne,
      enabled: true,
      correctAmount: macroCorrect,
      notes: nextNotes,
    });
    setMacroOpen(false);
    onToast(
      selectedSet
        ? 'Corrected selected note'
        : `Corrected all ${nextNotes.length} notes (${macroCorrect}% snap)`
    );
  };

  const resetAllNotes = () => {
    if (!melodyne) return;
    const resetNotes = melodyne.notes.map((n) => ({
      ...n,
      targetMidi: n.originalMidi,
      pitchDrift: 0,
      pitchModulation: 100,
      gainDb: 0,
    }));
    commitMelodyne({ ...melodyne, formantShift: 0, correctAmount: 0, notes: resetNotes });
    onToast('Reset all Melodyne edits to original vocal');
  };

  const tapPianoKey = async (midi: number) => {
    const ctx = await studioAudio.ensureContext();
    playPitchAuditionTone(ctx, midi, 0.22);
  };

  if (!activeVocal) {
    return (
      <div className="empty-studio-card" style={{ flex: 1 }}>
        <Music2 size={28} color="#ea582b" />
        <strong>No vocal track yet</strong>
        <span style={{ color: '#8c939f' }}>Add a vocal track and record a take to edit notes in Melodyne.</span>
      </div>
    );
  }

  return (
    <div className="melodyne-stage">
      {/* Top Toolbar */}
      <div className="melodyne-toolbar">
        <div className="melodyne-tb-group">
          <select
            className="sort-select"
            style={{ height: 32 }}
            value={activeVocal.id}
            onChange={(e) => onSelectTrack(e.target.value)}
            aria-label="Vocal track"
          >
            {vocalTracks.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>

          {vocalClips.length > 0 && (
            <select
              className="sort-select"
              style={{ height: 32, maxWidth: 180 }}
              value={activeClip?.id ?? ''}
              onChange={(e) => onSelectClip(e.target.value)}
              aria-label="Vocal clip"
            >
              {vocalClips.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          )}

          <button
            className="btn-coral"
            style={{ height: 32, padding: '0 12px', fontSize: 11.5 }}
            onClick={handleAnalyze}
            disabled={!activeClip || !rawBuffer || analyzing}
          >
            <Wand2 size={13} />
            {analyzing
              ? `Analyzing ${analyzePct}%`
              : melodyne?.notes.length
                ? 'Re-Analyze'
                : 'Analyze Vocal'}
          </button>
        </div>

        {/* Tools */}
        {melodyne && melodyne.notes.length > 0 && (
          <div className="melodyne-tool-pills">
            {([
              ['pitch', 'Pitch'],
              ['drift', 'Drift'],
              ['vibrato', 'Vibrato'],
              ['gain', 'Gain'],
              ['split', 'Split'],
            ] as Array<[MelodyneTool, string]>).map(([id, label]) => (
              <button
                key={id}
                className={`mini-chip melodyne-chip ${tool === id ? 'active-ink' : ''}`}
                onClick={() => setTool(id)}
                title={`${label} tool`}
              >
                {id === 'split' && <Scissors size={11} />}
                {label}
              </button>
            ))}
          </div>
        )}

        <div className="melodyne-tb-group">
          {melodyne && melodyne.notes.length > 0 && (
            <>
              <button
                className={`btn-pill ${snapToScale ? 'active' : ''}`}
                style={{ height: 30, fontSize: 11, padding: '0 10px' }}
                onClick={() => setSnapToScale((s) => !s)}
                title="Snap notes to session key & scale"
              >
                <Magnet size={12} />
                {NOTE_NAMES[activeVocal.autoTune.keyRoot]} {SCALE_DEFINITIONS[activeVocal.autoTune.scale].label.split(' ')[0]}
              </button>
              <button
                className={`btn-pill ${macroOpen ? 'coral-soft' : ''}`}
                style={{ height: 30, fontSize: 11, padding: '0 10px' }}
                onClick={() => setMacroOpen((m) => !m)}
              >
                <SlidersHorizontal size={12} />
                Correct Macro
              </button>
              <button
                className={`btn-pill ${melodyne.enabled ? 'coral-soft' : ''}`}
                style={{ height: 30, fontSize: 11, padding: '0 10px' }}
                onClick={() => commitMelodyne({ ...melodyne, enabled: !melodyne.enabled })}
                title="Bypass or enable non-destructive Melodyne edits"
              >
                <Power size={12} />
                {melodyne.enabled ? 'ON' : 'Bypass'}
              </button>
              <button
                className={`circle-icon-btn sm ${auditionOnDrag ? 'ink' : ''}`}
                style={{ width: 28, height: 28, minWidth: 28 }}
                onClick={() => setAuditionOnDrag((a) => !a)}
                title="Audition pitch tone when dragging notes"
              >
                <Volume2 size={12} />
              </button>
              <button
                className="circle-icon-btn sm"
                style={{ width: 28, height: 28, minWidth: 28 }}
                onClick={resetAllNotes}
                title="Reset all notes to original pitch"
              >
                <RotateCcw size={12} />
              </button>
            </>
          )}
          <button
            className="circle-icon-btn sm"
            style={{ width: 28, height: 28, minWidth: 28 }}
            onClick={() => {
              setPxPerSec((p) => Math.max(60, p * 0.78));
              setRowHeight((r) => Math.max(15, r - 2));
            }}
            title="Zoom out"
          >
            <ZoomOut size={12} />
          </button>
          <button
            className="circle-icon-btn sm"
            style={{ width: 28, height: 28, minWidth: 28 }}
            onClick={() => {
              setPxPerSec((p) => Math.min(360, p * 1.25));
              setRowHeight((r) => Math.min(30, r + 2));
            }}
            title="Zoom in"
          >
            <ZoomIn size={12} />
          </button>
          <button
            className="circle-icon-btn sm coral"
            style={{ width: 30, height: 30, minWidth: 30 }}
            onClick={onPlayPause}
            title="Play / Pause preview"
          >
            {isPlaying ? <Pause size={12} fill="currentColor" /> : <Play size={12} fill="currentColor" style={{ marginLeft: 1 }} />}
          </button>
        </div>
      </div>

      {/* Double-tuning notice */}
      {melodyne?.enabled && activeVocal.autoTune.enabled && (
        <div className="melodyne-hint-bar">
          <span>
            <Sparkles size={12} /> Real-time Auto-Tune is also ON for {activeVocal.name}. Bypass it for pure Melodyne manual control.
          </span>
          <button
            className="mini-chip"
            onClick={() => onUpdateAutoTuneEnabled(activeVocal.id, false)}
          >
            Bypass Live Auto-Tune
          </button>
        </div>
      )}

      {/* Optional Correct Pitch Macro Drawer */}
      {macroOpen && melodyne && (
        <div className="melodyne-macro-bar">
          <div className="compact-param" style={{ flex: 1, minWidth: 150 }}>
            <span>Pitch Snap</span>
            <input
              type="range"
              className="cer-slider coral"
              min={0}
              max={100}
              value={macroCorrect}
              onChange={(e) => setMacroCorrect(Number(e.target.value))}
            />
            <span style={{ fontFamily: 'var(--font-mono)', minWidth: 34 }}>{macroCorrect}%</span>
          </div>
          <div className="compact-param" style={{ flex: 1, minWidth: 150 }}>
            <span>Pitch Drift</span>
            <input
              type="range"
              className="cer-slider"
              min={0}
              max={100}
              value={macroDrift}
              onChange={(e) => setMacroDrift(Number(e.target.value))}
            />
            <span style={{ fontFamily: 'var(--font-mono)', minWidth: 34 }}>{macroDrift}%</span>
          </div>
          <div className="compact-param" style={{ flex: 1, minWidth: 150 }}>
            <span>Vibrato</span>
            <input
              type="range"
              className="cer-slider"
              min={0}
              max={150}
              value={macroVibrato}
              onChange={(e) => setMacroVibrato(Number(e.target.value))}
            />
            <span style={{ fontFamily: 'var(--font-mono)', minWidth: 38 }}>{macroVibrato}%</span>
          </div>
          <div className="compact-param" style={{ flex: 1, minWidth: 150 }}>
            <span>Formant</span>
            <input
              type="range"
              className="cer-slider"
              min={-6}
              max={6}
              step={0.5}
              value={melodyne.formantShift}
              onChange={(e) => commitMelodyne({ ...melodyne, formantShift: parseFloat(e.target.value) })}
            />
            <span style={{ fontFamily: 'var(--font-mono)', minWidth: 40 }}>
              {melodyne.formantShift >= 0 ? '+' : ''}
              {melodyne.formantShift.toFixed(1)}
            </span>
          </div>
          <button className="btn-ink" style={{ height: 30, fontSize: 11.5 }} onClick={applyMacroNow}>
            <Check size={12} />
            {selectedNoteId ? 'Apply to Note' : 'Apply All'}
          </button>
        </div>
      )}

      {/* Main Piano-Roll Blob Stage */}
      {!activeClip || !melodyne || melodyne.notes.length === 0 ? (
        <div className="melodyne-empty">
          <div className="melodyne-empty-icon">
            <Music2 size={28} color="#ea582b" />
          </div>
          <h3>{activeClip ? 'Ready to tune note-by-note' : 'No vocal take selected'}</h3>
          <p>
            {activeClip
              ? 'Tap "Analyze Vocal" to detect every sung note as draggable blobs. Shift pitch, tame vibrato, flatten drift, adjust formant, and split syllables — 100% non-destructive.'
              : 'Record a vocal take on the Tracks tab (or import an acapella WAV/MP3), then open Melodyne to sculpt every single note.'}
          </p>
          {activeClip && rawBuffer && (
            <button className="btn-coral" onClick={handleAnalyze} disabled={analyzing}>
              <Wand2 size={14} />
              {analyzing ? `Analyzing pitch… ${analyzePct}%` : 'Analyze Vocal Clip'}
            </button>
          )}
        </div>
      ) : (
        <div className="melodyne-roll-shell">
          {/* Fixed Piano Keyboard */}
          <div className="melodyne-piano" style={{ height: `${canvasHeight}px` }}>
            {Array.from({ length: NUM_ROWS }, (_, r) => {
              const midi = MAX_MIDI - r;
              const pc = ((midi % 12) + 12) % 12;
              const isBlack = BLACK_PCS.has(pc);
              const inScale = activeVocal.autoTune.enabledNotes[pc];
              const isRoot = pc === activeVocal.autoTune.keyRoot;
              const octave = Math.floor(midi / 12) - 1;
              return (
                <button
                  key={midi}
                  type="button"
                  className={`piano-key ${isBlack ? 'black' : 'white'} ${inScale ? 'in-scale' : ''} ${isRoot ? 'is-root' : ''}`}
                  style={{ height: `${rowHeight}px` }}
                  onClick={() => tapPianoKey(midi)}
                  title={`Play ${NOTE_NAMES[pc]}${octave}`}
                >
                  {(pc === 0 || isRoot) && <span>{NOTE_NAMES[pc]}{pc === 0 ? octave : ''}</span>}
                </button>
              );
            })}
          </div>

          {/* Scrollable Blob Canvas */}
          <div className="melodyne-scroll" ref={scrollRef}>
            <div style={{ position: 'relative', width: `${Math.min(6000, canvasWidth)}px`, height: `${canvasHeight}px` }}>
              <canvas
                ref={canvasRef}
                className="melodyne-canvas"
                style={{ width: `${Math.min(6000, canvasWidth)}px`, height: `${canvasHeight}px` }}
                onPointerDown={handleCanvasPointerDown}
                onPointerMove={handleCanvasPointerMove}
                onPointerUp={handleCanvasPointerUp}
                onPointerCancel={handleCanvasPointerUp}
                onDoubleClick={handleCanvasDoubleClick}
              />
              <div ref={playheadRef} className="melodyne-playhead" />
            </div>
          </div>
        </div>
      )}

      {/* Selected Note Inspector Footer */}
      {melodyne && melodyne.notes.length > 0 && (
        <div className="melodyne-inspector">
          {selectedNote ? (
            <>
              <div className="melodyne-note-badge">
                <strong>{midiToNoteInfo(selectedNote.targetMidi).label}</strong>
                <span>
                  {((selectedNote.targetMidi - selectedNote.originalMidi) * 100 >= 0 ? '+' : '')}
                  {Math.round((selectedNote.targetMidi - selectedNote.originalMidi) * 100)}¢
                </span>
              </div>
              <div className="compact-param">
                <span>Drift</span>
                <input
                  type="range"
                  className="cer-slider"
                  min={0}
                  max={100}
                  value={selectedNote.pitchDrift}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    commitMelodyne({
                      ...melodyne,
                      notes: melodyne.notes.map((n) => (n.id === selectedNote.id ? { ...n, pitchDrift: v } : n)),
                    });
                  }}
                />
                <span style={{ fontFamily: 'var(--font-mono)', minWidth: 30 }}>{selectedNote.pitchDrift}%</span>
              </div>
              <div className="compact-param">
                <span>Vibrato</span>
                <input
                  type="range"
                  className="cer-slider coral"
                  min={0}
                  max={150}
                  value={selectedNote.pitchModulation}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    commitMelodyne({
                      ...melodyne,
                      notes: melodyne.notes.map((n) => (n.id === selectedNote.id ? { ...n, pitchModulation: v } : n)),
                    });
                  }}
                />
                <span style={{ fontFamily: 'var(--font-mono)', minWidth: 34 }}>{selectedNote.pitchModulation}%</span>
              </div>
              <div className="compact-param">
                <span>Gain</span>
                <input
                  type="range"
                  className="cer-slider"
                  min={-12}
                  max={12}
                  step={0.5}
                  value={selectedNote.gainDb}
                  onChange={(e) => {
                    const v = parseFloat(e.target.value);
                    commitMelodyne({
                      ...melodyne,
                      notes: melodyne.notes.map((n) => (n.id === selectedNote.id ? { ...n, gainDb: v } : n)),
                    });
                  }}
                />
                <span style={{ fontFamily: 'var(--font-mono)', minWidth: 38 }}>
                  {selectedNote.gainDb >= 0 ? '+' : ''}
                  {selectedNote.gainDb.toFixed(1)}dB
                </span>
              </div>
              <button
                className="btn-pill"
                style={{ height: 28, fontSize: 11, padding: '0 10px' }}
                onClick={() => {
                  const snapped = snapPitch(selectedNote.originalMidi);
                  commitMelodyne({
                    ...melodyne,
                    notes: melodyne.notes.map((n) =>
                      n.id === selectedNote.id ? { ...n, targetMidi: snapped } : n
                    ),
                  });
                }}
              >
                Snap Note
              </button>
            </>
          ) : (
            <span style={{ fontSize: 11.5, color: '#8c939f' }}>
              Drag any note blob vertically with finger or mouse · Double-tap to snap to scale · Switch to Split to cut syllables
            </span>
          )}
          <span className="melodyne-status-tag">
            {rendering ? 'Rendering audio…' : `${melodyne.notes.length} notes · Lossless TD-PSOLA`}
          </span>
        </div>
      )}
    </div>
  );
};
