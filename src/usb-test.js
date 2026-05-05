import fs from "node:fs";
import fsp from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { performance } from "node:perf_hooks";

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

  return {
    filePath,
    fileName: path.basename(filePath),
    sizeBytes: stat.size,
    sizeMb,
    readMs,
    throughputMbps: readMs > 0 ? sizeMb / (readMs / 1000) : 0
  };
}

function summarize(samples, completed, total) {
  const readTimes = samples.map((sample) => sample.readMs).sort((a, b) => a - b);
  const throughputs = samples.map((sample) => sample.throughputMbps).sort((a, b) => a - b);
  const p95Ms = percentile(readTimes, 0.95);
  const medianMs = percentile(readTimes, 0.5);
  const minThroughputMbps = throughputs[0] ?? 0;
  const slowReads = samples.filter((sample) => sample.readMs >= 1800).length;
  const health = healthFor({ samples: samples.length, p95Ms, minThroughputMbps, slowReads });

  return {
    completed,
    total,
    percent: progressFor(completed, total),
    samples: samples.length,
    averageReadMs: average(readTimes),
    medianReadMs: medianMs,
    p95ReadMs: p95Ms,
    minThroughputMbps,
    maxReadMs: readTimes.at(-1) ?? 0,
    slowReads,
    health
  };
}

function healthFor({ samples, p95Ms, minThroughputMbps, slowReads }) {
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
      detail: `Read ${samples} file${samples === 1 ? "" : "s"}; keep going for a more reliable distribution.`
    };
  }

  if (p95Ms <= 700 && minThroughputMbps >= 18 && slowReads === 0) {
    return {
      label: "CDJ ready",
      level: "great",
      detail: "Reads are consistently quick for loading full audio files."
    };
  }

  if (p95Ms <= 1400 && minThroughputMbps >= 8) {
    return {
      label: "Usable, watch it",
      level: "ok",
      detail: "Most reads are fine, but there is enough drag to keep testing before a serious gig."
    };
  }

  return {
    label: "Replace or reformat",
    level: "bad",
    detail: "Slow tail latency suggests this drive may hang while browsing or loading on CDJs."
  };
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
