# Sonex v2.0 Beta

**Zero-lag vocal recording studio for desktop, tablet, and mobile** — built with a tactile hardware-inspired ceramic light UI, non-destructive **Melodyne-style pitch editor**, ultra-low-latency **real-time Auto-Tune**, key detection, noise gate, mixing console, and lossless **16 / 24 / 32-bit float WAV stem export**.

## What's New in Sonex v2.0 Beta
- **Rebranded to Sonex** with seamless automatic one-time IndexedDB migration (`astra-studio-lista-db` / `synq-studio-db` → `sonex-studio-db`).
- **Zero-Lag Audio & UI Engine**:
  - **Imperative 60fps playhead & track meters**: GPU-composited `translate3d` playhead and direct DOM meter updates eliminate full-tree React re-renders during playback/recording.
  - **WeakMap Waveform Peak Mipmap Cache** (`src/audio/peakCache.ts`): O(pixels) waveform drawing at any zoom level.
  - **Optimized AudioWorklets**: Strict fast-path bypass, silence gating, zero heap allocations inside `process()`, stride-2 YIN pitch tracking (~4× faster CPU), and batched 1024-sample lossless PCM recording transfers.
  - **Persistent IndexedDB Connection** & cached reverb impulse responses.
  - **Single-authority loop wrapping** inside the audio scheduler (pure `getCurrentTime()`).
- **Melodyne Pitch Editor (`src/components/MelodyneView.tsx` + `src/audio/melodyneEngine.ts`)**:
  - Detects vocal recordings into draggable note blobs with real-time contour curves.
  - Full **Pitch**, **Drift**, **Vibrato/Modulation**, **Gain**, **Split**, and **Formant Tilt** editing.
  - **Correct Pitch Macro** drawer with scale snapping and instant audition tones.
  - Clickable vertical piano roll, double-tap snap-to-scale, and non-destructive background **TD-PSOLA** playback & stem export rendering.
- **Full Tablet & Mobile Touch Experience**:
  - `100dvh` safe-area layout, `overscroll-behavior: none`, `touch-action: none` drag guards, and Pointer Events across timeline, clips, trim pins, loop handles, and Melodyne blobs.
  - Two-finger **pinch-to-zoom** on the timeline, collapsible compact track headers on phones, enlarged coarse-pointer hit targets, and native-feeling bottom-sheet modals.
  - Responsive percentage-scaled **Auto-Tune pitch wheel**.

## Verification
```bash
npm test      # Unit tests for pitchMath, wavEncoder, keyDetector, offlineAutotune, melodyneEngine, peakCache
npm run lint  # Zero warnings / errors via oxlint
npm run build # Production TypeScript + Vite build
```

## Keyboard Shortcuts (Studio)
- `Space` — Play / Pause
- `R` — Record / Stop (or Cancel Count-In)
- `1 / 2 / 3 / 4` — Switch `Tracks` / `Melodyne` / `Auto-Tune` / `Mix & FX`
- `S` — Split selected clip at playhead
- `L` — Toggle Loop · `C` — Toggle Click · `M` — Mute selected track
- `Ctrl/Cmd + Z` / `Ctrl/Cmd + Shift + Z` — Undo / Redo
