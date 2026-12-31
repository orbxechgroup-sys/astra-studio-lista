import React, { useEffect, useRef } from 'react';
import { Power, Sparkles } from 'lucide-react';
import type { AutoTuneSettings, PitchTelemetry, ScaleId, StudioTrack } from '../types/studio';
import {
  NOTE_NAMES,
  SCALE_DEFINITIONS,
  buildScaleMask,
  midiToNoteInfo,
} from '../audio/pitchMath';

interface AutoTuneWheelViewProps {
  track: StudioTrack | null;
  vocalTracks: StudioTrack[];
  telemetry: PitchTelemetry | null;
  onSelectTrack: (trackId: string) => void;
  onUpdateAutoTune: (trackId: string, patch: Partial<AutoTuneSettings>) => void;
  onApplyKeyToAll: (keyRoot: number, scale: ScaleId, enabledNotes: boolean[]) => void;
}

// Start wheel at A on top (12 o'clock) just like Image 1 right screen!
const WHEEL_ORDER = [9, 10, 11, 0, 1, 2, 3, 4, 5, 6, 7, 8];

export const AutoTuneWheelView: React.FC<AutoTuneWheelViewProps> = ({
  track,
  vocalTracks,
  telemetry,
  onSelectTrack,
  onUpdateAutoTune,
  onApplyKeyToAll,
}) => {
  const traceCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const historyRef = useRef<Array<{ raw: number; target: number; voiced: boolean }>>([]);

  const activeVocal = track?.kind === 'vocal' ? track : vocalTracks[0] ?? null;
  const at = activeVocal?.autoTune;

  useEffect(() => {
    if (!telemetry) return;
    historyRef.current.push({
      raw: telemetry.detectedMidi,
      target: telemetry.targetMidi,
      voiced: telemetry.voiced,
    });
    if (historyRef.current.length > 140) {
      historyRef.current.shift();
    }
  }, [telemetry]);

  useEffect(() => {
    let raf = 0;
    const render = () => {
      const canvas = traceCanvasRef.current;
      if (canvas) {
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const w = Math.max(120, Math.round(canvas.clientWidth || 320));
        const h = Math.max(80, Math.round(canvas.clientHeight || 120));
        if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
          canvas.width = Math.round(w * dpr);
          canvas.height = Math.round(h * dpr);
        }
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, w, h);

          const hist = historyRef.current;
          const midBase =
            hist.length > 0 && hist[hist.length - 1].voiced
              ? Math.round(hist[hist.length - 1].target)
              : 60;
          const minMidi = midBase - 7;
          const maxMidi = midBase + 7;
          const toY = (m: number) => h - ((m - minMidi) / (maxMidi - minMidi)) * h;

          // Subtle horizontal semitone lanes
          for (let m = minMidi; m <= maxMidi; m++) {
            const pc = ((m % 12) + 12) % 12;
            const inScale = at?.enabledNotes[pc];
            const y = toY(m);
            ctx.strokeStyle = inScale ? 'rgba(17, 19, 21, 0.08)' : 'rgba(17, 19, 21, 0.03)';
            ctx.beginPath();
            ctx.moveTo(0, y);
            ctx.lineTo(w, y);
            ctx.stroke();
          }

          if (hist.length > 1) {
            // Raw pitch trace
            ctx.strokeStyle = 'rgba(17, 19, 21, 0.35)';
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            let started = false;
            hist.forEach((p, idx) => {
              const x = (idx / Math.max(1, hist.length - 1)) * w;
              if (!p.voiced || p.raw < minMidi - 2 || p.raw > maxMidi + 2) {
                started = false;
                return;
              }
              if (!started) {
                ctx.moveTo(x, toY(p.raw));
                started = true;
              } else {
                ctx.lineTo(x, toY(p.raw));
              }
            });
            ctx.stroke();

            // Tuned quantized pitch trace
            ctx.strokeStyle = '#ea582b';
            ctx.lineWidth = 2.4;
            ctx.beginPath();
            started = false;
            hist.forEach((p, idx) => {
              const x = (idx / Math.max(1, hist.length - 1)) * w;
              if (!p.voiced || p.target < minMidi - 2 || p.target > maxMidi + 2) {
                started = false;
                return;
              }
              if (!started) {
                ctx.moveTo(x, toY(p.target));
                started = true;
              } else {
                ctx.lineTo(x, toY(p.target));
              }
            });
            ctx.stroke();
          } else {
            ctx.fillStyle = '#8c939f';
            ctx.font = '11px Inter, sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText('Live pitch contour appears while monitoring or singing', w / 2, h / 2 + 4);
          }
        }
      }
      raf = requestAnimationFrame(render);
    };
    raf = requestAnimationFrame(render);
    return () => cancelAnimationFrame(raf);
  }, [at?.enabledNotes]);

  if (!activeVocal || !at) {
    return (
      <div className="empty-studio-card" style={{ flex: 1 }}>
        <Sparkles size={28} color="#ea582b" />
        <strong>No vocal track yet</strong>
        <span style={{ color: '#8c939f' }}>Add a vocal track to enable real-time Auto-Tune.</span>
      </div>
    );
  }

  const voiced = Boolean(telemetry?.voiced && telemetry.detectedHz > 0);
  const targetInfo = voiced ? midiToNoteInfo(telemetry!.targetMidi) : null;
  const activePc = voiced ? ((Math.round(telemetry!.targetMidi) % 12) + 12) % 12 : -1;
  const cents = voiced ? Math.max(-50, Math.min(50, telemetry!.centsOff)) : 0;
  const rmsEnergy = voiced ? Math.min(1, (telemetry?.rms ?? 0) * 6) : 0.08;

  const toggleNoteMask = (pc: number) => {
    const next = [...at.enabledNotes];
    next[pc] = !next[pc];
    onUpdateAutoTune(activeVocal.id, { enabledNotes: next });
  };

  const handleScaleChange = (scale: ScaleId) => {
    onUpdateAutoTune(activeVocal.id, {
      scale,
      enabledNotes: buildScaleMask(at.keyRoot, scale),
    });
  };

  const handleKeyChange = (keyRoot: number) => {
    onUpdateAutoTune(activeVocal.id, {
      keyRoot,
      enabledNotes: buildScaleMask(keyRoot, at.scale),
    });
  };

  return (
    <div className="autotune-stage">
      {/* Left: Circular Pitch Wheel (matching Image 1 right screen!) */}
      <div className="wheel-card">
        <div className="wheel-top-pills">
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <select
              className="sort-select"
              style={{ height: 32 }}
              value={activeVocal.id}
              onChange={(e) => onSelectTrack(e.target.value)}
              aria-label="Select vocal track for Auto-Tune"
            >
              {vocalTracks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>

            <select
              className="sort-select"
              style={{ height: 32 }}
              value={at.scale}
              onChange={(e) => handleScaleChange(e.target.value as ScaleId)}
              aria-label="Select scale"
            >
              {(Object.keys(SCALE_DEFINITIONS) as ScaleId[]).map((id) => (
                <option key={id} value={id}>
                  {NOTE_NAMES[at.keyRoot]} {SCALE_DEFINITIONS[id].label}
                </option>
              ))}
            </select>
          </div>

          <button
            className={at.enabled ? 'btn-coral' : 'btn-pill'}
            style={{ height: 32, padding: '0 14px' }}
            onClick={() => onUpdateAutoTune(activeVocal.id, { enabled: !at.enabled })}
          >
            <Power size={13} />
            {at.enabled ? 'Auto-Tune ON' : 'Bypassed'}
          </button>
        </div>

        {/* 12-Note Circular Wheel */}
        <div className="pitch-wheel">
          <div className="pitch-wheel-ring" />
          {WHEEL_ORDER.map((pc, idx) => {
            const angleRad = ((idx * 30 - 90) * Math.PI) / 180;
            const radius = 132;
            const cx = 159 + Math.cos(angleRad) * radius;
            const cy = 159 + Math.sin(angleRad) * radius;
            const inScale = at.enabledNotes[pc];
            const isRoot = pc === at.keyRoot;
            const isActive = at.enabled && voiced && pc === activePc;

            return (
              <button
                key={pc}
                className={`wheel-note-node ${inScale ? 'in-scale' : ''} ${
                  isRoot ? 'is-root' : ''
                } ${isActive ? 'is-active' : ''}`}
                style={{ left: `${cx}px`, top: `${cy}px` }}
                onClick={() => toggleNoteMask(pc)}
                title={`Click to ${inScale ? 'remove' : 'allow'} ${NOTE_NAMES[pc]} in scale`}
              >
                {NOTE_NAMES[pc]}
              </button>
            );
          })}

          {/* Central frosted metallic live waveform orb */}
          <div className="pitch-orb">
            <div className="orb-bars">
              {[0.45, 0.78, 1, 0.62, 0.92, 0.55, 0.4].map((mult, idx) => {
                const h = Math.max(6, Math.round(6 + rmsEnergy * 30 * mult));
                return (
                  <div
                    key={idx}
                    className="orb-bar"
                    style={{
                      height: `${h}px`,
                      background: voiced && at.enabled ? '#ea582b' : '#111315',
                      opacity: voiced ? 1 : 0.45,
                    }}
                  />
                );
              })}
            </div>
            <div className={`orb-note-label ${voiced && at.enabled ? 'locked' : ''}`}>
              {targetInfo ? targetInfo.label : `${NOTE_NAMES[at.keyRoot]}`}
            </div>
            <div className="orb-cents">
              {voiced
                ? `${cents >= 0 ? '+' : ''}${Math.round(cents)}¢ · ${Math.round(telemetry!.detectedHz)}Hz`
                : at.enabled
                  ? 'Listening…'
                  : 'Bypassed'}
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
          <span style={{ fontSize: 11.5, color: '#8c939f' }}>
            Tap notes on the ring to lock or unlock pitches in the scale.
          </span>
          <button
            className="btn-pill"
            style={{ height: 28, fontSize: 11 }}
            onClick={() => onApplyKeyToAll(at.keyRoot, at.scale, at.enabledNotes)}
          >
            Apply Key/Scale to All Tracks
          </button>
        </div>
      </div>

      {/* Right: Key Root Selector, Live Pitch Trace, Retune / Humanize / Mix */}
      <div className="autotune-controls-card">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span className="field-label">Root Key</span>
            <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: '#5d6470' }}>
              {NOTE_NAMES[at.keyRoot]} {SCALE_DEFINITIONS[at.scale].label}
              {(() => {
                const expected = buildScaleMask(at.keyRoot, at.scale);
                const isCustom = expected.some((v, i) => v !== at.enabledNotes[i]);
                return isCustom ? ' (Custom)' : '';
              })()}
            </span>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)', gap: 5 }}>
            {NOTE_NAMES.map((note, pc) => (
              <button
                key={note}
                className={at.keyRoot === pc ? 'btn-ink' : 'btn-pill'}
                style={{ height: 30, padding: 0, fontFamily: 'var(--font-mono)', fontSize: 11.5 }}
                onClick={() => handleKeyChange(pc)}
              >
                {note}
              </button>
            ))}
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span className="field-label">Pitch Deviation</span>
            <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: '#5d6470' }}>
              {voiced ? `${cents >= 0 ? '+' : ''}${cents.toFixed(0)} cents` : '—'}
            </span>
          </div>
          <div className="cents-meter-track">
            <div className="cents-meter-center" />
            <div
              className="cents-meter-indicator"
              style={{
                left: `${50 + (cents / 50) * 48}%`,
                background: Math.abs(cents) < 8 && voiced ? '#0d9488' : '#ea582b',
                opacity: voiced ? 1 : 0.35,
              }}
            />
          </div>
          <canvas ref={traceCanvasRef} className="tuner-trace-canvas" />
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="param-group">
            <div className="param-label-row">
              <span>Retune Speed</span>
              <span>
                {at.retuneSpeedMs === 0
                  ? '0 ms (Hard Snap)'
                  : at.retuneSpeedMs < 20
                    ? `${at.retuneSpeedMs} ms (Modern)`
                    : `${at.retuneSpeedMs} ms (Natural)`}
              </span>
            </div>
            <input
              type="range"
              className="cer-slider coral"
              min={0}
              max={120}
              step={1}
              value={at.retuneSpeedMs}
              onChange={(e) =>
                onUpdateAutoTune(activeVocal.id, { retuneSpeedMs: Number(e.target.value) })
              }
            />
          </div>

          <div className="param-group">
            <div className="param-label-row">
              <span>Humanize (Vibrato)</span>
              <span>{at.humanize}%</span>
            </div>
            <input
              type="range"
              className="cer-slider"
              min={0}
              max={100}
              step={1}
              value={at.humanize}
              onChange={(e) =>
                onUpdateAutoTune(activeVocal.id, { humanize: Number(e.target.value) })
              }
            />
          </div>

          <div className="param-group">
            <div className="param-label-row">
              <span>Mix (Dry / Wet)</span>
              <span>{at.mix}%</span>
            </div>
            <input
              type="range"
              className="cer-slider"
              min={0}
              max={100}
              step={1}
              value={at.mix}
              onChange={(e) =>
                onUpdateAutoTune(activeVocal.id, { mix: Number(e.target.value) })
              }
            />
          </div>
        </div>
      </div>
    </div>
  );
};
