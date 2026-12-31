import React, { useEffect, useRef } from 'react';
import {
  Copy,
  Disc3,
  Mic,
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
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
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

    const ch0 = buffer.getChannelData(0);
    const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : null;
    const total = ch0.length;
    const barGap = 3;
    const barCount = Math.floor(w / barGap);
    const samplesPerBar = Math.max(1, total / barCount);

    for (let i = 0; i < barCount; i++) {
      const x = i * barGap;
      const pct = (x / w) * 100;
      const inRange = pct >= trimStartPct && pct <= trimEndPct;

      const s0 = Math.floor(i * samplesPerBar);
      const s1 = Math.min(total, s0 + Math.ceil(samplesPerBar));
      let peak = 0;
      const step = Math.max(1, Math.floor((s1 - s0) / 16));
      for (let s = s0; s < s1; s += step) {
        let v = ch0[s];
        if (ch1) v = 0.5 * (v + ch1[s]);
        const a = Math.abs(v);
        if (a > peak) peak = a;
      }

      const barH = Math.max(3, Math.min(1, peak * clip.gain) * (h - 14));
      ctx.fillStyle = inRange ? '#ea582b' : 'rgba(17, 19, 21, 0.2)';
      ctx.beginPath();
      ctx.roundRect(x, midY - barH / 2, 1.8, barH, 1);
      ctx.fill();
    }
  }, [buffer, clip, trimStartPct, trimEndPct]);

  const startDragPin = (side: 'left' | 'right', e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!clip || !stageRef.current) return;
    const stageRect = stageRef.current.getBoundingClientRect();
    const origOffset = clip.offset;
    const origDur = clip.duration;
    const origStart = clip.startTime;

    const onMove = (ev: MouseEvent) => {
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
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  return (
    <div className="inspector-card">
      <div className="inspector-top">
        <div className="inspector-title-group">
          <span className="inspector-eyebrow">
            {track ? `${track.kind === 'instrumental' ? 'Instrumental Track' : 'Vocal Track'} · ${track.name}` : 'Clip Inspector'}
            {clip ? ` · ${formatTimeMs(clip.duration)} (${buffer?.sampleRate ?? 48000} Hz)` : ''}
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
              <strong style={{ fontSize: 15 }}>
                {track ? 'No clip selected — Record or import audio' : 'Select a track to begin'}
              </strong>
            )}
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          {clip && (
            <>
              <button className="btn-pill" onClick={onSplitClip} title="Split selected clip at playhead (S)">
                <Scissors size={13} />
                Split
              </button>
              <button className="btn-pill" onClick={() => onDuplicateClip(clip.id)} title="Duplicate clip">
                <Copy size={13} />
                Duplicate
              </button>
              <button className="btn-pill danger" onClick={() => onDeleteClip(clip.id)} title="Delete clip">
                <Trash2 size={13} />
                Delete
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
              onMouseDown={(e) => startDragPin('left', e)}
            />
            <div
              className="trim-pin"
              style={{ left: `${trimEndPct}%` }}
              title="Drag to trim end"
              onMouseDown={(e) => startDragPin('right', e)}
            />
          </>
        ) : (
          <div
            style={{
              height: '100%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 12,
              color: '#8c939f',
              fontSize: 12,
            }}
          >
            <span>Drop an instrumental file anywhere on the window, load the demo beat, or press Record.</span>
          </div>
        )}
      </div>

      {/* Action Pills & Clip Gain/Fade Controls */}
      <div className="inspector-bottom">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <button
            className={isRecording ? 'btn-coral' : 'btn-pill'}
            onClick={onTriggerRecord}
          >
            {isRecording ? <Square size={12} fill="currentColor" /> : <Mic size={13} />}
            {isRecording ? 'Stop Recording' : 'Record'}
          </button>

          <button
            className="btn-pill"
            onClick={() => track && onTriggerChooseFile(track.id)}
            disabled={!track}
          >
            <Paperclip size={13} />
            Choose File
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
              <div className="compact-param">
                <span>Fade In</span>
                <input
                  type="range"
                  className="cer-slider"
                  min={0}
                  max={Math.min(4, clip.duration * 0.45)}
                  step={0.01}
                  value={clip.fadeIn}
                  onChange={(e) => onUpdateClip(clip.id, { fadeIn: parseFloat(e.target.value) })}
                />
                <span style={{ fontFamily: 'var(--font-mono)', minWidth: 34 }}>
                  {clip.fadeIn.toFixed(2)}s
                </span>
              </div>
              <div className="compact-param">
                <span>Fade Out</span>
                <input
                  type="range"
                  className="cer-slider"
                  min={0}
                  max={Math.min(4, clip.duration * 0.45)}
                  step={0.01}
                  value={clip.fadeOut}
                  onChange={(e) => onUpdateClip(clip.id, { fadeOut: parseFloat(e.target.value) })}
                />
                <span style={{ fontFamily: 'var(--font-mono)', minWidth: 34 }}>
                  {clip.fadeOut.toFixed(2)}s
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
