import fs from "node:fs/promises";
import path from "node:path";
import { parseFile } from "music-metadata";

const AUDIO_EXTENSIONS = new Set([
  ".aac",
  ".aif",
  ".aiff",
  ".alac",
  ".flac",
  ".m4a",
  ".mp3",
  ".ogg",
  ".opus",
  ".wav",
  ".wave",
  ".wma"
]);

const LOSSLESS_CODECS = ["flac", "alac", "pcm", "wav", "aiff", "aif"];
const LOSSY_CODECS = ["mp3", "aac", "ogg", "opus", "wma", "vorbis"];

export async function analyzeFolder(folderPath) {
  const files = await collectAudioFiles(folderPath);
  const tracks = [];

  for (const filePath of files) {
    tracks.push(await analyzeTrack(filePath));
  }

  tracks.sort((a, b) => a.filePath.localeCompare(b.filePath));
  return {
    folderPath,
    generatedAt: new Date().toISOString(),
    tracks,
    summary: summarize(tracks)
  };
}

async function collectAudioFiles(folderPath) {
  const found = [];

  async function walk(currentPath) {
    const entries = await fs.readdir(currentPath, { withFileTypes: true });

    for (const entry of entries) {
      const fullPath = path.join(currentPath, entry.name);

      if (entry.isDirectory()) {
        if (!entry.name.startsWith(".")) {
          await walk(fullPath);
        }
        continue;
      }

      if (entry.isFile() && AUDIO_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
        found.push(fullPath);
      }
    }
  }

  await walk(folderPath);
  return found;
}

async function analyzeTrack(filePath) {
  try {
    const stat = await fs.stat(filePath);
    const metadata = await parseFile(filePath, {
      duration: true,
      skipCovers: true,
      skipPostHeaders: true
    });
    const technical = normalizeTechnicalMetadata(metadata, stat.size, filePath);
    const assessment = scoreTrack(technical);

    return {
      filePath,
      fileName: path.basename(filePath),
      artist: metadata.common.artist ?? "",
      title: metadata.common.title ?? path.basename(filePath, path.extname(filePath)),
      album: metadata.common.album ?? "",
      ...technical,
      ...assessment,
      error: null
    };
  } catch (error) {
    return {
      filePath,
      fileName: path.basename(filePath),
      title: path.basename(filePath, path.extname(filePath)),
      artist: "",
      album: "",
      codec: "unknown",
      container: path.extname(filePath).slice(1).toUpperCase(),
      bitrateKbps: null,
      sampleRate: null,
      bitDepth: null,
      channels: null,
      durationSeconds: null,
      sizeBytes: null,
      isLossless: false,
      isLossy: false,
      score: 0,
      tier: "Could not read",
      system: "Unknown",
      notes: ["Metadata parser could not read this file."],
      error: error instanceof Error ? error.message : String(error)
    };
  }
}

function normalizeTechnicalMetadata(metadata, sizeBytes, filePath) {
  const format = metadata.format;
  const codec = normalizeCodec(format.codec, filePath);
  const durationSeconds = numberOrNull(format.duration);
  const bitrate = numberOrNull(format.bitrate);
  const derivedBitrate =
    !bitrate && durationSeconds && durationSeconds > 0
      ? Math.round((sizeBytes * 8) / durationSeconds)
      : bitrate;

  return {
    codec,
    container: (format.container ?? path.extname(filePath).slice(1)).toUpperCase(),
    bitrateKbps: derivedBitrate ? Math.round(derivedBitrate / 1000) : null,
    sampleRate: numberOrNull(format.sampleRate),
    bitDepth: numberOrNull(format.bitsPerSample),
    channels: numberOrNull(format.numberOfChannels),
    durationSeconds,
    sizeBytes,
    isLossless: isLossless(codec, format.lossless),
    isLossy: isLossy(codec, format.lossless)
  };
}

function normalizeCodec(codec, filePath) {
  const raw = (codec || path.extname(filePath).slice(1) || "unknown").toLowerCase();

  if (raw.includes("mpeg") || raw.includes("mp3")) {
    return "MP3";
  }
  if (raw.includes("aac")) {
    return "AAC";
  }
  if (raw.includes("flac")) {
    return "FLAC";
  }
  if (raw.includes("alac")) {
    return "ALAC";
  }
  if (raw.includes("pcm") || raw.includes("wave") || raw.includes("wav")) {
    return "PCM/WAV";
  }
  if (raw.includes("aiff") || raw.includes("aif")) {
    return "AIFF";
  }
  if (raw.includes("opus")) {
    return "Opus";
  }
  if (raw.includes("vorbis") || raw.includes("ogg")) {
    return "Ogg Vorbis";
  }
  if (raw.includes("wma")) {
    return "WMA";
  }

  return raw.toUpperCase();
}

function scoreTrack(track) {
  const notes = [];
  let score = 50;

  if (track.isLossless) {
    score += 35;
    notes.push("Lossless source.");
  } else if (track.isLossy) {
    score += 5;
    notes.push("Lossy source; inspect low-end and cymbals before big rooms.");
  } else {
    notes.push("Codec quality is unknown.");
  }

  if (track.sampleRate >= 44100) {
    score += 10;
  } else if (track.sampleRate) {
    score -= 15;
    notes.push(`Sample rate is ${track.sampleRate} Hz, below club-standard 44.1 kHz.`);
  } else {
    score -= 5;
    notes.push("Sample rate is missing.");
  }

  if (track.bitDepth >= 24) {
    score += 8;
    notes.push("24-bit or better.");
  } else if (track.bitDepth >= 16) {
    score += 4;
  }

  if (track.bitrateKbps) {
    if (track.isLossless && track.bitrateKbps >= 700) {
      score += 7;
    } else if (track.isLossy && track.bitrateKbps >= 320) {
      score += 20;
      notes.push("High-bitrate lossy encode.");
    } else if (track.isLossy && track.bitrateKbps >= 256) {
      score += 10;
      notes.push("Acceptable lossy bitrate for many club contexts.");
    } else if (track.isLossy && track.bitrateKbps >= 192) {
      score -= 10;
      notes.push("Marginal lossy bitrate; likely exposed on large PA systems.");
    } else if (track.isLossy) {
      score -= 25;
      notes.push("Low lossy bitrate; avoid for large systems.");
    }
  } else {
    score -= 8;
    notes.push("Bitrate is missing.");
  }

  if (track.channels && track.channels < 2) {
    score -= 8;
    notes.push("Mono or single-channel file.");
  }

  score = Math.max(0, Math.min(100, Math.round(score)));

  return {
    score,
    ...tierForScore(score, track),
    notes
  };
}

function tierForScore(score, track) {
  if (score >= 90) {
    return {
      tier: "Festival ready",
      system: "Large festival / proper line array"
    };
  }
  if (score >= 78) {
    return {
      tier: "Club ready",
      system: "Club rig / medium outdoor"
    };
  }
  if (score >= 62) {
    return {
      tier: "Small-rig safe",
      system: "Bars, lounges, tiny outdoor raves"
    };
  }
  if (score >= 45) {
    return {
      tier: "Preview only",
      system: "Headphones / background / emergency use"
    };
  }
  return {
    tier: track.error ? "Could not read" : "Do not play out",
    system: track.error ? "Unknown" : "Find a better source"
  };
}

function summarize(tracks) {
  const byTier = tracks.reduce((acc, track) => {
    acc[track.tier] = (acc[track.tier] ?? 0) + 1;
    return acc;
  }, {});

  return {
    totalTracks: tracks.length,
    averageScore: tracks.length
      ? Math.round(tracks.reduce((sum, track) => sum + track.score, 0) / tracks.length)
      : 0,
    byTier
  };
}

function isLossless(codec, metadataLossless) {
  if (metadataLossless === true) {
    return true;
  }

  const normalized = codec.toLowerCase();
  return LOSSLESS_CODECS.some((candidate) => normalized.includes(candidate));
}

function isLossy(codec, metadataLossless) {
  if (metadataLossless === false) {
    return true;
  }

  const normalized = codec.toLowerCase();
  return LOSSY_CODECS.some((candidate) => normalized.includes(candidate));
}

function numberOrNull(value) {
  return Number.isFinite(value) ? value : null;
}
