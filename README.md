# SynQ

Production-ready, browser-based multi-track vocal recording studio with **real-time & offline Auto-Tune pitch correction**, **automatic musical key detection**, **studio noise gate & channel strip**, **master bus fader/limiter**, **full Projects & Folders CRUD**, **uncompressed 32-bit float PCM capture**, and **lossless 16/24/32-bit WAV stem exportation**.

Built with zero bloat — just a clean, tactile recording studio for laying down vocals over instrumentals and exporting master-quality stems.

## Features

- **Instrumental + Multi-Track Vocal Recording**
  - Import WAV, MP3, FLAC, M4A, or OGG instrumentals via file picker or drag-and-drop anywhere on the studio.
  - Optional locally synthesized **Demo Beat** (A Minor · 96 BPM) to test immediately.
  - Add, rename, reorder, duplicate, mute, solo, record-arm, live monitor, adjust volume/pan (double-click to reset), and delete tracks.
  - Live crimson waveform drawing during recording (throttled cleanly to ~30 fps for dropout-free audio) + **Raw Studio Mic Mode** (disables browser echo cancellation, noise suppression, and auto gain control).
  - Uncompressed **32-bit float PCM** recording via `AudioWorklet` (no lossy Opus/WebM compression).
  - Count-in timer with accurate `AudioContext` scheduling and safe cancellation.
  - Interactive **Waveform Trimmer Card** with draggable trim pins, gain, fade-in/fade-out, split at playhead, duplicate, and delete.

- **Real-Time & Offline Auto-Tune + Key Detection**
  - Circular **12-note pitch wheel** around a live pulsing waveform orb.
  - One-click **Detect Key** analyzes any imported instrumental using a Goertzel chromagram and Krumhansl-Schmuckler tonal profiles.
  - Tap any pitch class on the ring to lock or unlock notes in the scale, plus **Reset Scale** and **Apply Key/Scale to All Tracks**.
  - YIN pitch detection with parabolic interpolation, smoothed grain windows (zero zipper clicks), unvoiced hangover release, **Transpose (`-12` to `+12` semitones)**, Retune speed (`0 ms` hard snap → `120 ms` natural), Humanize (vibrato relaxation), Mix (Dry/Wet), Bypass toggle, **Live Monitor** button, and track-filtered scrolling pitch contour trace.
  - Offline **TD-PSOLA** pitch correction (chunked async, gapless windowing, cached per export) for ultra-clean stem exports.

- **Mixing Console, Noise Gate & Master Bus**
  - Vertical multi-track mixer with live stereo LED meters, **double-click reset**, and **post-fader FX sends** so mute/solo/fader-down cleanly silence reverb & delay tails.
  - Real-time **Noise Gate** `AudioWorklet` with hysteresis (matched identically in offline stem export).
  - Direct controls for Input Trim, High-Pass Low-Cut filter, 3-Band EQ, Compressor (with live gain-reduction meter), Space Reverb send, and tempo-synced Echo Delay send.
  - **Master Bus** with volume fader, clickable clip reset, and toggleable `-0.8 dBFS` brickwall safety limiter.

- **Lossless Stem Exportation**
  - Export **24-bit PCM WAV** (Studio Master), **32-bit Float WAV** (infinite headroom), or **16-bit PCM WAV** (TPDF dithered).
  - Export **Raw (Dry) Vocal Stems** (untouched mic audio for mixing engineers), **Tuned Vocal Stems** (Auto-Tune + Noise Gate + channel chain baked in), **Instrumental Stem** (unity gain), and **Full Stereo Mixdown**.
  - In-modal **audition preview** with Peak & RMS dBFS readouts before downloading.
  - Individual WAV downloads or **one-click ZIP bundle** of all time-aligned stems.

- **Full Local CRUD, Backup & Settings (IndexedDB)**
  - Automatic one-time migration from legacy `astra-studio-lista-db` to `synq-studio-db`.
  - **Projects & Folders CRUD**: Create, open, rename, move, color-code, favorite, archive/unarchive, duplicate (with audio buffers), and delete.
  - **Settings**: Microphone selector, live dBFS input test meter with clip alert, Raw Studio Mic Mode, Mono/Stereo capture, **measured browser latency readout** with one-click apply, defaults, **JSON backup export & restore**, **Clean Unused Audio Buffers**, and full studio reset.
  - React `ErrorBoundary`, `beforeunload` recording/saving guard, and installable Web App Manifest (`manifest.json`).

## Keyboard Shortcuts (Inside Studio)

| Shortcut | Action |
| --- | --- |
| `Space` | Play / Pause |
| `R` | Record / Stop (or Cancel Count-In) |
| `Enter` / `Home` | Return to Start |
| `L` | Toggle Loop Region |
| `C` | Toggle Metronome Click |
| `M` | Mute / Unmute Selected Track |
| `S` | Split Selected Clip at Playhead |
| `1 / 2 / 3` | Switch Tracks / Auto-Tune / Mix & FX |
| `Ctrl/Cmd + Z` | Undo |
| `Ctrl/Cmd + Shift + Z` | Redo |
| `Delete` / `Backspace` | Delete Selected Clip |
| `Esc` | Close Modal |

## Development & Verification

```bash
npm install
npm run dev
```

Check lint, tests, and production build:

```bash
npm run lint
npm test
npm run build
```
