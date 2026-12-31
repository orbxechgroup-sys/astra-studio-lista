import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Copy,
  Disc3,
  Headphones,
  Music2,
  PanelLeftClose,
  PanelLeftOpen,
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
} from '../types/studio';
import type { LiveRecordingState } from '../audio/audioEngine';
import { WaveformClip } from './WaveformClip';
import { formatDb, snapTimeToGrid } from '../audio/pitchMath';

interface TimelineViewProps {
  project: StudioProject;
  buffers: Map<string, AudioBuffer>;
  selectedTrackId: string | null;
  selectedClipId: string | null;
  pixelsPerSecond: number;
  liveRecording: LiveRecordingState | null;
  subscribePlayhead: (cb: (sec: number) => void) => () => void;
  registerTrackMeterEl: (trackId: string, el: HTMLDivElement | null) => void;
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
  onOpenMelodyneForClip: (clipId: string) => void;
  onImportAudioToTrack: (trackId: string) => void;
  onLoadDemoBeat: () => void;
}

export const TimelineView: React.FC<TimelineViewProps> = ({
  project,
  buffers,
  selectedTrackId,
  selectedClipId,
  pixelsPerSecond,
  liveRecording,
  subscribePlayhead,
  registerTrackMeterEl,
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
  onOpenMelodyneForClip,
  onImportAudioToTrack,
  onLoadDemoBeat,
}) => {
  const rulerCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const gridCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const liveWaveCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const headerScrollRef = useRef<HTMLDivElement | null>(null);
  const timelineScrollRef = useRef<HTMLDivElement | null>(null);
  const playheadLineRef = useRef<HTMLDivElement | null>(null);
  const [compactHeaders, setCompactHeaders] = useState(
    () => typeof window !== 'undefined' && window.innerWidth <= 680
  );

  // Two-finger pinch zoom state for tablet/mobile
  const pinchDistRef = useRef<number | null>(null);
  const pinchStartPxRef = useRef<number>(pixelsPerSecond);

  const maxClipEnd = project.tracks.reduce((acc, t) => {
    const tMax = t.clips.reduce((cAcc, c) => Math.max(cAcc, c.startTime + c.duration), 0);
    return Math.max(acc, tMax);
  }, 0);
  const totalSeconds = Math.max(
    60,
    maxClipEnd + 24,
    liveRecording ? liveRecording.startTime + liveRecording.currentDuration + 20 : 0
  );
  const timelineWidth = Math.ceil(totalSeconds * pixelsPerSecond);
  const lanesHeight = project.tracks.length * 76;

  // GPU-composited imperative playhead line — ZERO React re-renders during playback!
  useEffect(() => {
    return subscribePlayhead((sec) => {
      if (playheadLineRef.current) {
        playheadLineRef.current.style.transform = `translate3d(${sec * pixelsPerSecond}px, 0, 0)`;
      }
    });
  }, [subscribePlayhead, pixelsPerSecond]);

  // Draw crisp bar/beat ruler
  useEffect(() => {
    const canvas = rulerCanvasRef.current;
    if (!canvas) return;
    const drawW = Math.min(8192, timelineWidth);
    const h = 30;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const tw = Math.round(drawW * dpr);
    const th = Math.round(h * dpr);
    if (canvas.width !== tw || canvas.height !== th) {
      canvas.width = tw;
      canvas.height = th;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, drawW, h);

    const beatSec = 60 / project.bpm;
    const num = project.timeSignatureNumerator || 4;
    const totalBeats = Math.ceil(drawW / pixelsPerSecond / beatSec);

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
    if (canvas.width !== drawW || canvas.height !== h) {
      canvas.width = drawW;
      canvas.height = h;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, drawW, h);
    const beatSec = 60 / project.bpm;
    const num = project.timeSignatureNumerator || 4;
    const totalBeats = Math.ceil(drawW / pixelsPerSecond / beatSec);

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
    const w = Math.max(12, Math.min(4096, Math.round(liveRecording.currentDuration * pixelsPerSecond)));
    const h = 54;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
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

  const handleRulerPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    const rect = target.getBoundingClientRect();
    const setFromClientX = (clientX: number) => {
      const rawSec = Math.max(0, (clientX - rect.left) / pixelsPerSecond);
      const sec = project.snapEnabled ? snapTimeToGrid(rawSec, project.bpm, 4) : rawSec;
      onSeek(sec);
    };
    setFromClientX(e.clientX);
    const onMove = (ev: PointerEvent) => setFromClientX(ev.clientX);
    const onUp = () => {
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', onUp);
      target.removeEventListener('pointercancel', onUp);
    };
    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', onUp);
    target.addEventListener('pointercancel', onUp);
  };

  const startClipMove = (e: React.PointerEvent, clip: AudioClip) => {
    const startX = e.clientX;
    const origStart = clip.startTime;
    const target = e.currentTarget as HTMLElement;
    let rafId = 0;
    let pendingStart = origStart;

    try {
      target.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }

    const onMove = (ev: PointerEvent) => {
      const deltaSec = (ev.clientX - startX) / pixelsPerSecond;
      const raw = Math.max(0, origStart + deltaSec);
      pendingStart = project.snapEnabled && !ev.shiftKey ? snapTimeToGrid(raw, project.bpm, 4) : raw;
      if (!rafId) {
        rafId = requestAnimationFrame(() => {
          rafId = 0;
          onUpdateClip(clip.id, { startTime: pendingStart });
        });
      }
    };
    const onUp = () => {
      if (rafId) cancelAnimationFrame(rafId);
      onUpdateClip(clip.id, { startTime: pendingStart });
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', onUp);
      target.removeEventListener('pointercancel', onUp);
    };
    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', onUp);
    target.addEventListener('pointercancel', onUp);
  };

  const startClipTrim = (e: React.PointerEvent, clip: AudioClip, side: 'left' | 'right') => {
    const startX = e.clientX;
    const origStart = clip.startTime;
    const origOffset = clip.offset;
    const origDur = clip.duration;
    const maxSrc = clip.sourceDuration;
    const target = e.currentTarget as HTMLElement;

    try {
      target.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }

    const onMove = (ev: PointerEvent) => {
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
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', onUp);
      target.removeEventListener('pointercancel', onUp);
    };
    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', onUp);
    target.addEventListener('pointercancel', onUp);
  };

  const startLoopDrag = (e: React.PointerEvent, mode: 'move' | 'left' | 'right') => {
    e.stopPropagation();
    const target = e.currentTarget as HTMLElement;
    try {
      target.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    const startX = e.clientX;
    const origStart = project.loop.start;
    const origEnd = project.loop.end;
    const len = origEnd - origStart;

    const onMove = (ev: PointerEvent) => {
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
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', onUp);
      target.removeEventListener('pointercancel', onUp);
    };
    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', onUp);
    target.addEventListener('pointercancel', onUp);
  };

  const syncScroll = () => {
    if (headerScrollRef.current && timelineScrollRef.current) {
      headerScrollRef.current.scrollTop = timelineScrollRef.current.scrollTop;
    }
  };

  // Pinch-to-zoom handler on touch screens
  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 2) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      pinchDistRef.current = Math.hypot(dx, dy);
      pinchStartPxRef.current = pixelsPerSecond;
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (e.touches.length === 2 && pinchDistRef.current) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.hypot(dx, dy);
      const scale = dist / Math.max(10, pinchDistRef.current);
      const next = Math.max(18, Math.min(260, pinchStartPxRef.current * scale));
      onZoomChange(next);
    }
  };

  const handleTouchEnd = () => {
    pinchDistRef.current = null;
  };

  return (
    <div className="timeline-card">
      {/* Compact Timeline Toolbar */}
      <div className="timeline-card-bar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            className="circle-icon-btn sm"
            style={{ width: 26, height: 26, minWidth: 26 }}
            onClick={() => setCompactHeaders((c) => !c)}
            title={compactHeaders ? 'Expand track headers' : 'Compact track headers'}
            aria-label={compactHeaders ? 'Expand track headers' : 'Compact track headers'}
          >
            {compactHeaders ? <PanelLeftOpen size={12} /> : <PanelLeftClose size={12} />}
          </button>
          <button
            className="btn-pill"
            style={{ height: 28, padding: '0 10px', fontSize: 11 }}
            onClick={() => onAddTrack('vocal')}
          >
            <Plus size={13} />
            Vocal
          </button>
          <button
            className="btn-pill"
            style={{ height: 28, padding: '0 10px', fontSize: 11 }}
            onClick={() => onAddTrack('instrumental')}
          >
            <Disc3 size={12} />
            Beat
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span className="hide-sm" style={{ fontFamily: 'var(--font-mono)', fontSize: 10.5, color: '#8c939f' }}>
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
        <div className={`track-headers-col ${compactHeaders ? 'compact' : ''}`}>
          <div className="ruler-corner">
            <span>{compactHeaders ? `(${project.tracks.length})` : `Tracks (${project.tracks.length})`}</span>
            {!compactHeaders && <span>Vol</span>}
          </div>
          <div className="headers-scroll" ref={headerScrollRef}>
            {project.tracks.map((track, idx) => {
              const isSel = track.id === selectedTrackId;

              return (
                <div
                  key={track.id}
                  className={`track-header-row ${isSel ? 'selected' : ''} ${compactHeaders ? 'compact' : ''}`}
                  style={{ '--track-color': track.color } as React.CSSProperties}
                  onClick={() => onSelectTrack(track.id)}
                >
                  <div className="track-h-top">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0, flex: 1 }}>
                      <span className="track-dot-badge" style={{ background: track.color }}>
                        {idx + 1}
                      </span>
                      {!compactHeaders && (
                        <input
                          className="track-name-edit"
                          value={track.name}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => onUpdateTrack(track.id, { name: e.target.value })}
                          aria-label="Track name"
                        />
                      )}
                    </div>
                    {!compactHeaders && (
                      <div className="track-reorder-btns">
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
                    )}
                    {compactHeaders && (
                      <button
                        className={`mini-chip ${track.muted ? 'mute-on' : ''}`}
                        style={{ minWidth: 20, height: 20, padding: '0 4px', fontSize: 9 }}
                        onClick={(e) => {
                          e.stopPropagation();
                          onUpdateTrack(track.id, { muted: !track.muted });
                        }}
                        title="Mute"
                      >
                        M
                      </button>
                    )}
                  </div>

                  {!compactHeaders ? (
                    <>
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
                            {track.clips.length > 0 && (
                              <button
                                className="mini-chip"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onOpenMelodyneForClip(track.clips[0].id);
                                }}
                                title="Open Melodyne note editor"
                              >
                                <Music2 size={10} />
                              </button>
                            )}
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
                        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 9.5, color: '#5d6470', minWidth: 34, textAlign: 'right' }}>
                          {formatDb(track.volumeDb).replace(' dB', '')}
                        </span>
                        <div className="track-mini-meter">
                          <div
                            className="track-mini-meter-fill"
                            ref={(el) => registerTrackMeterEl(track.id, el)}
                          />
                        </div>
                      </div>
                    </>
                  ) : (
                    <div className="track-h-actions" style={{ justifyContent: 'space-between' }}>
                      {track.kind === 'vocal' ? (
                        <button
                          className={`mini-chip ${track.armed ? 'arm-on' : ''}`}
                          style={{ minWidth: 20, height: 20, padding: '0 4px', fontSize: 9 }}
                          onClick={(e) => {
                            e.stopPropagation();
                            onUpdateTrack(track.id, { armed: !track.armed });
                          }}
                        >
                          R
                        </button>
                      ) : (
                        <button
                          className="mini-chip"
                          style={{ minWidth: 20, height: 20, padding: '0 4px' }}
                          onClick={(e) => {
                            e.stopPropagation();
                            onImportAudioToTrack(track.id);
                          }}
                        >
                          <Upload size={10} />
                        </button>
                      )}
                      <button
                        className={`mini-chip ${track.solo ? 'solo-on' : ''}`}
                        style={{ minWidth: 20, height: 20, padding: '0 4px', fontSize: 9 }}
                        onClick={(e) => {
                          e.stopPropagation();
                          onUpdateTrack(track.id, { solo: !track.solo });
                        }}
                      >
                        S
                      </button>
                      <div className="track-mini-meter" style={{ width: 24, display: 'none' }}>
                        <div ref={(el) => registerTrackMeterEl(track.id, el)} />
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          {!compactHeaders && (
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
          )}
        </div>

        {/* Scrollable Multi-Track Canvas */}
        <div
          className="timeline-scroll"
          ref={timelineScrollRef}
          onScroll={syncScroll}
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
          onClick={() => onSelectClip(null)}
        >
          <div className="timeline-inner" style={{ width: `${timelineWidth}px` }}>
            {/* Bar/Beat Ruler */}
            <div className="timeline-ruler" onPointerDown={handleRulerPointerDown}>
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
                  onPointerDown={(e) => startLoopDrag(e, 'move')}
                  title="Drag to move loop region"
                >
                  <div
                    className="loop-handle left"
                    onPointerDown={(e) => startLoopDrag(e, 'left')}
                  />
                  <div
                    className="loop-handle right"
                    onPointerDown={(e) => startLoopDrag(e, 'right')}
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
                  onPointerDown={() => onSelectTrack(track.id)}
                >
                  {track.kind === 'instrumental' && track.clips.length === 0 && (
                    <div className="lane-empty-card" onClick={(e) => e.stopPropagation()}>
                      <div className="lane-empty-text">
                        <strong style={{ fontSize: 12.5, display: 'block' }}>Import instrumental</strong>
                        <span className="hide-sm" style={{ fontSize: 11, color: '#8c939f' }}>
                          WAV, MP3, FLAC, M4A, or OGG
                        </span>
                      </div>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button
                          className="btn-ink"
                          style={{ height: 30, padding: '0 10px', fontSize: 11 }}
                          onClick={() => onImportAudioToTrack(track.id)}
                        >
                          <Upload size={12} />
                          Browse
                        </button>
                        <button
                          className="btn-pill"
                          style={{ height: 30, padding: '0 10px', fontSize: 11 }}
                          onClick={onLoadDemoBeat}
                        >
                          Demo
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
                      onPointerDownMove={startClipMove}
                      onPointerDownTrimLeft={(e, c) => startClipTrim(e, c, 'left')}
                      onPointerDownTrimRight={(e, c) => startClipTrim(e, c, 'right')}
                      onDoubleClickOpenMelodyne={track.kind === 'vocal' ? onOpenMelodyneForClip : undefined}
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

            {/* GPU-composited Playhead Line */}
            <div
              ref={playheadLineRef}
              className={`playhead-line ${liveRecording ? 'recording' : ''}`}
              style={{ left: 0, transform: 'translate3d(0px, 0, 0)', willChange: 'transform' }}
            >
              <div className="playhead-cap" />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
