# Does It Fly

macOS desktop utility for DJs who want a fast read on whether a folder of music
files will hold up on different sound systems.

## What it does

- Opens as a desktop app, no Xcode required.
- Lets you choose a folder of audio files.
- Recursively scans common DJ formats: MP3, AAC/M4A, WAV, AIFF, FLAC, ALAC,
  Ogg/Opus, and WMA.
- Scores every track from 0-100 and labels it as:
  - Festival ready
  - Club ready
  - Small-rig safe
  - Preview only
  - Do not play out
- Runs a USB / CDJ speed test by sampling audio files from a drive and reading
  each entire file from disk.
- Progressively updates a progress bar, health estimate, per-file read list,
  and read-time distribution graph.
- Lets you pause/resume or stop the USB test early once you have enough samples.
- Exports CSV or JSON reports.

## Run it

```sh
npm install
npm start
```

## Build a macOS app

```sh
npm run dist:mac
```

The packaged app will be written to `dist/`.

## How scoring works

This first pass is metadata-based. It checks codec, lossless/lossy status,
bitrate, sample rate, bit depth, and channels. It is useful for crate triage,
but it does not yet detect clipped masters, fake 320 kbps transcodes, weak
sub-bass, or harsh high-end artifacts.

Good next steps:

- Add optional `ffmpeg`/`ffprobe` analysis for LUFS, true peak, dynamic range,
  clipping, and spectrum rolloff.
- Add drag-and-drop folder support.
- Add sorting/filtering by score, format, and warnings.
- Add USB write tests and filesystem checks for deeper drive diagnostics.
- Add persistent calibration presets for "bar", "club", "outdoor", and
  "festival" playback contexts.
