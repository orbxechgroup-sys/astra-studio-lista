import React, { useEffect, useRef } from 'react';
import type { AudioClip } from '../types/studio';
import { getBufferPeaks } from '../audio/peakCache';

interface WaveformClipProps {
  clip: AudioClip;
  buffer: AudioBuffer | undefined;
  color: string;
  pixelsPerSecond: number;
  selected: boolean;
  onPointerDownMove: (e: React.PointerEvent, clip: AudioClip) => void;
  onPointerDownTrimLeft: (e: React.PointerEvent, clip: AudioClip) => void;
  onPointerDownTrimRight: (e: React.PointerEvent, clip: AudioClip) => void;
  onSelect: (clipId: string) => void;
  onDoubleClickOpenMelodyne?: (clipId: string) => void;
}

export const WaveformClip: React.FC<WaveformClipProps> = React.memo(
  ({
    clip,
    buffer,
    color,
    pixelsPerSecond,
    selected,
    onPointerDownMove,
    onPointerDownTrimLeft,
    onPointerDownTrimRight,
    onSelect,
    onDoubleClickOpenMelodyne,
  }) => {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const widthPx = Math.max(18, clip.duration * pixelsPerSecond);
    const leftPx = clip.startTime * pixelsPerSecond;
    const hasMelodyne = Boolean(clip.melodyne?.enabled && clip.melodyne.notes.length > 0);

    useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const drawW = Math.min(4096, Math.max(1, Math.round(widthPx)));
      const drawH = 44;
      const targetW = Math.round(drawW * dpr);
      const targetH = Math.round(drawH * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, drawW, drawH);

      const midY = drawH / 2;

      // Center hairline
      ctx.fillStyle = 'rgba(17, 19, 21, 0.08)';
      ctx.fillRect(0, midY - 0.5, drawW, 1);

      if (!buffer) return;

      // Ultra-fast cached peak mipmap lookup: O(pixels) instead of O(samples)
      const { peaks, blockSize, sampleRate } = getBufferPeaks(buffer);
      const startBlock = (clip.offset * sampleRate) / blockSize;
      const totalBlocks = (clip.duration * sampleRate) / blockSize;
      const blocksPerPx = totalBlocks / drawW;

      ctx.fillStyle = color;
      const barStep = drawW > 60 ? 2 : 1;

      for (let x = 0; x < drawW; x += barStep) {
        const b0 = Math.max(0, Math.floor(startBlock + x * blocksPerPx));
        const b1 = Math.min(peaks.length, Math.max(b0 + 1, Math.ceil(startBlock + (x + barStep) * blocksPerPx)));
        if (b0 >= peaks.length) break;

        let maxAbs = 0;
        for (let b = b0; b < b1; b++) {
          const p = peaks[b];
          if (p > maxAbs) maxAbs = p;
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
        onPointerDown={(e) => {
          e.stopPropagation();
          onSelect(clip.id);
          onPointerDownMove(e, clip);
        }}
        onDoubleClick={(e) => {
          e.stopPropagation();
          onDoubleClickOpenMelodyne?.(clip.id);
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
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{clip.name}</span>
          {hasMelodyne && <span className="clip-melodyne-dot" title="Melodyne edits active">MEL</span>}
        </div>
        <canvas ref={canvasRef} className="clip-wave-canvas" />
        <div
          className="clip-trim-edge left"
          title="Trim clip start"
          onPointerDown={(e) => {
            e.stopPropagation();
            onSelect(clip.id);
            onPointerDownTrimLeft(e, clip);
          }}
        />
        <div
          className="clip-trim-edge right"
          title="Trim clip end"
          onPointerDown={(e) => {
            e.stopPropagation();
            onSelect(clip.id);
            onPointerDownTrimRight(e, clip);
          }}
        />
      </div>
    );
  }
);

WaveformClip.displayName = 'WaveformClip';
