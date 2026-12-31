import React, { useEffect, useRef } from 'react';
import type { AudioClip } from '../types/studio';

interface WaveformClipProps {
  clip: AudioClip;
  buffer: AudioBuffer | undefined;
  color: string;
  pixelsPerSecond: number;
  selected: boolean;
  onMouseDownMove: (e: React.MouseEvent, clip: AudioClip) => void;
  onMouseDownTrimLeft: (e: React.MouseEvent, clip: AudioClip) => void;
  onMouseDownTrimRight: (e: React.MouseEvent, clip: AudioClip) => void;
  onSelect: (clipId: string) => void;
}

export const WaveformClip: React.FC<WaveformClipProps> = React.memo(
  ({
    clip,
    buffer,
    color,
    pixelsPerSecond,
    selected,
    onMouseDownMove,
    onMouseDownTrimLeft,
    onMouseDownTrimRight,
    onSelect,
  }) => {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const widthPx = Math.max(18, clip.duration * pixelsPerSecond);
    const leftPx = clip.startTime * pixelsPerSecond;

    useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const drawW = Math.min(4096, Math.max(1, Math.round(widthPx)));
      const drawH = 44;
      canvas.width = Math.round(drawW * dpr);
      canvas.height = Math.round(drawH * dpr);
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, drawW, drawH);

      const midY = drawH / 2;

      // Center hairline
      ctx.fillStyle = 'rgba(17, 19, 21, 0.08)';
      ctx.fillRect(0, midY - 0.5, drawW, 1);

      if (!buffer) return;

      const ch0 = buffer.getChannelData(0);
      const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : null;
      const sr = buffer.sampleRate;
      const startSample = Math.floor(clip.offset * sr);
      const totalSamples = Math.floor(clip.duration * sr);
      const samplesPerPx = Math.max(1, totalSamples / drawW);

      ctx.fillStyle = color;
      const barStep = drawW > 60 ? 2 : 1;

      for (let x = 0; x < drawW; x += barStep) {
        const s0 = startSample + Math.floor(x * samplesPerPx);
        const s1 = Math.min(ch0.length, s0 + Math.max(1, Math.ceil(samplesPerPx * barStep)));
        if (s0 >= ch0.length) break;

        let maxAbs = 0;
        const step = Math.max(1, Math.floor((s1 - s0) / 14));
        for (let i = s0; i < s1; i += step) {
          let v = ch0[i];
          if (ch1) v = 0.5 * (v + ch1[i]);
          const a = Math.abs(v);
          if (a > maxAbs) maxAbs = a;
        }
        const amp = Math.min(1, maxAbs * clip.gain) * (midY - 4);
        const h = Math.max(2, amp * 2);
        ctx.fillRect(x, midY - h / 2, barStep === 2 ? 1.4 : 1, h);
      }

      // Fade envelopes
      ctx.fillStyle = 'rgba(17, 19, 21, 0.07)';
      if (clip.fadeIn > 0.01) {
        const fiW = Math.min(drawW * 0.45, clip.fadeIn * pixelsPerSecond);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(fiW, 0);
        ctx.lineTo(0, drawH);
        ctx.closePath();
        ctx.fill();
      }
      if (clip.fadeOut > 0.01) {
        const foW = Math.min(drawW * 0.45, clip.fadeOut * pixelsPerSecond);
        ctx.beginPath();
        ctx.moveTo(drawW, 0);
        ctx.lineTo(drawW - foW, 0);
        ctx.lineTo(drawW, drawH);
        ctx.closePath();
        ctx.fill();
      }
    }, [buffer, clip.offset, clip.duration, clip.fadeIn, clip.fadeOut, clip.gain, color, widthPx, pixelsPerSecond]);

    return (
      <div
        className={`audio-clip ${selected ? 'selected' : ''}`}
        style={{
          left: `${leftPx}px`,
          width: `${widthPx}px`,
          borderColor: selected ? '#111315' : `${color}55`,
        }}
        onMouseDown={(e) => {
          e.stopPropagation();
          onSelect(clip.id);
          onMouseDownMove(e, clip);
        }}
      >
        <div
          className="clip-label-strip"
          style={{
            backgroundColor: `${color}18`,
            color: '#111315',
            borderBottom: `1px solid ${color}25`,
          }}
        >
          <span>{clip.name}</span>
        </div>
        <canvas ref={canvasRef} className="clip-wave-canvas" />
        <div
          className="clip-trim-edge left"
          title="Trim clip start"
          onMouseDown={(e) => {
            e.stopPropagation();
            onSelect(clip.id);
            onMouseDownTrimLeft(e, clip);
          }}
        />
        <div
          className="clip-trim-edge right"
          title="Trim clip end"
          onMouseDown={(e) => {
            e.stopPropagation();
            onSelect(clip.id);
            onMouseDownTrimRight(e, clip);
          }}
        />
      </div>
    );
  }
);

WaveformClip.displayName = 'WaveformClip';
