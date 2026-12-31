import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Download,
  Mic,
  RefreshCw,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import type { AppSettings, ScaleId, WavBitDepth } from '../types/studio';
import { studioAudio } from '../audio/audioEngine';
import { getStorageStats, pruneOrphanedAudioBuffers } from '../storage/sessionDb';
import { NOTE_NAMES, SCALE_DEFINITIONS, formatBytes, formatDb, gainToDb } from '../audio/pitchMath';

interface SettingsViewProps {
  settings: AppSettings;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onExportMetadataBackup: () => void;
  onImportMetadataBackup: (file: File) => void;
  onResetAllData: () => void;
  onBack: () => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  onUpdateSettings,
  onExportMetadataBackup,
  onImportMetadataBackup,
  onResetAllData,
  onBack,
}) => {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [testingMic, setTestingMic] = useState(false);
  const [inputPeak, setInputPeak] = useState(0);
  const [measuredLatencyMs, setMeasuredLatencyMs] = useState<number>(0);
  const [micError, setMicError] = useState('');
  const [storageMsg, setStorageMsg] = useState('');
  const [stats, setStats] = useState({
    projectCount: 0,
    folderCount: 0,
    audioCount: 0,
    estimatedBytes: 0,
  });
  const [confirmReset, setConfirmReset] = useState(false);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const loadDevices = useCallback(async () => {
    try {
      const list = await studioAudio.listInputDevices();
      setDevices(list);
    } catch {
      setDevices([]);
    }
  }, []);

  useEffect(() => {
    let active = true;
    studioAudio
      .listInputDevices()
      .then((list) => {
        if (active) setDevices(list);
      })
      .catch(() => {
        if (active) setDevices([]);
      });
    getStorageStats().then((s) => {
      if (active) setStats(s);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!testingMic) return;
    let raf = 0;
    const tick = () => {
      setInputPeak(studioAudio.getInputMeter().peak);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [testingMic]);

  const toggleMicTest = async () => {
    setMicError('');
    if (testingMic) {
      setTestingMic(false);
      setInputPeak(0);
      return;
    }
    try {
      await studioAudio.ensureMicrophone(settings);
      setMeasuredLatencyMs(studioAudio.getMeasuredLatencyMs());
      await loadDevices();
      setTestingMic(true);
    } catch (err) {
      setMicError(
        err instanceof Error
          ? err.message
          : 'Microphone access denied. Check browser permissions.'
      );
    }
  };

  const handlePruneStorage = async () => {
    setStorageMsg('');
    const res = await pruneOrphanedAudioBuffers();
    const updated = await getStorageStats();
    setStats(updated);
    setStorageMsg(
      res.removed > 0
        ? `Cleaned ${res.removed} unused audio buffer${res.removed === 1 ? '' : 's'} (${formatBytes(res.freedBytes)} freed).`
        : 'Storage is already clean — no unused audio buffers found.'
    );
  };

  const peakDb = inputPeak > 0.0001 ? gainToDb(inputPeak) : -Infinity;

  return (
    <div className="settings-view">
      <input
        ref={importInputRef}
        type="file"
        accept="application/json,.json"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) onImportMetadataBackup(file);
          e.target.value = '';
        }}
      />

      <div className="settings-container">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <button className="circle-icon-btn" onClick={onBack} aria-label="Back">
            <ArrowLeft size={17} />
          </button>
          <div>
            <h1 style={{ margin: 0, fontSize: 22, letterSpacing: '-0.02em' }}>Sonex Settings</h1>
            <p style={{ margin: 0, fontSize: 12.5, color: '#8c939f' }}>
              Audio capture, ultra-low-latency engine, Auto-Tune defaults, export fidelity, and local storage.
            </p>
          </div>
        </div>

        {/* Audio Input & Studio Mic Quality */}
        <div className="settings-card">
          <div>
            <h2>Audio Input & Vocal Capture</h2>
            <p className="settings-card-sub">
              Uncompressed 32-bit float PCM capture directly from your microphone or audio interface.
            </p>
          </div>

          <div className="setting-row">
            <div className="setting-info">
              <strong>Microphone / Audio Interface</strong>
              <span>Select which input device records your vocal tracks</span>
            </div>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <select
                className="cer-select"
                value={settings.inputDeviceId}
                onChange={(e) => onUpdateSettings({ inputDeviceId: e.target.value })}
              >
                <option value="">System Default Input</option>
                {devices.map((d, idx) => (
                  <option key={d.deviceId || idx} value={d.deviceId}>
                    {d.label || `Microphone ${idx + 1}`}
                  </option>
                ))}
              </select>
              <button className="circle-icon-btn sm" onClick={loadDevices} title="Refresh devices">
                <RefreshCw size={14} />
              </button>
            </div>
          </div>

          <div className="setting-row">
            <div className="setting-info">
              <strong>Input Signal Test</strong>
              <span>
                {testingMic
                  ? `Live peak: ${formatDb(peakDb)}${inputPeak >= 0.96 ? ' (CLIPPING — lower mic gain)' : ''}`
                  : 'Verify microphone gain before recording'}
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <div style={{ width: 120, height: 8, background: '#ecebe7', borderRadius: 99, overflow: 'hidden' }}>
                <div
                  style={{
                    height: '100%',
                    width: `${Math.min(100, Math.round(Math.pow(inputPeak, 0.55) * 100))}%`,
                    background: inputPeak > 0.94 ? '#dc2626' : '#0d9488',
                    transition: 'width 0.05s linear',
                  }}
                />
              </div>
              <button
                className={testingMic ? 'btn-coral' : 'btn-pill'}
                style={{ height: 32 }}
                onClick={toggleMicTest}
              >
                <Mic size={13} />
                {testingMic ? 'Stop Test' : 'Test Mic'}
              </button>
            </div>
          </div>
          {micError && (
            <div style={{ fontSize: 12, color: '#dc2626', background: 'rgba(220,38,38,0.08)', padding: '8px 12px', borderRadius: 10 }}>
              {micError}
            </div>
          )}

          <div className="setting-row">
            <div className="setting-info">
              <strong>Raw Studio Mic Mode</strong>
              <span>Disables browser echo cancellation, noise suppression & auto gain for highest vocal quality</span>
            </div>
            <button
              className={`toggle-switch coral ${settings.rawStudioMicMode ? 'on' : ''}`}
              onClick={() => onUpdateSettings({ rawStudioMicMode: !settings.rawStudioMicMode })}
              aria-label="Toggle Raw Studio Mic Mode"
            />
          </div>

          <div className="setting-row">
            <div className="setting-info">
              <strong>Mono Vocal Capture</strong>
              <span>Recommended for single microphones and audio interfaces</span>
            </div>
            <button
              className={`toggle-switch ${settings.monoCapture ? 'on' : ''}`}
              onClick={() => onUpdateSettings({ monoCapture: !settings.monoCapture })}
              aria-label="Toggle Mono Vocal Capture"
            />
          </div>

          <div className="setting-row">
            <div className="setting-info">
              <strong>Latency Compensation</strong>
              <span>
                Shifts recorded vocals earlier so takes align cleanly with the instrumental
                {measuredLatencyMs > 0 ? ` · Browser reports ~${measuredLatencyMs} ms` : ''}
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 210, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
              {measuredLatencyMs > 0 && (
                <button
                  className="btn-pill"
                  style={{ height: 26, fontSize: 10.5, padding: '0 9px' }}
                  onClick={() =>
                    onUpdateSettings({
                      latencyCompensationMs: Math.max(0, Math.min(250, measuredLatencyMs)),
                    })
                  }
                >
                  Use {measuredLatencyMs}ms
                </button>
              )}
              <input
                type="range"
                className="cer-slider coral"
                style={{ width: 130 }}
                min={0}
                max={250}
                step={2}
                value={settings.latencyCompensationMs}
                onChange={(e) => onUpdateSettings({ latencyCompensationMs: Number(e.target.value) })}
              />
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12, minWidth: 46, textAlign: 'right' }}>
                {settings.latencyCompensationMs} ms
              </span>
            </div>
          </div>
        </div>

        {/* Recording & Export Quality Defaults */}
        <div className="settings-card">
          <div>
            <h2>Export & Session Defaults</h2>
            <p className="settings-card-sub">
              Default quality settings applied to new projects and stem exports.
            </p>
          </div>

          <div className="setting-row">
            <div className="setting-info">
              <strong>Default Sample Rate</strong>
              <span>48 kHz recommended for studio & video stems</span>
            </div>
            <select
              className="cer-select"
              value={settings.defaultSampleRate}
              onChange={(e) =>
                onUpdateSettings({ defaultSampleRate: Number(e.target.value) as 44100 | 48000 })
              }
            >
              <option value={48000}>48 kHz (Studio)</option>
              <option value={44100}>44.1 kHz (CD)</option>
            </select>
          </div>

          <div className="setting-row">
            <div className="setting-info">
              <strong>Default Stem Bit Depth</strong>
              <span>Lossless uncompressed RIFF WAV format</span>
            </div>
            <select
              className="cer-select"
              value={settings.defaultBitDepth}
              onChange={(e) =>
                onUpdateSettings({ defaultBitDepth: Number(e.target.value) as WavBitDepth })
              }
            >
              <option value={32}>32-bit Float (Highest Dynamic Range)</option>
              <option value={24}>24-bit PCM (Studio Master)</option>
              <option value={16}>16-bit PCM (Standard Dithered)</option>
            </select>
          </div>

          <div className="setting-row">
            <div className="setting-info">
              <strong>Default Tempo (BPM) & Count-In</strong>
              <span>Used when creating new projects or Quick Record</span>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                type="number"
                className="cer-input"
                style={{ width: 78, height: 36 }}
                min={40}
                max={240}
                value={settings.defaultBpm}
                onChange={(e) =>
                  onUpdateSettings({ defaultBpm: Math.max(40, Math.min(240, Number(e.target.value) || 96)) })
                }
              />
              <select
                className="cer-select"
                style={{ minWidth: 120 }}
                value={settings.defaultCountInBars}
                onChange={(e) =>
                  onUpdateSettings({ defaultCountInBars: Number(e.target.value) as 0 | 1 | 2 })
                }
              >
                <option value={0}>No Count-In</option>
                <option value={1}>1 Bar Count-In</option>
                <option value={2}>2 Bars Count-In</option>
              </select>
            </div>
          </div>

          <div className="setting-row">
            <div className="setting-info">
              <strong>Auto-Save Sessions</strong>
              <span>Automatically persist edits & vocal takes to IndexedDB</span>
            </div>
            <button
              className={`toggle-switch ${settings.autoSaveEnabled ? 'on' : ''}`}
              onClick={() => onUpdateSettings({ autoSaveEnabled: !settings.autoSaveEnabled })}
            />
          </div>
        </div>

        {/* Default Auto-Tune Settings */}
        <div className="settings-card">
          <div>
            <h2>Default Auto-Tune Engine</h2>
            <p className="settings-card-sub">
              Starting pitch-correction behavior for newly created vocal tracks.
            </p>
          </div>

          <div className="setting-row">
            <div className="setting-info">
              <strong>Default Key & Scale</strong>
              <span>Applied to new vocal tracks</span>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <select
                className="cer-select"
                style={{ minWidth: 84 }}
                value={settings.defaultKeyRoot}
                onChange={(e) => onUpdateSettings({ defaultKeyRoot: Number(e.target.value) })}
              >
                {NOTE_NAMES.map((n, i) => (
                  <option key={n} value={i}>
                    {n}
                  </option>
                ))}
              </select>
              <select
                className="cer-select"
                value={settings.defaultScale}
                onChange={(e) => onUpdateSettings({ defaultScale: e.target.value as ScaleId })}
              >
                {Object.entries(SCALE_DEFINITIONS).map(([id, def]) => (
                  <option key={id} value={id}>
                    {def.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="setting-row">
            <div className="setting-info">
              <strong>Retune Speed</strong>
              <span>0 ms hard snap to 120 ms smooth natural</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 210 }}>
              <input
                type="range"
                className="cer-slider coral"
                min={0}
                max={120}
                value={settings.defaultRetuneSpeedMs}
                onChange={(e) => onUpdateSettings({ defaultRetuneSpeedMs: Number(e.target.value) })}
              />
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12, minWidth: 46, textAlign: 'right' }}>
                {settings.defaultRetuneSpeedMs} ms
              </span>
            </div>
          </div>

          <div className="setting-row">
            <div className="setting-info">
              <strong>Humanize & Mix</strong>
              <span>Natural vibrato relaxation and wet mix percentage</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5 }}>
                Hum {settings.defaultHumanize}%
              </span>
              <input
                type="range"
                className="cer-slider"
                style={{ width: 90 }}
                min={0}
                max={100}
                value={settings.defaultHumanize}
                onChange={(e) => onUpdateSettings({ defaultHumanize: Number(e.target.value) })}
              />
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5 }}>
                Mix {settings.defaultAutoTuneMix}%
              </span>
              <input
                type="range"
                className="cer-slider"
                style={{ width: 90 }}
                min={0}
                max={100}
                value={settings.defaultAutoTuneMix}
                onChange={(e) => onUpdateSettings({ defaultAutoTuneMix: Number(e.target.value) })}
              />
            </div>
          </div>
        </div>

        {/* Local Storage & Backup */}
        <div className="settings-card">
          <div>
            <h2>Storage & Backup</h2>
            <p className="settings-card-sub">
              {stats.projectCount} {stats.projectCount === 1 ? 'project' : 'projects'} ·{' '}
              {stats.folderCount} {stats.folderCount === 1 ? 'folder' : 'folders'} ·{' '}
              {stats.audioCount} {stats.audioCount === 1 ? 'audio take' : 'audio takes'} · ~
              {formatBytes(stats.estimatedBytes)} stored locally
            </p>
          </div>
          <div className="setting-row">
            <div className="setting-info">
              <strong>Export Session Metadata Backup</strong>
              <span>Download JSON snapshot of all projects, folders, and settings</span>
            </div>
            <button className="btn-pill" onClick={onExportMetadataBackup}>
              <Download size={14} />
              Download JSON
            </button>
          </div>
          <div className="setting-row">
            <div className="setting-info">
              <strong>Restore Metadata Backup</strong>
              <span>Import a previously exported Sonex JSON backup file</span>
            </div>
            <button className="btn-pill" onClick={() => importInputRef.current?.click()}>
              <Upload size={14} />
              Import JSON
            </button>
          </div>
          <div className="setting-row">
            <div className="setting-info">
              <strong>Clean Unused Audio Buffers</strong>
              <span>Free disk space from deleted clips and tracks</span>
            </div>
            <button className="btn-pill" onClick={handlePruneStorage}>
              <Sparkles size={14} />
              Clean Storage
            </button>
          </div>
          {storageMsg && (
            <div style={{ fontSize: 12, color: '#0d9488', background: 'rgba(13,148,136,0.08)', padding: '8px 12px', borderRadius: 10 }}>
              {storageMsg}
            </div>
          )}
          <div className="setting-row">
            <div className="setting-info">
              <strong>Clear All Local Data</strong>
              <span>Deletes every project, folder, recording, and resets settings</span>
            </div>
            <button className="btn-pill danger" onClick={() => setConfirmReset(true)}>
              <Trash2 size={14} />
              Reset Studio
            </button>
          </div>
        </div>
      </div>

      {confirmReset && (
        <div className="modal-backdrop" onClick={() => setConfirmReset(false)}>
          <div className="modal-card narrow" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>Reset all Sonex data?</h3>
            </div>
            <div className="modal-body">
              <p style={{ margin: 0, color: '#5d6470' }}>
                This permanently removes all projects, folders, recorded vocal takes, and custom settings from this browser. Export your WAV stems first if you want to keep them.
              </p>
            </div>
            <div className="modal-foot">
              <button className="btn-pill" onClick={() => setConfirmReset(false)}>
                Cancel
              </button>
              <button
                className="btn-coral"
                style={{ background: '#dc2626' }}
                onClick={() => {
                  onResetAllData();
                  setConfirmReset(false);
                }}
              >
                Clear Everything
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
