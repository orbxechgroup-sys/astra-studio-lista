import React from 'react';
import { RotateCcw, ShieldCheck } from 'lucide-react';
import type { ChannelStripSettings, StudioTrack, TrackMeterLevel } from '../types/studio';
import { formatDb } from '../audio/pitchMath';
import { createDefaultChannelStrip } from '../audio/defaults';

interface MixFxViewProps {
  tracks: StudioTrack[];
  selectedTrackId: string | null;
  meters: Record<string, TrackMeterLevel>;
  compReductions: Record<string, number>;
  masterMeter: TrackMeterLevel;
  masterVolumeDb: number;
  masterLimiterEnabled: boolean;
  onSelectTrack: (trackId: string) => void;
  onUpdateTrack: (trackId: string, patch: Partial<StudioTrack>) => void;
  onUpdateChannel: (trackId: string, patch: Partial<ChannelStripSettings>) => void;
  onUpdateMaster: (patch: { masterVolumeDb?: number; masterLimiterEnabled?: boolean }) => void;
  onResetMasterClip: () => void;
}

export const MixFxView: React.FC<MixFxViewProps> = ({
  tracks,
  selectedTrackId,
  meters,
  compReductions,
  masterMeter,
  masterVolumeDb,
  masterLimiterEnabled,
  onSelectTrack,
  onUpdateTrack,
  onUpdateChannel,
  onUpdateMaster,
  onResetMasterClip,
}) => {
  const selectedTrack = tracks.find((t) => t.id === selectedTrackId) ?? tracks[0] ?? null;
  const ch = selectedTrack?.channel;
  const grDb = selectedTrack ? compReductions[selectedTrack.id] ?? 0 : 0;

  const meterPct = (val: number) => `${Math.min(100, Math.round(Math.pow(val, 0.55) * 100))}%`;

  return (
    <div className="mix-workspace">
      {/* Multi-Track Vertical Mixer Row */}
      <div className="mixer-row">
        {tracks.map((track) => {
          const m = meters[track.id] ?? { peak: 0, rms: 0, peakL: 0, peakR: 0, clipped: false };
          const isSel = selectedTrack?.id === track.id;

          return (
            <div
              key={track.id}
              className={`mixer-strip-card ${isSel ? 'selected' : ''}`}
              onClick={() => onSelectTrack(track.id)}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: '50%',
                    background: track.color,
                    flexShrink: 0,
                  }}
                />
                <span
                  style={{
                    fontSize: 11.5,
                    fontWeight: 600,
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  {track.name}
                </span>
              </div>

              <div className="mixer-fader-well">
                <input
                  type="range"
                  className="vert-slider"
                  min={-60}
                  max={6}
                  step={0.5}
                  value={track.volumeDb}
                  onChange={(e) =>
                    onUpdateTrack(track.id, { volumeDb: parseFloat(e.target.value) })
                  }
                  onDoubleClick={() => onUpdateTrack(track.id, { volumeDb: 0 })}
                  onClick={(e) => e.stopPropagation()}
                  aria-label={`${track.name} volume`}
                  title="Double-click to reset to 0.0 dB"
                />
                <div className="led-meter-col">
                  <div className="led-meter-fill" style={{ height: meterPct(m.peak) }} />
                </div>
              </div>

              <div
                style={{
                  fontFamily: 'var(--font-mono)',
                  fontSize: 10.5,
                  textAlign: 'center',
                  color: m.clipped ? '#dc2626' : '#5d6470',
                }}
              >
                {m.clipped ? 'CLIP' : formatDb(track.volumeDb)}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <span style={{ fontSize: 9.5, color: '#8c939f', fontWeight: 600 }}>PAN</span>
                <input
                  type="range"
                  className="cer-slider"
                  min={-1}
                  max={1}
                  step={0.02}
                  value={track.pan}
                  onChange={(e) => onUpdateTrack(track.id, { pan: parseFloat(e.target.value) })}
                  onDoubleClick={() => onUpdateTrack(track.id, { pan: 0 })}
                  onClick={(e) => e.stopPropagation()}
                  aria-label={`${track.name} pan`}
                  title="Double-click to center pan"
                />
              </div>

              <div style={{ display: 'flex', gap: 4, justifyContent: 'center' }}>
                {track.kind === 'vocal' && (
                  <button
                    className={`mini-chip ${track.armed ? 'arm-on' : ''}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onUpdateTrack(track.id, { armed: !track.armed });
                    }}
                    title="Record arm"
                  >
                    R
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
            </div>
          );
        })}

        {/* Master Bus with live Volume Fader, Limiter toggle, and clickable Clip reset */}
        <div className="mixer-strip-card master">
          <div style={{ fontSize: 11.5, fontWeight: 700, textAlign: 'center', letterSpacing: '0.06em' }}>
            MASTER
          </div>
          <div className="mixer-fader-well">
            <input
              type="range"
              className="vert-slider"
              min={-60}
              max={6}
              step={0.5}
              value={masterVolumeDb}
              onChange={(e) => onUpdateMaster({ masterVolumeDb: parseFloat(e.target.value) })}
              onDoubleClick={() => onUpdateMaster({ masterVolumeDb: 0 })}
              aria-label="Master volume"
              title="Double-click to reset to 0.0 dB"
            />
            <div className="led-meter-col">
              <div className="led-meter-fill" style={{ height: meterPct(masterMeter.peakL) }} />
            </div>
            <div className="led-meter-col">
              <div className="led-meter-fill" style={{ height: meterPct(masterMeter.peakR) }} />
            </div>
          </div>
          <button
            type="button"
            onClick={onResetMasterClip}
            style={{
              border: 'none',
              background: masterMeter.clipped ? 'rgba(220,38,38,0.22)' : 'transparent',
              borderRadius: 6,
              padding: '2px 4px',
              fontFamily: 'var(--font-mono)',
              fontSize: 10.5,
              textAlign: 'center',
              color: masterMeter.clipped ? '#ff6b68' : 'rgba(255,255,255,0.75)',
            }}
            title={masterMeter.clipped ? 'Click to clear clip indicator' : 'Master output level'}
          >
            {masterMeter.clipped ? 'CLIP · RESET' : formatDb(masterVolumeDb)}
          </button>
          <button
            type="button"
            className="mini-chip"
            style={{
              width: '100%',
              background: masterLimiterEnabled ? 'rgba(234,88,43,0.25)' : 'rgba(255,255,255,0.08)',
              borderColor: masterLimiterEnabled ? '#ea582b' : 'rgba(255,255,255,0.18)',
              color: '#fff',
              fontSize: 9.5,
            }}
            onClick={() => onUpdateMaster({ masterLimiterEnabled: !masterLimiterEnabled })}
            title="Toggle -0.8 dBFS safety limiter on master bus"
          >
            <ShieldCheck size={10} />
            {masterLimiterEnabled ? 'LIMIT ON' : 'LIMIT OFF'}
          </button>
        </div>
      </div>

      {/* Direct Channel Strip Controls */}
      {selectedTrack && ch && (
        <>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 2px', flexWrap: 'wrap', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span
                style={{
                  width: 10,
                  height: 10,
                  borderRadius: '50%',
                  background: selectedTrack.color,
                }}
              />
              <strong style={{ fontSize: 13.5 }}>
                Channel Strip · {selectedTrack.name}
              </strong>
              <span style={{ fontSize: 11.5, color: '#8c939f' }}>
                Direct studio processing (bypassed on Raw Dry stem exports)
              </span>
            </div>
            <button
              className="btn-pill"
              style={{ height: 30 }}
              onClick={() =>
                onUpdateChannel(selectedTrack.id, createDefaultChannelStrip(selectedTrack.kind))
              }
            >
              <RotateCcw size={12} />
              Reset Channel
            </button>
          </div>

          <div className="fx-grid">
            {/* Gain, Gate & High-Pass */}
            <div className="fx-card">
              <div className="fx-card-head">
                <span className="fx-card-title">Input, Gate & Filter</span>
                <button
                  className={`mini-chip ${ch.highPassEnabled ? 'tune-on' : ''}`}
                  onClick={() =>
                    onUpdateChannel(selectedTrack.id, { highPassEnabled: !ch.highPassEnabled })
                  }
                >
                  HPF {ch.highPassEnabled ? 'ON' : 'OFF'}
                </button>
              </div>
              <div className="param-group">
                <div className="param-label-row">
                  <span>Input Trim</span>
                  <span>{ch.inputGainDb >= 0 ? '+' : ''}{ch.inputGainDb.toFixed(1)} dB</span>
                </div>
                <input
                  type="range"
                  className="cer-slider"
                  min={-12}
                  max={18}
                  step={0.5}
                  value={ch.inputGainDb}
                  onChange={(e) =>
                    onUpdateChannel(selectedTrack.id, { inputGainDb: parseFloat(e.target.value) })
                  }
                  onDoubleClick={() => onUpdateChannel(selectedTrack.id, { inputGainDb: 0 })}
                />
              </div>
              <div className="param-group">
                <div className="param-label-row">
                  <span>Noise Gate</span>
                  <span>{ch.gateThresholdDb <= -71.5 ? 'OFF' : `${ch.gateThresholdDb} dB`}</span>
                </div>
                <input
                  type="range"
                  className="cer-slider"
                  min={-72}
                  max={-18}
                  step={1}
                  value={ch.gateThresholdDb}
                  onChange={(e) =>
                    onUpdateChannel(selectedTrack.id, { gateThresholdDb: Number(e.target.value) })
                  }
                  onDoubleClick={() => onUpdateChannel(selectedTrack.id, { gateThresholdDb: -72 })}
                  title="Double-click to turn off noise gate"
                />
              </div>
              <div className="param-group">
                <div className="param-label-row">
                  <span>Low-Cut Freq</span>
                  <span>{ch.highPassHz} Hz</span>
                </div>
                <input
                  type="range"
                  className="cer-slider"
                  min={40}
                  max={220}
                  step={5}
                  value={ch.highPassHz}
                  onChange={(e) =>
                    onUpdateChannel(selectedTrack.id, { highPassHz: Number(e.target.value) })
                  }
                />
              </div>
              <div className="param-group">
                <div className="param-label-row">
                  <span>Compressor</span>
                  <span>
                    {ch.compAmount}%
                    {grDb < -0.3 ? ` (GR ${grDb.toFixed(1)}dB)` : ''}
                  </span>
                </div>
                <input
                  type="range"
                  className="cer-slider coral"
                  min={0}
                  max={100}
                  step={1}
                  value={ch.compAmount}
                  onChange={(e) =>
                    onUpdateChannel(selectedTrack.id, { compAmount: Number(e.target.value) })
                  }
                />
                {grDb < -0.1 && (
                  <div className="progress-track" style={{ height: 4 }}>
                    <div
                      className="progress-fill"
                      style={{ width: `${Math.min(100, Math.abs(grDb) * 6)}%`, background: '#d97706' }}
                    />
                  </div>
                )}
              </div>
            </div>

            {/* 3-Band EQ */}
            <div className="fx-card">
              <div className="fx-card-head">
                <span className="fx-card-title">3-Band EQ</span>
              </div>
              <div className="param-group">
                <div className="param-label-row">
                  <span>Low (160 Hz)</span>
                  <span>{ch.eqLowDb >= 0 ? '+' : ''}{ch.eqLowDb.toFixed(1)} dB</span>
                </div>
                <input
                  type="range"
                  className="cer-slider"
                  min={-12}
                  max={12}
                  step={0.5}
                  value={ch.eqLowDb}
                  onChange={(e) =>
                    onUpdateChannel(selectedTrack.id, { eqLowDb: parseFloat(e.target.value) })
                  }
                  onDoubleClick={() => onUpdateChannel(selectedTrack.id, { eqLowDb: 0 })}
                />
              </div>
              <div className="param-group">
                <div className="param-label-row">
                  <span>Presence (2.6 kHz)</span>
                  <span>{ch.eqMidDb >= 0 ? '+' : ''}{ch.eqMidDb.toFixed(1)} dB</span>
                </div>
                <input
                  type="range"
                  className="cer-slider"
                  min={-12}
                  max={12}
                  step={0.5}
                  value={ch.eqMidDb}
                  onChange={(e) =>
                    onUpdateChannel(selectedTrack.id, { eqMidDb: parseFloat(e.target.value) })
                  }
                  onDoubleClick={() => onUpdateChannel(selectedTrack.id, { eqMidDb: 0 })}
                />
              </div>
              <div className="param-group">
                <div className="param-label-row">
                  <span>Air (8.5 kHz)</span>
                  <span>{ch.eqHighDb >= 0 ? '+' : ''}{ch.eqHighDb.toFixed(1)} dB</span>
                </div>
                <input
                  type="range"
                  className="cer-slider"
                  min={-12}
                  max={12}
                  step={0.5}
                  value={ch.eqHighDb}
                  onChange={(e) =>
                    onUpdateChannel(selectedTrack.id, { eqHighDb: parseFloat(e.target.value) })
                  }
                  onDoubleClick={() => onUpdateChannel(selectedTrack.id, { eqHighDb: 0 })}
                />
              </div>
            </div>

            {/* Studio Reverb Send */}
            <div className="fx-card">
              <div className="fx-card-head">
                <span className="fx-card-title">Space Reverb</span>
              </div>
              <div className="param-group">
                <div className="param-label-row">
                  <span>Send Mix</span>
                  <span>{ch.reverbMix}%</span>
                </div>
                <input
                  type="range"
                  className="cer-slider coral"
                  min={0}
                  max={100}
                  step={1}
                  value={ch.reverbMix}
                  onChange={(e) =>
                    onUpdateChannel(selectedTrack.id, { reverbMix: Number(e.target.value) })
                  }
                />
              </div>
              <div className="param-group">
                <div className="param-label-row">
                  <span>Room Size</span>
                  <span>{ch.reverbSize}%</span>
                </div>
                <input
                  type="range"
                  className="cer-slider"
                  min={10}
                  max={100}
                  step={1}
                  value={ch.reverbSize}
                  onChange={(e) =>
                    onUpdateChannel(selectedTrack.id, { reverbSize: Number(e.target.value) })
                  }
                />
              </div>
            </div>

            {/* Tempo-Synced Delay Send */}
            <div className="fx-card">
              <div className="fx-card-head">
                <span className="fx-card-title">Echo Delay</span>
              </div>
              <div className="param-group">
                <div className="param-label-row">
                  <span>Send Mix</span>
                  <span>{ch.delayMix}%</span>
                </div>
                <input
                  type="range"
                  className="cer-slider coral"
                  min={0}
                  max={100}
                  step={1}
                  value={ch.delayMix}
                  onChange={(e) =>
                    onUpdateChannel(selectedTrack.id, { delayMix: Number(e.target.value) })
                  }
                />
              </div>
              <div className="param-group">
                <div className="param-label-row">
                  <span>Feedback</span>
                  <span>{ch.delayFeedback}%</span>
                </div>
                <input
                  type="range"
                  className="cer-slider"
                  min={0}
                  max={75}
                  step={1}
                  value={ch.delayFeedback}
                  onChange={(e) =>
                    onUpdateChannel(selectedTrack.id, { delayFeedback: Number(e.target.value) })
                  }
                />
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ fontSize: 12, fontWeight: 600, color: '#2c3138' }}>Division</span>
                <select
                  className="sort-select"
                  style={{ height: 30, fontSize: 11 }}
                  value={ch.delayDivision}
                  onChange={(e) =>
                    onUpdateChannel(selectedTrack.id, { delayDivision: parseFloat(e.target.value) })
                  }
                >
                  <option value={0.25}>1/16</option>
                  <option value={0.5}>1/8</option>
                  <option value={0.75}>1/8 Dot</option>
                  <option value={1}>1/4</option>
                </select>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
