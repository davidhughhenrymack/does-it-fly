import fs from "node:fs";
import fsp from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { performance } from "node:perf_hooks";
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

const READ_CHUNK_BYTES = 1024 * 1024;
const MIN_RELIABLE_SAMPLES = 12;
const HEALTHY_LOAD_SECONDS_PER_AUDIO_HOUR = 4;
const WATCH_LOAD_SECONDS_PER_AUDIO_HOUR = 8;
const MIN_HEALTHY_READ_BUDGET_MS = 1000;
const MIN_WATCH_READ_BUDGET_MS = 2000;

export class UsbReadTestRunner {
  #tests = new Map();

  start({ folderPath, window }) {
    const testId = randomUUID();
    const state = {
      id: testId,
      folderPath,
      paused: false,
      stopped: false,
      status: "scanning"
    };

    this.#tests.set(testId, state);
    void this.#run(state, window);
    return { testId };
  }

  pause(testId) {
    const state = this.#tests.get(testId);
    if (state) {
      state.paused = true;
      state.status = "paused";
    }
  }

  resume(testId) {
    const state = this.#tests.get(testId);
    if (state) {
      state.paused = false;
      state.status = "running";
    }
  }

  stop(testId) {
    const state = this.#tests.get(testId);
    if (state) {
      state.stopped = true;
      state.status = "stopping";
    }
  }

  async #run(state, window) {
    try {
      send(window, "usb:test-status", {
        testId: state.id,
        status: "scanning",
        message: "Scanning audio files on the drive..."
      });

      const files = shuffle(await collectAudioFiles(state.folderPath));
      const results = [];

      send(window, "usb:test-started", {
        testId: state.id,
        folderPath: state.folderPath,
        totalFiles: files.length
      });

      for (let index = 0; index < files.length; index += 1) {
        if (state.stopped) {
          break;
        }

        while (state.paused && !state.stopped) {
          await delay(150);
        }

        if (state.stopped) {
          break;
        }

        state.status = "running";
        const result = await measureFullFileRead(files[index]);
        results.push(result);

        send(window, "usb:test-sample", {
          testId: state.id,
          sample: result,
          progress: progressFor(index + 1, files.length),
          summary: summarize(results, index + 1, files.length)
        });
      }

      const stoppedEarly = state.stopped;
      const summary = summarize(results, results.length, files.length);

      send(window, "usb:test-complete", {
        testId: state.id,
        stoppedEarly,
        samples: results,
        summary
      });
    } catch (error) {
      send(window, "usb:test-error", {
        testId: state.id,
        message: error instanceof Error ? error.message : String(error)
      });
    } finally {
      this.#tests.delete(state.id);
    }
  }
}

async function collectAudioFiles(folderPath) {
  const found = [];

  async function walk(currentPath) {
    const entries = await fsp.readdir(currentPath, { withFileTypes: true });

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

async function measureFullFileRead(filePath) {
  const stat = await fsp.stat(filePath);
  const startedAt = performance.now();
  let bytesRead = 0;

  await new Promise((resolve, reject) => {
    const stream = fs.createReadStream(filePath, {
      highWaterMark: READ_CHUNK_BYTES
    });

    stream.on("data", (chunk) => {
      bytesRead += chunk.length;
    });
    stream.on("error", reject);
    stream.on("end", resolve);
  });

  const readMs = performance.now() - startedAt;
  const sizeMb = bytesRead / (1024 * 1024);
  const durationSeconds = await readDurationSeconds(filePath);
  const ratio = ratioFor({ readMs, durationSeconds });

  return {
    filePath,
    fileName: path.basename(filePath),
    sizeBytes: stat.size,
    sizeMb,
    durationSeconds,
    readMs,
    throughputMbps: readMs > 0 ? sizeMb / (readMs / 1000) : 0,
    ...ratio
  };
}

function summarize(samples, completed, total) {
  const readTimes = samples.map((sample) => sample.readMs).sort((a, b) => a - b);
  const throughputs = samples.map((sample) => sample.throughputMbps).sort((a, b) => a - b);
  const ratioValues = samples
    .map((sample) => sample.loadSecondsPerAudioHour)
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const p95Ms = percentile(readTimes, 0.95);
  const medianMs = percentile(readTimes, 0.5);
  const minThroughputMbps = throughputs[0] ?? 0;
  const slowReads = samples.filter((sample) => sample.readMs >= 2000).length;
  const overHealthyBudget = samples.filter((sample) => sample.overHealthyBudget).length;
  const overWatchBudget = samples.filter((sample) => sample.overWatchBudget).length;
  const p95LoadSecondsPerAudioHour = percentile(ratioValues, 0.95);
  const health = healthFor({
    samples: samples.length,
    ratioSamples: ratioValues.length,
    p95LoadSecondsPerAudioHour,
    minThroughputMbps,
    overHealthyBudget,
    overWatchBudget
  });

  return {
    completed,
    total,
    percent: progressFor(completed, total),
    samples: samples.length,
    averageReadMs: average(readTimes),
    medianReadMs: medianMs,
    p95ReadMs: p95Ms,
    p95LoadSecondsPerAudioHour,
    minThroughputMbps,
    maxReadMs: readTimes.at(-1) ?? 0,
    slowReads,
    overHealthyBudget,
    overWatchBudget,
    health
  };
}

function healthFor({
  samples,
  ratioSamples,
  p95LoadSecondsPerAudioHour,
  minThroughputMbps,
  overHealthyBudget,
  overWatchBudget
}) {
  if (samples === 0) {
    return {
      label: "Waiting for samples",
      level: "unknown",
      detail: "No files have been read yet."
    };
  }

  if (samples < MIN_RELIABLE_SAMPLES) {
    return {
      label: "Warming up",
      level: "unknown",
      detail: `Read ${samples} file${samples === 1 ? "" : "s"}; keep going for a more reliable distribution. Health now accounts for track length, so a long WAV is judged by load time per hour of audio rather than raw seconds alone.`
    };
  }

  if (ratioSamples === 0) {
    return {
      label: "Duration unavailable",
      level: "unknown",
      detail: "The test could read files, but could not determine enough track durations to compare load time against audio length."
    };
  }

  if (
    p95LoadSecondsPerAudioHour <= HEALTHY_LOAD_SECONDS_PER_AUDIO_HOUR &&
    minThroughputMbps >= 18 &&
    overHealthyBudget === 0
  ) {
    return {
      label: "CDJ ready",
      level: "great",
      detail: `Reads are consistently quick for loading full audio files. The slowest tail is about ${formatSeconds(p95LoadSecondsPerAudioHour)} of load time per hour of audio, at or under the ${HEALTHY_LOAD_SECONDS_PER_AUDIO_HOUR}s/hour target.`
    };
  }

  if (
    p95LoadSecondsPerAudioHour <= WATCH_LOAD_SECONDS_PER_AUDIO_HOUR &&
    minThroughputMbps >= 8 &&
    overWatchBudget <= Math.max(1, Math.floor(samples * 0.1))
  ) {
    return {
      label: "Usable, watch it",
      level: "ok",
      detail: `Most reads are acceptable for their track length, but the tail is around ${formatSeconds(p95LoadSecondsPerAudioHour)} of load time per hour of audio. Keep testing before a serious gig, especially if this USB has lots of folders or very large WAVs.`
    };
  }

  return {
    label: "Replace or reformat",
    level: "bad",
    detail: `This does not mean every read over 2 seconds is bad. A very long WAV can reasonably take a few seconds; for example, roughly 4 seconds to load 1 hour of audio is within target. This result means the drive is slow after normalizing for track length: the p95 sample is about ${formatSeconds(p95LoadSecondsPerAudioHour)} of load time per hour of audio, with ${overWatchBudget} file${overWatchBudget === 1 ? "" : "s"} beyond the watch budget. That pattern points to tail latency from a tired USB stick, fragmented or awkward filesystem layout, a weak controller, or media errors. On CDJs it may show up as sluggish browsing, long loading waits, or unreliable behavior under set pressure. Back up the music, reformat the drive, copy the library fresh, and retest; if the ratio is still high, replace the stick.`
  };
}

async function readDurationSeconds(filePath) {
  try {
    const metadata = await parseFile(filePath, {
      duration: true,
      skipCovers: true,
      skipPostHeaders: true
    });

    return Number.isFinite(metadata.format.duration) ? metadata.format.duration : null;
  } catch {
    return null;
  }
}

function ratioFor({ readMs, durationSeconds }) {
  if (!durationSeconds || durationSeconds <= 0) {
    return {
      healthyReadBudgetMs: null,
      watchReadBudgetMs: null,
      loadSecondsPerAudioHour: null,
      overHealthyBudget: false,
      overWatchBudget: false
    };
  }

  const healthyReadBudgetMs = Math.max(
    MIN_HEALTHY_READ_BUDGET_MS,
    durationSeconds * (HEALTHY_LOAD_SECONDS_PER_AUDIO_HOUR / 3600) * 1000
  );
  const watchReadBudgetMs = Math.max(
    MIN_WATCH_READ_BUDGET_MS,
    durationSeconds * (WATCH_LOAD_SECONDS_PER_AUDIO_HOUR / 3600) * 1000
  );

  return {
    healthyReadBudgetMs,
    watchReadBudgetMs,
    loadSecondsPerAudioHour: (readMs / 1000 / durationSeconds) * 3600,
    overHealthyBudget: readMs > healthyReadBudgetMs,
    overWatchBudget: readMs > watchReadBudgetMs
  };
}

function formatSeconds(value) {
  if (!Number.isFinite(value)) {
    return "unknown";
  }

  return `${value.toFixed(value >= 10 ? 1 : 2)}s`;
}

function percentile(sortedValues, percentileValue) {
  if (sortedValues.length === 0) {
    return 0;
  }

  const index = Math.ceil(sortedValues.length * percentileValue) - 1;
  return sortedValues[Math.max(0, Math.min(index, sortedValues.length - 1))];
}

function average(values) {
  if (values.length === 0) {
    return 0;
  }

  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function progressFor(completed, total) {
  if (total === 0) {
    return 0;
  }

  return Math.round((completed / total) * 100);
}

function shuffle(values) {
  const shuffled = [...values];

  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [shuffled[index], shuffled[swapIndex]] = [shuffled[swapIndex], shuffled[index]];
  }

  return shuffled;
}

function send(window, channel, payload) {
  if (!window.isDestroyed()) {
    window.webContents.send(channel, payload);
  }
}

function delay(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
