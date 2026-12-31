# Astra Studio Lista

Focused, browser-based multi-track vocal recording studio with **real-time Auto-Tune pitch correction**, **full Projects & Folders CRUD**, **uncompressed 32-bit float PCM capture**, and **lossless WAV stem exportation**.

Built with zero presets and zero bloat — just a clean, tactile recording studio built for laying down vocals over instrumentals and exporting master-quality stems.

## Features

- **Instrumental + Multi-Track Vocal Recording**
  - Import WAV, MP3, FLAC, M4A, or OGG instrumentals via file picker or drag-and-drop anywhere on the studio.
  - Optional locally synthesized **Demo Beat** (A Minor · 96 BPM) to test immediately.
  - Add, rename, reorder, duplicate, mute, solo, record-arm, monitor, adjust volume/pan, and delete tracks.
  - Live crimson waveform drawing during recording + **Raw Studio Mic Mode** (disables browser echo cancellation, noise suppression, and auto gain control).
  - Uncompressed **32-bit float PCM** recording via `AudioWorklet` (no lossy Opus/WebM compression).
  - Interactive **Waveform Trimmer Card** with draggable trim pins, gain, fade-in/fade-out, split at playhead, duplicate, and delete.

- **Real-Time & Offline Auto-Tune**
  - Circular **12-note pitch wheel** around a live pulsing waveform orb.
  - Tap any pitch class on the ring to lock or unlock notes in the scale.
  - YIN pitch detection with parabolic interpolation + pitch-period-scaled real-time `AudioWorklet` tuning for low-latency monitoring.
  - Offline **TD-PSOLA** pitch correction for ultra-clean stem exports.
  - Retune speed (`0 ms` hard snap → `120 ms` natural), Humanize (vibrato relaxation), Mix (Dry/Wet), Bypass toggle, and live scrolling pitch contour trace.

- **Lossless Stem Exportation**
  - Export **24-bit PCM WAV** (Studio Master), **32-bit Float WAV** (infinite headroom), or **16-bit PCM WAV** (TPDF dithered).
  - Export **Raw (Dry) Vocal Stems** (untouched mic audio for mixing engineers), **Tuned Vocal Stems** (Auto-Tune + channel chain baked in), **Instrumental Stem**, and **Full Stereo Mixdown**.
  - Unity lossless or `-1.0 dBFS` normalization, optional `-0.5 dBFS` true-peak safety limiter on mixdowns.
  - Individual WAV downloads or **one-click ZIP bundle** of all time-aligned stems.

- **Direct Channel Strip & Mixer (Zero Presets)**
  - Vertical multi-track mixer with live stereo LED meters and master true-peak safety limiter.
  - Direct controls for Input Trim, High-Pass Low-Cut filter, 3-Band EQ, Compressor, Space Reverb send, and tempo-synced Echo Delay send.

- **Full Local CRUD & Settings (IndexedDB)**
  - **Projects CRUD**: Create, open, rename, move to folder, change vinyl sleeve color, favorite, archive/unarchive, duplicate (including audio buffers), and delete.
  - **Folders CRUD**: Create, rename, color-code, and delete.
  - **All Settings**: Microphone selector, live input test meter, Raw Studio Mic Mode, Mono/Stereo capture, Latency Compensation (`0–250 ms`), default sample rate / bit depth / BPM / count-in / Auto-Tune defaults, JSON metadata backup export, and full studio reset.

## Keyboard Shortcuts (Inside Studio)

| Shortcut | Action |
| --- | --- |
| `Space` | Play / Pause |
| `R` | Record / Stop Recording |
| `Enter` / `Home` | Return to Start |
| `L` | Toggle Loop Region |
| `C` | Toggle Metronome Click |
| `S` | Split Selected Clip at Playhead |
| `Ctrl/Cmd + Z` | Undo |
| `Ctrl/Cmd + Shift + Z` | Redo |
| `Delete` / `Backspace` | Delete Selected Clip |

## Local Development

```bash
npm install
npm run dev
```

Build for production:

```bash
npm run build
```
