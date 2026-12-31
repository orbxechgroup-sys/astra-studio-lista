import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Download,
  FolderArchive,
  Pause,
  Play,
  X,
} from 'lucide-react';
import type {
  ExportedStemResult,
  ExportOptions,
  StudioProject,
  WavBitDepth,
} from '../types/studio';
import { formatBytes, formatDb, formatTimeMs } from '../audio/pitchMath';
import {
  bundleStemsAsZip,
  getProjectDuration,
  renderStudioStems,
} from '../audio/stemExporter';

interface ExportModalProps {
  project: StudioProject;
  buffers: Map<string, AudioBuffer>;
  defaultBitDepth: WavBitDepth;
  onClose: () => void;
}

export const ExportModal: React.FC<ExportModalProps> = ({
  project,
  buffers,
  defaultBitDepth,
  onClose,
}) => {
  const tracksWithAudio = useMemo(
    () => project.tracks.filter((t) => t.clips.some((c) => buffers.has(c.bufferId))),
    [project.tracks, buffers]
  );

  const [bitDepth, setBitDepth] = useState<WavBitDepth>(defaultBitDepth || 24);
  const [sampleRate, setSampleRate] = useState<number>(project.sampleRate || 48000);
  const [rangeMode, setRangeMode] = useState<'full' | 'loop'>('full');
  const [includeInstrumental, setIncludeInstrumental] = useState(true);
  const [includeRawVocals, setIncludeRawVocals] = useState(true);
  const [includeTunedVocals, setIncludeTunedVocals] = useState(true);
  const [includeMixdown, setIncludeMixdown] = useState(true);
  const [normalizeMode, setNormalizeMode] = useState<'unity' | 'normalize-1db'>('unity');
  const [limiterOnMixdown, setLimiterOnMixdown] = useState(true);
  const [selectedTrackIds, setSelectedTrackIds] = useState<string[]>(() =>
    tracksWithAudio.map((t) => t.id)
  );

  const [rendering, setRendering] = useState(false);
  const [progressText, setProgressText] = useState('');
  const [progressPct, setProgressPct] = useState(0);
  const [results, setResults] = useState<ExportedStemResult[]>([]);
  const [error, setError] = useState('');
  const [zipping, setZipping] = useState(false);
  const [previewFilename, setPreviewFilename] = useState<string | null>(null);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);

  // Clean up object URLs & preview audio on unmount or re-render
  useEffect(() => {
    return () => {
      if (previewAudioRef.current) {
        previewAudioRef.current.pause();
        previewAudioRef.current = null;
      }
      for (const r of results) {
        URL.revokeObjectURL(r.url);
      }
    };
  }, [results]);

  const projectDur = getProjectDuration(project);
  const hasLoopRange = project.loop.end > project.loop.start + 0.25;

  const toggleTrack = (id: string) => {
    setSelectedTrackIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const stopPreview = () => {
    if (previewAudioRef.current) {
      previewAudioRef.current.pause();
      previewAudioRef.current = null;
    }
    setPreviewFilename(null);
  };

  const togglePreview = (stem: ExportedStemResult) => {
    if (previewFilename === stem.filename) {
      stopPreview();
      return;
    }
    stopPreview();
    const audio = new Audio(stem.url);
    audio.onended = () => setPreviewFilename(null);
    previewAudioRef.current = audio;
    setPreviewFilename(stem.filename);
    audio.play().catch(() => setPreviewFilename(null));
  };

  const handleRender = async () => {
    stopPreview();
    setError('');
    setResults([]);
    setRendering(true);
    setProgressPct(5);
    setProgressText('Preparing offline studio bounce…');

    try {
      const options: ExportOptions = {
        bitDepth,
        sampleRate,
        rangeMode: rangeMode === 'loop' && hasLoopRange ? 'loop' : 'full',
        includeInstrumental,
        includeRawVocals,
        includeTunedVocals,
        includeMixdown,
        selectedTrackIds,
        normalizeMode,
        limiterOnMixdown,
      };
      const out = await renderStudioStems(project, buffers, options, (label, frac) => {
        setProgressText(label);
        setProgressPct(Math.round(frac * 100));
      });
      if (out.length === 0) {
        setError('No stems selected or no audio clips exist in the export range.');
      } else {
        setResults(out);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Stem export failed.');
    } finally {
      setRendering(false);
    }
  };

  const downloadOne = (stem: ExportedStemResult) => {
    const a = document.createElement('a');
    a.href = stem.url;
    a.download = stem.filename;
    a.click();
  };

  const downloadAllZip = async () => {
    if (results.length === 0) return;
    setZipping(true);
    try {
      const { blob, filename } = await bundleStemsAsZip(project.name, results);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    } finally {
      setZipping(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={() => !rendering && onClose()}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>
            <FolderArchive size={18} color="#ea582b" />
            Export Lossless Stems
          </h3>
          <button
            className="circle-icon-btn sm"
            onClick={() => {
              stopPreview();
              onClose();
            }}
            disabled={rendering}
            aria-label="Close export modal"
          >
            <X size={15} />
          </button>
        </div>

        <div className="modal-body">
          {results.length === 0 ? (
            <>
              <div className="grid-2">
                <div className="field-stack">
                  <span className="field-label">WAV Bit Depth</span>
                  <div className="seg-switch" style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)' }}>
                    {([16, 24, 32] as WavBitDepth[]).map((bd) => (
                      <button
                        key={bd}
                        className={`seg-switch-btn ${bitDepth === bd ? 'active' : ''}`}
                        style={{ padding: '0 6px', fontSize: 11.5 }}
                        onClick={() => setBitDepth(bd)}
                      >
                        {bd === 32 ? '32f' : `${bd}-bit`}
                      </button>
                    ))}
                  </div>
                  <span style={{ fontSize: 10.5, color: '#8c939f' }}>
                    {bitDepth === 32
                      ? 'IEEE 32-bit float · infinite headroom, lossless master'
                      : bitDepth === 24
                        ? '24-bit PCM · studio master standard (144 dB range)'
                        : '16-bit PCM · CD standard with TPDF dither'}
                  </span>
                </div>

                <div className="field-stack">
                  <span className="field-label">Sample Rate</span>
                  <select
                    className="cer-select"
                    style={{ width: '100%', minWidth: 0, height: 40 }}
                    value={sampleRate}
                    onChange={(e) => setSampleRate(Number(e.target.value))}
                  >
                    <option value={48000}>48,000 Hz (Studio Master)</option>
                    <option value={44100}>44,100 Hz (CD / Streaming)</option>
                  </select>
                  <span style={{ fontSize: 10.5, color: '#8c939f' }}>
                    Duration: {formatTimeMs(rangeMode === 'loop' && hasLoopRange ? project.loop.end - project.loop.start : projectDur)}
                  </span>
                </div>
              </div>

              <div className="grid-2">
                <div className="field-stack">
                  <span className="field-label">Export Range</span>
                  <div className="seg-switch" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr' }}>
                    <button
                      className={`seg-switch-btn ${rangeMode === 'full' ? 'active' : ''}`}
                      onClick={() => setRangeMode('full')}
                    >
                      Full Song
                    </button>
                    <button
                      className={`seg-switch-btn ${rangeMode === 'loop' ? 'active' : ''}`}
                      disabled={!hasLoopRange}
                      onClick={() => setRangeMode('loop')}
                    >
                      Loop Region
                    </button>
                  </div>
                </div>

                <div className="field-stack">
                  <span className="field-label">Gain Staging</span>
                  <select
                    className="cer-select"
                    style={{ width: '100%', minWidth: 0, height: 40 }}
                    value={normalizeMode}
                    onChange={(e) => setNormalizeMode(e.target.value as 'unity' | 'normalize-1db')}
                  >
                    <option value="unity">Unity Gain (True Lossless)</option>
                    <option value="normalize-1db">Normalize Stems (-1.0 dBFS)</option>
                  </select>
                </div>
              </div>

              <div className="field-stack">
                <span className="field-label">What to Export</span>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <label className="check-row">
                    <div>
                      <strong style={{ fontSize: 12.5, display: 'block' }}>Raw (Dry) Vocal Stems</strong>
                      <span style={{ fontSize: 11, color: '#8c939f' }}>Untouched lossless mic audio — no Auto-Tune or FX</span>
                    </div>
                    <input
                      type="checkbox"
                      checked={includeRawVocals}
                      onChange={(e) => setIncludeRawVocals(e.target.checked)}
                    />
                  </label>
                  <label className="check-row">
                    <div>
                      <strong style={{ fontSize: 12.5, display: 'block' }}>Tuned (Auto-Tune + Chain) Vocal Stems</strong>
                      <span style={{ fontSize: 11, color: '#8c939f' }}>Offline TD-PSOLA pitch correction, noise gate & EQ/comp/FX baked in</span>
                    </div>
                    <input
                      type="checkbox"
                      checked={includeTunedVocals}
                      onChange={(e) => setIncludeTunedVocals(e.target.checked)}
                    />
                  </label>
                  <label className="check-row">
                    <div>
                      <strong style={{ fontSize: 12.5, display: 'block' }}>Instrumental Stem</strong>
                      <span style={{ fontSize: 11, color: '#8c939f' }}>Unity gain, time-aligned from bar 1 beat 1</span>
                    </div>
                    <input
                      type="checkbox"
                      checked={includeInstrumental}
                      onChange={(e) => setIncludeInstrumental(e.target.checked)}
                    />
                  </label>
                  <label className="check-row">
                    <div>
                      <strong style={{ fontSize: 12.5, display: 'block' }}>Full Stereo Mixdown</strong>
                      <span style={{ fontSize: 11, color: '#8c939f' }}>Instrumental + all unmuted vocal tracks through Master fader</span>
                    </div>
                    <input
                      type="checkbox"
                      checked={includeMixdown}
                      onChange={(e) => setIncludeMixdown(e.target.checked)}
                    />
                  </label>
                  <label className="check-row">
                    <div>
                      <strong style={{ fontSize: 12.5, display: 'block' }}>Safety Limiter on Mixdown (-0.5 dBFS)</strong>
                      <span style={{ fontSize: 11, color: '#8c939f' }}>Prevents inter-sample clipping on the combined master</span>
                    </div>
                    <input
                      type="checkbox"
                      checked={limiterOnMixdown}
                      onChange={(e) => setLimiterOnMixdown(e.target.checked)}
                    />
                  </label>
                </div>
              </div>

              {tracksWithAudio.length > 0 && (
                <div className="field-stack">
                  <span className="field-label">Included Tracks ({selectedTrackIds.length}/{tracksWithAudio.length})</span>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    {tracksWithAudio.map((t) => (
                      <label key={t.id} className="check-row" style={{ padding: '7px 11px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <span style={{ width: 9, height: 9, borderRadius: '50%', background: t.color }} />
                          <span style={{ fontSize: 12.5, fontWeight: 600 }}>{t.name}</span>
                          <span style={{ fontSize: 11, color: '#8c939f' }}>
                            {t.clips.length} clip{t.clips.length === 1 ? '' : 's'}
                            {t.kind === 'vocal' && t.autoTune.enabled ? ' · Auto-Tune ON' : ''}
                          </span>
                        </div>
                        <input
                          type="checkbox"
                          checked={selectedTrackIds.includes(t.id)}
                          onChange={() => toggleTrack(t.id)}
                        />
                      </label>
                    ))}
                  </div>
                </div>
              )}

              {tracksWithAudio.length === 0 && (
                <div style={{ fontSize: 12, color: '#d97706', background: 'rgba(217,119,6,0.1)', padding: '10px 12px', borderRadius: 10 }}>
                  Import an instrumental or record vocals first before exporting stems.
                </div>
              )}

              {rendering && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                    <span>{progressText}</span>
                    <span style={{ fontFamily: 'var(--font-mono)' }}>{progressPct}%</span>
                  </div>
                  <div className="progress-track">
                    <div className="progress-fill" style={{ width: `${progressPct}%` }} />
                  </div>
                </div>
              )}

              {error && (
                <div style={{ fontSize: 12, color: '#dc2626', background: 'rgba(220,38,38,0.08)', padding: '9px 12px', borderRadius: 10 }}>
                  {error}
                </div>
              )}
            </>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: '#0d9488', fontWeight: 600 }}>
                <CheckCircle2 size={18} />
                <span>{results.length} lossless WAV file{results.length === 1 ? '' : 's'} ready</span>
              </div>
              {results.map((stem) => {
                const isPreviewing = previewFilename === stem.filename;
                return (
                  <div key={stem.filename} className="stem-row">
                    <div className="stem-row-meta">
                      <strong>{stem.filename}</strong>
                      <span>
                        {stem.bitDepth}-bit · {(stem.sampleRate / 1000).toFixed(1)}kHz · Peak {formatDb(stem.peakDb)} · RMS {formatDb(stem.rmsDb)} · {formatBytes(stem.sizeBytes)}
                      </span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                      <button
                        className="circle-icon-btn sm"
                        style={{ width: 30, height: 30, minWidth: 30 }}
                        onClick={() => togglePreview(stem)}
                        title={isPreviewing ? 'Stop preview' : 'Audition exported WAV'}
                      >
                        {isPreviewing ? <Pause size={12} fill="currentColor" /> : <Play size={12} fill="currentColor" style={{ marginLeft: 1 }} />}
                      </button>
                      <button className="btn-pill" style={{ height: 30 }} onClick={() => downloadOne(stem)}>
                        <Download size={13} />
                        WAV
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="modal-foot">
          {results.length === 0 ? (
            <>
              <button className="btn-pill" onClick={onClose} disabled={rendering}>
                Cancel
              </button>
              <button
                className="btn-coral"
                onClick={handleRender}
                disabled={rendering || tracksWithAudio.length === 0}
              >
                <FolderArchive size={15} />
                {rendering ? 'Rendering Stems…' : 'Render Lossless Stems'}
              </button>
            </>
          ) : (
            <>
              <button
                className="btn-pill"
                onClick={() => {
                  stopPreview();
                  setResults([]);
                }}
              >
                Back to Options
              </button>
              <button className="btn-ink" onClick={downloadAllZip} disabled={zipping}>
                <Download size={15} />
                {zipping ? 'Packing ZIP…' : 'Download All (.ZIP)'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
