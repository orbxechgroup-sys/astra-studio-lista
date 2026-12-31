import React, { useEffect, useRef } from 'react';
import {
  Copy,
  Disc3,
  Mic,
  Music2,
  Paperclip,
  Pause,
  Pencil,
  Play,
  Scissors,
  Square,
  Trash2,
} from 'lucide-react';
import type { AudioClip, StudioTrack } from '../types/studio';
import { formatTimeMs, gainToDb } from '../audio/pitchMath';
import { getBufferPeaks } from '../audio/peakCache';

interface ClipInspectorCardProps {
  track: StudioTrack | null;
  clip: AudioClip | null;
  buffer: AudioBuffer | undefined;
  isPlaying: boolean;
  isRecording: boolean;
  onRenameClip: (clipId: string, name: string) => void;
  onUpdateClip: (clipId: string, patch: Partial<AudioClip>) => void;
  onDeleteClip: (clipId: string) => void;
  onDuplicateClip: (clipId: string) => void;
  onSplitClip: () => void;
  onOpenMelodyne?: (clipId: string) => void;
  onTriggerRecord: () => void;
  onTriggerChooseFile: (trackId: string) => void;
  onTriggerPlayPause: () => void;
  onLoadDemoBeat: () => void;
}

export const ClipInspectorCard: React.FC<ClipInspectorCardProps> = ({
  track,
  clip,
  buffer,
  isPlaying,
  isRecording,
  onRenameClip,
  onUpdateClip,
  onDeleteClip,
  onDuplicateClip,
  onSplitClip,
  onOpenMelodyne,
  onTriggerRecord,
  onTriggerChooseFile,
  onTriggerPlayPause,
  onLoadDemoBeat,
}) => {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const sourceDur = clip?.sourceDuration ?? buffer?.duration ?? 1;
  const trimStartPct = clip ? (clip.offset / Math.max(0.01, sourceDur)) * 100 : 0;
  const trimEndPct = clip
    ? ((clip.offset + clip.duration) / Math.max(0.01, sourceDur)) * 100
    : 100;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(100, Math.round(rect.width || 600));
    const h = Math.max(40, Math.round(rect.height || 76));
    const tw = Math.round(w * dpr);
    const th = Math.round(h * dpr);
    if (canvas.width !== tw || canvas.height !== th) {
      canvas.width = tw;
      canvas.height = th;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const midY = h / 2;
    ctx.strokeStyle = 'rgba(17, 19, 21, 0.08)';
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(w, midY);
    ctx.stroke();

    if (!buffer || !clip) return;

    // Fast mipmap waveform rendering
    const { peaks } = getBufferPeaks(buffer);
    const totalBlocks = peaks.length;
    const barGap = 3;
    const barCount = Math.floor(w / barGap);
    const blocksPerBar = Math.max(0.01, totalBlocks / barCount);

    for (let i = 0; i < barCount; i++) {
      const x = i * barGap;
      const pct = (x / w) * 100;
      const inRange = pct >= trimStartPct && pct <= trimEndPct;

      const b0 = Math.floor(i * blocksPerBar);
      const b1 = Math.min(totalBlocks, Math.max(b0 + 1, Math.ceil((i + 1) * blocksPerBar)));
      let peak = 0;
      for (let b = b0; b < b1; b++) {
        if (peaks[b] > peak) peak = peaks[b];
      }

      const barH = Math.max(3, Math.min(1, peak * clip.gain) * (h - 14));
      ctx.fillStyle = inRange ? '#ea582b' : 'rgba(17, 19, 21, 0.2)';
      ctx.beginPath();
      ctx.roundRect(x, midY - barH / 2, 1.8, barH, 1);
      ctx.fill();
    }
  }, [buffer, clip, trimStartPct, trimEndPct]);

  const startDragPin = (side: 'left' | 'right', e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (!clip || !stageRef.current) return;
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);

    const stageRect = stageRef.current.getBoundingClientRect();
    const origOffset = clip.offset;
    const origDur = clip.duration;
    const origStart = clip.startTime;

    const onMove = (ev: PointerEvent) => {
      const pct = Math.max(0, Math.min(1, (ev.clientX - stageRect.left) / stageRect.width));
      const sec = pct * sourceDur;
      if (side === 'left') {
        const maxOffset = origOffset + origDur - 0.1;
        const newOffset = Math.max(0, Math.min(maxOffset, sec));
        const delta = newOffset - origOffset;
        onUpdateClip(clip.id, {
          offset: newOffset,
          startTime: Math.max(0, origStart + delta),
          duration: Math.max(0.1, origDur - delta),
        });
      } else {
        const minEnd = origOffset + 0.1;
        const newEnd = Math.min(sourceDur, Math.max(minEnd, sec));
        onUpdateClip(clip.id, {
          duration: Math.max(0.1, newEnd - origOffset),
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

  return (
    <div className="inspector-card">
      <div className="inspector-top">
        <div className="inspector-title-group">
          <span className="inspector-eyebrow">
            {track ? `${track.kind === 'instrumental' ? 'Instrumental Track' : 'Vocal Track'} · ${track.name}` : 'Clip Inspector'}
            {clip ? ` · ${formatTimeMs(clip.duration)} (${Math.round((buffer?.sampleRate ?? 48000) / 1000)} kHz)` : ''}
          </span>
          <div className="inspector-name-row">
            {clip ? (
              <>
                <input
                  className="inspector-name-input"
                  value={clip.name}
                  onChange={(e) => onRenameClip(clip.id, e.target.value)}
                  aria-label="Clip name"
                />
                <Pencil size={13} color="#8c939f" />
              </>
            ) : (
              <strong style={{ fontSize: 14.5 }}>
                {track ? 'No clip selected — Record or import audio' : 'Select a track to begin'}
              </strong>
            )}
          </div>
        </div>

        <div className="inspector-clip-actions">
          {clip && track?.kind === 'vocal' && onOpenMelodyne && (
            <button
              className="btn-pill coral-soft"
              onClick={() => onOpenMelodyne(clip.id)}
              title="Open clip in Melodyne pitch editor"
            >
              <Music2 size={13} />
              Melodyne
            </button>
          )}
          {clip && (
            <>
              <button className="btn-pill" onClick={onSplitClip} title="Split selected clip at playhead (S)">
                <Scissors size={13} />
                <span className="hide-xs">Split</span>
              </button>
              <button className="btn-pill" onClick={() => onDuplicateClip(clip.id)} title="Duplicate clip">
                <Copy size={13} />
                <span className="hide-xs">Copy</span>
              </button>
              <button className="btn-pill danger" onClick={() => onDeleteClip(clip.id)} title="Delete clip">
                <Trash2 size={13} />
                <span className="hide-xs">Delete</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Waveform Trimmer Stage */}
      <div ref={stageRef} className="inspector-wave-stage">
        {clip ? (
          <>
            <canvas ref={canvasRef} className="inspector-wave-canvas" />
            <div
              className="trim-pin"
              style={{ left: `${trimStartPct}%` }}
              title="Drag to trim start"
              onPointerDown={(e) => startDragPin('left', e)}
            />
            <div
              className="trim-pin"
              style={{ left: `${trimEndPct}%` }}
              title="Drag to trim end"
              onPointerDown={(e) => startDragPin('right', e)}
            />
          </>
        ) : (
          <div className="inspector-empty-hint">
            <span>Drop audio anywhere, load the demo beat, or tap Record.</span>
          </div>
        )}
      </div>

      {/* Action Pills & Clip Gain/Fade Controls */}
      <div className="inspector-bottom">
        <div className="inspector-primary-btns">
          <button
            className={isRecording ? 'btn-coral' : 'btn-pill'}
            onClick={onTriggerRecord}
          >
            {isRecording ? <Square size={12} fill="currentColor" /> : <Mic size={13} />}
            {isRecording ? 'Stop' : 'Record'}
          </button>

          <button
            className="btn-pill"
            onClick={() => track && onTriggerChooseFile(track.id)}
            disabled={!track}
          >
            <Paperclip size={13} />
            Import
          </button>

          <button className="btn-pill" onClick={onLoadDemoBeat}>
            <Disc3 size={13} />
            Demo Beat
          </button>
        </div>

        <div className="inspector-sliders">
          {clip && (
            <>
              <div className="compact-param">
                <span>Gain</span>
                <input
                  type="range"
                  className="cer-slider coral"
                  min={0.1}
                  max={2.5}
                  step={0.02}
                  value={clip.gain}
                  onChange={(e) => onUpdateClip(clip.id, { gain: parseFloat(e.target.value) })}
                />
                <span style={{ fontFamily: 'var(--font-mono)', minWidth: 42 }}>
                  {gainToDb(clip.gain) >= 0 ? '+' : ''}
                  {gainToDb(clip.gain).toFixed(1)}dB
                </span>
              </div>
              <div className="compact-param hide-sm">
                <span>In</span>
                <input
                  type="range"
                  className="cer-slider"
                  min={0}
                  max={Math.min(4, clip.duration * 0.45)}
                  step={0.01}
                  value={clip.fadeIn}
                  onChange={(e) => onUpdateClip(clip.id, { fadeIn: parseFloat(e.target.value) })}
                />
                <span style={{ fontFamily: 'var(--font-mono)', minWidth: 32 }}>
                  {clip.fadeIn.toFixed(1)}s
                </span>
              </div>
              <div className="compact-param hide-sm">
                <span>Out</span>
                <input
                  type="range"
                  className="cer-slider"
                  min={0}
                  max={Math.min(4, clip.duration * 0.45)}
                  step={0.01}
                  value={clip.fadeOut}
                  onChange={(e) => onUpdateClip(clip.id, { fadeOut: parseFloat(e.target.value) })}
                />
                <span style={{ fontFamily: 'var(--font-mono)', minWidth: 32 }}>
                  {clip.fadeOut.toFixed(1)}s
                </span>
              </div>
            </>
          )}

          <button
            className="circle-icon-btn coral"
            onClick={onTriggerPlayPause}
            title={isPlaying ? 'Pause (Space)' : 'Play (Space)'}
          >
            {isPlaying ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" style={{ marginLeft: 2 }} />}
          </button>
        </div>
      </div>
    </div>
  );
};
