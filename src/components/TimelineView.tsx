import React, { useEffect, useRef } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Copy,
  Disc3,
  Headphones,
  Plus,
  Trash2,
  Upload,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  AudioClip,
  StudioProject,
  StudioTrack,
  TrackMeterLevel,
} from '../types/studio';
import type { LiveRecordingState } from '../audio/audioEngine';
import { WaveformClip } from './WaveformClip';
import { formatDb, snapTimeToGrid } from '../audio/pitchMath';

interface TimelineViewProps {
  project: StudioProject;
  buffers: Map<string, AudioBuffer>;
  selectedTrackId: string | null;
  selectedClipId: string | null;
  playheadSec: number;
  pixelsPerSecond: number;
  meters: Record<string, TrackMeterLevel>;
  liveRecording: LiveRecordingState | null;
  onZoomChange: (px: number) => void;
  onSeek: (sec: number) => void;
  onSelectTrack: (trackId: string) => void;
  onSelectClip: (clipId: string | null) => void;
  onAddTrack: (kind: StudioTrack['kind']) => void;
  onUpdateTrack: (trackId: string, patch: Partial<StudioTrack>) => void;
  onDuplicateTrack: (trackId: string) => void;
  onDeleteTrack: (trackId: string) => void;
  onMoveTrack: (trackId: string, dir: -1 | 1) => void;
  onUpdateClip: (clipId: string, patch: Partial<AudioClip>) => void;
  onUpdateLoop: (patch: Partial<StudioProject['loop']>) => void;
  onOpenAutoTuneForTrack: (trackId: string) => void;
  onImportAudioToTrack: (trackId: string) => void;
  onLoadDemoBeat: () => void;
}

export const TimelineView: React.FC<TimelineViewProps> = ({
  project,
  buffers,
  selectedTrackId,
  selectedClipId,
  playheadSec,
  pixelsPerSecond,
  meters,
  liveRecording,
  onZoomChange,
  onSeek,
  onSelectTrack,
  onSelectClip,
  onAddTrack,
  onUpdateTrack,
  onDuplicateTrack,
  onDeleteTrack,
  onMoveTrack,
  onUpdateClip,
  onUpdateLoop,
  onOpenAutoTuneForTrack,
  onImportAudioToTrack,
  onLoadDemoBeat,
}) => {
  const rulerCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const gridCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const liveWaveCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const headerScrollRef = useRef<HTMLDivElement | null>(null);
  const timelineScrollRef = useRef<HTMLDivElement | null>(null);

  const maxClipEnd = project.tracks.reduce((acc, t) => {
    const tMax = t.clips.reduce((cAcc, c) => Math.max(cAcc, c.startTime + c.duration), 0);
    return Math.max(acc, tMax);
  }, 0);
  const totalSeconds = Math.max(60, maxClipEnd + 24, (liveRecording ? liveRecording.startTime + liveRecording.currentDuration + 20 : 0));
  const timelineWidth = Math.ceil(totalSeconds * pixelsPerSecond);
  const lanesHeight = project.tracks.length * 76;

  // Draw crisp bar/beat ruler
  useEffect(() => {
    const canvas = rulerCanvasRef.current;
    if (!canvas) return;
    const drawW = Math.min(8192, timelineWidth);
    const h = 30;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(drawW * dpr);
    canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, drawW, h);

    const beatSec = 60 / project.bpm;
    const num = project.timeSignatureNumerator || 4;
    const totalBeats = Math.ceil((drawW / pixelsPerSecond) / beatSec);

    ctx.font = '600 10px JetBrains Mono, monospace';
    ctx.textBaseline = 'top';

    for (let b = 0; b <= totalBeats; b++) {
      const x = b * beatSec * pixelsPerSecond;
      if (x > drawW) break;
      const isBar = b % num === 0;
      ctx.strokeStyle = isBar ? 'rgba(17, 19, 21, 0.22)' : 'rgba(17, 19, 21, 0.08)';
      ctx.beginPath();
      ctx.moveTo(x, isBar ? 8 : 20);
      ctx.lineTo(x, h);
      ctx.stroke();

      if (isBar && (beatSec * num * pixelsPerSecond > 36 || (b / num) % 2 === 0)) {
        ctx.fillStyle = '#5d6470';
        ctx.fillText(`${Math.floor(b / num) + 1}`, b === 0 ? x + 9 : x + 4, 8);
      }
    }
  }, [project.bpm, project.timeSignatureNumerator, pixelsPerSecond, timelineWidth]);

  // Draw subtle background beat lines
  useEffect(() => {
    const canvas = gridCanvasRef.current;
    if (!canvas) return;
    const drawW = Math.min(8192, timelineWidth);
    const h = Math.max(200, lanesHeight);
    canvas.width = drawW;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, drawW, h);
    const beatSec = 60 / project.bpm;
    const num = project.timeSignatureNumerator || 4;
    const totalBeats = Math.ceil((drawW / pixelsPerSecond) / beatSec);

    for (let b = 0; b <= totalBeats; b++) {
      const x = b * beatSec * pixelsPerSecond;
      if (x > drawW) break;
      const isBar = b % num === 0;
      ctx.strokeStyle = isBar ? 'rgba(17, 19, 21, 0.075)' : 'rgba(17, 19, 21, 0.025)';
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
  }, [project.bpm, project.timeSignatureNumerator, pixelsPerSecond, timelineWidth, lanesHeight]);

  // Render live recording waveform while capturing
  useEffect(() => {
    if (!liveRecording || !liveWaveCanvasRef.current) return;
    const canvas = liveWaveCanvasRef.current;
    const w = Math.max(12, Math.round(liveRecording.currentDuration * pixelsPerSecond));
    const h = 54;
    canvas.width = Math.min(4096, w);
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, h);
    const peaks = liveRecording.livePeaks;
    const midY = h / 2;
    ctx.fillStyle = '#dc2626';
    for (let i = 0; i < peaks.length; i++) {
      const x = (i / Math.max(1, peaks.length)) * canvas.width;
      const barH = Math.max(2, Math.min(1, peaks[i] * 1.4) * (h - 6));
      ctx.fillRect(x, midY - barH / 2, 1.5, barH);
    }
  }, [liveRecording, liveRecording?.revision, pixelsPerSecond]);

  const handleRulerMouseDown = (e: React.MouseEvent) => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const setFromClientX = (clientX: number) => {
      const rawSec = Math.max(0, (clientX - rect.left) / pixelsPerSecond);
      const sec = project.snapEnabled ? snapTimeToGrid(rawSec, project.bpm, 4) : rawSec;
      onSeek(sec);
    };
    setFromClientX(e.clientX);
    const onMove = (ev: MouseEvent) => setFromClientX(ev.clientX);
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const startClipMove = (e: React.MouseEvent, clip: AudioClip) => {
    const startX = e.clientX;
    const origStart = clip.startTime;
    const onMove = (ev: MouseEvent) => {
      const deltaSec = (ev.clientX - startX) / pixelsPerSecond;
      const raw = Math.max(0, origStart + deltaSec);
      const next = project.snapEnabled && !ev.shiftKey ? snapTimeToGrid(raw, project.bpm, 4) : raw;
      onUpdateClip(clip.id, { startTime: next });
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const startClipTrim = (e: React.MouseEvent, clip: AudioClip, side: 'left' | 'right') => {
    const startX = e.clientX;
    const origStart = clip.startTime;
    const origOffset = clip.offset;
    const origDur = clip.duration;
    const maxSrc = clip.sourceDuration;

    const onMove = (ev: MouseEvent) => {
      const deltaSec = (ev.clientX - startX) / pixelsPerSecond;
      if (side === 'left') {
        const clampedDelta = Math.max(-origOffset, Math.min(origDur - 0.1, deltaSec));
        onUpdateClip(clip.id, {
          startTime: Math.max(0, origStart + clampedDelta),
          offset: Math.max(0, origOffset + clampedDelta),
          duration: Math.max(0.1, origDur - clampedDelta),
        });
      } else {
        const maxDur = maxSrc - origOffset;
        onUpdateClip(clip.id, {
          duration: Math.max(0.1, Math.min(maxDur, origDur + deltaSec)),
        });
      }
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const startLoopDrag = (e: React.MouseEvent, mode: 'move' | 'left' | 'right') => {
    e.stopPropagation();
    const startX = e.clientX;
    const origStart = project.loop.start;
    const origEnd = project.loop.end;
    const len = origEnd - origStart;

    const onMove = (ev: MouseEvent) => {
      const delta = (ev.clientX - startX) / pixelsPerSecond;
      if (mode === 'move') {
        const nextS = Math.max(0, origStart + delta);
        onUpdateLoop({ start: nextS, end: nextS + len });
      } else if (mode === 'left') {
        onUpdateLoop({ start: Math.max(0, Math.min(origEnd - 0.5, origStart + delta)) });
      } else {
        onUpdateLoop({ end: Math.max(origStart + 0.5, origEnd + delta) });
      }
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const syncScroll = () => {
    if (headerScrollRef.current && timelineScrollRef.current) {
      headerScrollRef.current.scrollTop = timelineScrollRef.current.scrollTop;
    }
  };

  const meterPct = (val: number) => `${Math.min(100, Math.round(Math.pow(val, 0.55) * 100))}%`;

  return (
    <div className="timeline-card">
      {/* Compact Timeline Toolbar */}
      <div className="timeline-card-bar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            className="btn-pill"
            style={{ height: 28, padding: '0 10px', fontSize: 11 }}
            onClick={() => onAddTrack('vocal')}
          >
            <Plus size={13} />
            Vocal Track
          </button>
          <button
            className="btn-pill"
            style={{ height: 28, padding: '0 10px', fontSize: 11 }}
            onClick={() => onAddTrack('instrumental')}
          >
            <Disc3 size={12} />
            Beat Track
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10.5, color: '#8c939f' }}>
            {Math.round(project.sampleRate / 1000)} kHz · 32f PCM
          </span>
          <button
            className="circle-icon-btn sm"
            style={{ width: 26, height: 26, minWidth: 26 }}
            onClick={() => onZoomChange(Math.max(18, pixelsPerSecond * 0.78))}
            title="Zoom out"
          >
            <ZoomOut size={13} />
          </button>
          <button
            className="circle-icon-btn sm"
            style={{ width: 26, height: 26, minWidth: 26 }}
            onClick={() => onZoomChange(Math.min(260, pixelsPerSecond * 1.28))}
            title="Zoom in"
          >
            <ZoomIn size={13} />
          </button>
        </div>
      </div>

      {/* Main Split: Headers | Lanes */}
      <div className="timeline-split">
        <div className="track-headers-col">
          <div className="ruler-corner">
            <span>Tracks ({project.tracks.length})</span>
            <span>Vol / Pan</span>
          </div>
          <div className="headers-scroll" ref={headerScrollRef}>
            {project.tracks.map((track, idx) => {
              const isSel = track.id === selectedTrackId;
              const m = meters[track.id] ?? { peak: 0, rms: 0, peakL: 0, peakR: 0, clipped: false };

              return (
                <div
                  key={track.id}
                  className={`track-header-row ${isSel ? 'selected' : ''}`}
                  style={{ '--track-color': track.color } as React.CSSProperties}
                  onClick={() => onSelectTrack(track.id)}
                >
                  <div className="track-h-top">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, flex: 1 }}>
                      <span className="track-dot-badge" style={{ background: track.color }}>
                        {idx + 1}
                      </span>
                      <input
                        className="track-name-edit"
                        value={track.name}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => onUpdateTrack(track.id, { name: e.target.value })}
                        aria-label="Track name"
                      />
                    </div>
                    <div style={{ display: 'flex', gap: 2 }}>
                      <button
                        className="card-menu-btn"
                        style={{ width: 20, height: 20 }}
                        onClick={(e) => {
                          e.stopPropagation();
                          onMoveTrack(track.id, -1);
                        }}
                        disabled={idx === 0}
                        title="Move track up"
                      >
                        <ArrowUp size={11} />
                      </button>
                      <button
                        className="card-menu-btn"
                        style={{ width: 20, height: 20 }}
                        onClick={(e) => {
                          e.stopPropagation();
                          onMoveTrack(track.id, 1);
                        }}
                        disabled={idx === project.tracks.length - 1}
                        title="Move track down"
                      >
                        <ArrowDown size={11} />
                      </button>
                      <button
                        className="card-menu-btn"
                        style={{ width: 20, height: 20 }}
                        onClick={(e) => {
                          e.stopPropagation();
                          onDuplicateTrack(track.id);
                        }}
                        title="Duplicate track"
                      >
                        <Copy size={11} />
                      </button>
                      {project.tracks.length > 1 && (
                        <button
                          className="card-menu-btn"
                          style={{ width: 20, height: 20 }}
                          onClick={(e) => {
                            e.stopPropagation();
                            onDeleteTrack(track.id);
                          }}
                          title="Delete track"
                        >
                          <Trash2 size={11} />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="track-h-actions">
                    {track.kind === 'vocal' ? (
                      <>
                        <button
                          className={`mini-chip ${track.armed ? 'arm-on' : ''}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onUpdateTrack(track.id, { armed: !track.armed });
                          }}
                          title="Arm track for recording"
                        >
                          R
                        </button>
                        <button
                          className={`mini-chip ${track.monitor ? 'mon-on' : ''}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onUpdateTrack(track.id, { monitor: !track.monitor });
                          }}
                          title="Live headphone monitoring"
                        >
                          <Headphones size={11} />
                        </button>
                        <button
                          className={`mini-chip ${track.autoTune.enabled ? 'tune-on' : ''}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenAutoTuneForTrack(track.id);
                          }}
                          title="Open Auto-Tune Wheel"
                        >
                          Tune
                        </button>
                      </>
                    ) : (
                      <button
                        className="mini-chip"
                        style={{ padding: '0 8px' }}
                        onClick={(e) => {
                          e.stopPropagation();
                          onImportAudioToTrack(track.id);
                        }}
                        title="Import instrumental audio file"
                      >
                        <Upload size={11} />
                        Import
                      </button>
                    )}

                    <button
                      className={`mini-chip ${track.muted ? 'mute-on' : ''}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onUpdateTrack(track.id, { muted: !track.muted });
                      }}
                      title="Mute"
                    >
                      M
                    </button>
                    <button
                      className={`mini-chip ${track.solo ? 'solo-on' : ''}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onUpdateTrack(track.id, { solo: !track.solo });
                      }}
                      title="Solo"
                    >
                      S
                    </button>
                  </div>

                  <div className="track-h-bottom" onClick={(e) => e.stopPropagation()}>
                    <input
                      type="range"
                      className="cer-slider"
                      style={{ flex: 1 }}
                      min={-60}
                      max={6}
                      step={0.5}
                      value={track.volumeDb}
                      onChange={(e) =>
                        onUpdateTrack(track.id, { volumeDb: parseFloat(e.target.value) })
                      }
                      onDoubleClick={() => onUpdateTrack(track.id, { volumeDb: 0 })}
                      title="Double-click to reset to 0.0 dB"
                      aria-label={`${track.name} volume`}
                    />
                    <span style={{ fontFamily: 'var(--font-mono)', fontSize: 9.5, color: '#5d6470', minWidth: 38, textAlign: 'right' }}>
                      {formatDb(track.volumeDb).replace(' dB', '')}
                    </span>
                    <div className="track-mini-meter">
                      <div className="track-mini-meter-fill" style={{ width: meterPct(m.peak) }} />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
          <div className="track-footer-add">
            <button
              className="btn-pill"
              style={{ flex: 1, height: 30, fontSize: 11.5 }}
              onClick={() => onAddTrack('vocal')}
            >
              <Plus size={13} />
              Add Vocal Track
            </button>
          </div>
        </div>

        {/* Scrollable Multi-Track Canvas */}
        <div
          className="timeline-scroll"
          ref={timelineScrollRef}
          onScroll={syncScroll}
          onClick={() => onSelectClip(null)}
        >
          <div className="timeline-inner" style={{ width: `${timelineWidth}px` }}>
            {/* Bar/Beat Ruler */}
            <div className="timeline-ruler" onMouseDown={handleRulerMouseDown}>
              <canvas
                ref={rulerCanvasRef}
                style={{ width: `${Math.min(8192, timelineWidth)}px`, height: '30px', display: 'block' }}
              />
              {/* Draggable Loop Region Bracket */}
              {project.loop.end > project.loop.start && (
                <div
                  className={`loop-bar ${project.loop.enabled ? '' : 'inactive'}`}
                  style={{
                    left: `${project.loop.start * pixelsPerSecond}px`,
                    width: `${(project.loop.end - project.loop.start) * pixelsPerSecond}px`,
                  }}
                  onMouseDown={(e) => startLoopDrag(e, 'move')}
                  title="Drag to move loop region"
                >
                  <div
                    className="loop-handle left"
                    onMouseDown={(e) => startLoopDrag(e, 'left')}
                  />
                  <div
                    className="loop-handle right"
                    onMouseDown={(e) => startLoopDrag(e, 'right')}
                  />
                </div>
              )}
            </div>

            {project.loop.enabled && project.loop.end > project.loop.start && (
              <div
                className="loop-region-shade"
                style={{
                  left: `${project.loop.start * pixelsPerSecond}px`,
                  width: `${(project.loop.end - project.loop.start) * pixelsPerSecond}px`,
                }}
              />
            )}

            {/* Background Gridlines */}
            <canvas
              ref={gridCanvasRef}
              style={{
                position: 'absolute',
                top: 30,
                left: 0,
                pointerEvents: 'none',
                zIndex: 0,
              }}
            />

            {/* Track Lanes */}
            {project.tracks.map((track) => {
              const isSel = track.id === selectedTrackId;
              const isLiveHere = liveRecording?.trackId === track.id;

              return (
                <div
                  key={track.id}
                  className={`timeline-lane ${isSel ? 'selected' : ''} ${track.armed ? 'armed' : ''}`}
                  onMouseDown={() => onSelectTrack(track.id)}
                >
                  {track.kind === 'instrumental' && track.clips.length === 0 && (
                    <div className="lane-empty-card" onClick={(e) => e.stopPropagation()}>
                      <div>
                        <strong style={{ fontSize: 12.5, display: 'block' }}>Import your instrumental</strong>
                        <span style={{ fontSize: 11, color: '#8c939f' }}>
                          Drop WAV, MP3, FLAC, M4A, or OGG anywhere
                        </span>
                      </div>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button
                          className="btn-ink"
                          style={{ height: 30, padding: '0 12px', fontSize: 11.5 }}
                          onClick={() => onImportAudioToTrack(track.id)}
                        >
                          <Upload size={12} />
                          Browse
                        </button>
                        <button
                          className="btn-pill"
                          style={{ height: 30, padding: '0 12px', fontSize: 11.5 }}
                          onClick={onLoadDemoBeat}
                        >
                          Demo Beat
                        </button>
                      </div>
                    </div>
                  )}

                  {track.clips.map((clip) => (
                    <WaveformClip
                      key={clip.id}
                      clip={clip}
                      buffer={buffers.get(clip.bufferId)}
                      color={track.color}
                      pixelsPerSecond={pixelsPerSecond}
                      selected={clip.id === selectedClipId}
                      onSelect={(id) => {
                        onSelectTrack(track.id);
                        onSelectClip(id);
                      }}
                      onMouseDownMove={startClipMove}
                      onMouseDownTrimLeft={(e, c) => startClipTrim(e, c, 'left')}
                      onMouseDownTrimRight={(e, c) => startClipTrim(e, c, 'right')}
                    />
                  ))}

                  {isLiveHere && liveRecording && (
                    <div
                      className="audio-clip live-recording"
                      style={{
                        left: `${liveRecording.startTime * pixelsPerSecond}px`,
                        width: `${Math.max(18, liveRecording.currentDuration * pixelsPerSecond)}px`,
                      }}
                    >
                      <div
                        className="clip-label-strip"
                        style={{ background: 'rgba(220, 38, 38, 0.14)', color: '#dc2626' }}
                      >
                        ● Recording…
                      </div>
                      <canvas ref={liveWaveCanvasRef} className="clip-wave-canvas" />
                    </div>
                  )}
                </div>
              );
            })}

            {/* Playhead */}
            <div
              className={`playhead-line ${liveRecording ? 'recording' : ''}`}
              style={{ left: `${playheadSec * pixelsPerSecond}px` }}
            >
              <div className="playhead-cap" />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
