const modeTabs = document.querySelectorAll(".tab");
const modePanels = document.querySelectorAll(".mode-panel");
const chooseButton = document.querySelector("#choose-folder");
const exportCsvButton = document.querySelector("#export-csv");
const exportJsonButton = document.querySelector("#export-json");
const folderLabel = document.querySelector("#folder-label");
const trackCount = document.querySelector("#track-count");
const averageScore = document.querySelector("#average-score");
const statusLabel = document.querySelector("#status-label");
const summary = document.querySelector("#summary");
const results = document.querySelector("#results");
const chooseUsbButton = document.querySelector("#choose-usb-folder");
const pauseUsbButton = document.querySelector("#pause-usb-test");
const stopUsbButton = document.querySelector("#stop-usb-test");
const usbFolderLabel = document.querySelector("#usb-folder-label");
const usbSamples = document.querySelector("#usb-samples");
const usbP95 = document.querySelector("#usb-p95");
const usbHealth = document.querySelector("#usb-health");
const usbStatus = document.querySelector("#usb-status");
const usbProgressLabel = document.querySelector("#usb-progress-label");
const usbProgressFill = document.querySelector("#usb-progress-fill");
const usbHealthDetail = document.querySelector("#usb-health-detail");
const usbMedian = document.querySelector("#usb-median");
const usbMax = document.querySelector("#usb-max");
const usbMinSpeed = document.querySelector("#usb-min-speed");
const usbHistogram = document.querySelector("#usb-histogram");
const usbResults = document.querySelector("#usb-results");
const slowResults = document.querySelector("#slow-results");
const slowPrevButton = document.querySelector("#slow-prev");
const slowNextButton = document.querySelector("#slow-next");
const slowPageLabel = document.querySelector("#slow-page-label");

const RECENT_READ_LIMIT = 10;
const SLOW_READ_THRESHOLD_MS = 2000;
const SLOW_READ_PAGE_SIZE = 30;

let currentReport = null;
let currentUsbTestId = null;
let usbPaused = false;
let usbSamplesData = [];
let slowReadsData = [];
let slowReadPage = 1;

modeTabs.forEach((tab) => {
  tab.addEventListener("click", () => {
    setMode(tab.dataset.mode);
  });
});

chooseButton.addEventListener("click", async () => {
  const folderPath = await window.doesItFly.chooseFolder();

  if (!folderPath) {
    return;
  }

  await analyze(folderPath);
});

exportCsvButton.addEventListener("click", async () => {
  if (!currentReport) {
    return;
  }

  const savedPath = await window.doesItFly.saveReport({
    defaultPath: "does-it-fly-report.csv",
    contents: toCsv(currentReport.tracks)
  });

  if (savedPath) {
    setStatus(`Saved CSV to ${savedPath}`);
  }
});

exportJsonButton.addEventListener("click", async () => {
  if (!currentReport) {
    return;
  }

  const savedPath = await window.doesItFly.saveReport({
    defaultPath: "does-it-fly-report.json",
    contents: JSON.stringify(currentReport, null, 2)
  });

  if (savedPath) {
    setStatus(`Saved JSON to ${savedPath}`);
  }
});

chooseUsbButton.addEventListener("click", async () => {
  const folderPath = await window.doesItFly.chooseFolder();

  if (!folderPath) {
    return;
  }

  await startUsbTest(folderPath);
});

pauseUsbButton.addEventListener("click", async () => {
  if (!currentUsbTestId) {
    return;
  }

  if (usbPaused) {
    await window.doesItFly.resumeUsbTest(currentUsbTestId);
    usbPaused = false;
    pauseUsbButton.textContent = "Pause";
    usbStatus.textContent = "Resuming after the current pause point...";
  } else {
    await window.doesItFly.pauseUsbTest(currentUsbTestId);
    usbPaused = true;
    pauseUsbButton.textContent = "Resume";
    usbStatus.textContent = "Paused. Resume or stop early when you have enough samples.";
  }
});

stopUsbButton.addEventListener("click", async () => {
  if (!currentUsbTestId) {
    return;
  }

  await window.doesItFly.stopUsbTest(currentUsbTestId);
  usbStatus.textContent = "Stopping after the current file read finishes...";
  stopUsbButton.disabled = true;
});

slowPrevButton.addEventListener("click", () => {
  if (slowReadPage > 1) {
    slowReadPage -= 1;
    renderSlowReads();
  }
});

slowNextButton.addEventListener("click", () => {
  const totalPages = getSlowReadPageCount();
  if (slowReadPage < totalPages) {
    slowReadPage += 1;
    renderSlowReads();
  }
});

window.doesItFly.onUsbTestEvent((channel, payload) => {
  if (payload.testId !== currentUsbTestId) {
    return;
  }

  if (channel === "usb:test-status") {
    usbStatus.textContent = payload.message;
  } else if (channel === "usb:test-started") {
    usbSamples.textContent = `0 / ${payload.totalFiles}`;
    usbResults.innerHTML =
      payload.totalFiles === 0
        ? `<tr class="empty"><td colspan="6">No supported audio files found.</td></tr>`
        : `<tr class="empty"><td colspan="6">Reading the first file...</td></tr>`;
    if (payload.totalFiles === 0) {
      finishUsbControls();
    }
  } else if (channel === "usb:test-sample") {
    renderUsbSample(payload.sample, payload.summary);
  } else if (channel === "usb:test-complete") {
    renderUsbSummary(payload.summary);
    drawHistogram(usbSamplesData);
    finishUsbControls();
    usbStatus.textContent = payload.stoppedEarly ? "Stopped early. Results are based on sampled files." : "Done.";
  } else if (channel === "usb:test-error") {
    finishUsbControls();
    usbStatus.textContent = payload.message;
  }
});

async function analyze(folderPath) {
  setBusy(true);
  folderLabel.textContent = folderPath;
  setStatus("Scanning files and reading audio metadata...");
  results.innerHTML = `<tr class="empty"><td colspan="6">Analyzing...</td></tr>`;
  summary.innerHTML = "";

  try {
    currentReport = await window.doesItFly.analyzeFolder(folderPath);
    renderReport(currentReport);
    setStatus("Done");
  } catch (error) {
    currentReport = null;
    results.innerHTML = `<tr class="empty"><td colspan="6">${escapeHtml(error.message)}</td></tr>`;
    setStatus("Analysis failed");
  } finally {
    setBusy(false);
  }
}

async function startUsbTest(folderPath) {
  usbSamplesData = [];
  slowReadsData = [];
  slowReadPage = 1;
  usbPaused = false;
  usbFolderLabel.textContent = folderPath;
  usbSamples.textContent = "0 / 0";
  usbP95.textContent = "-";
  usbHealth.textContent = "Scanning";
  usbMedian.textContent = "-";
  usbMax.textContent = "-";
  usbMinSpeed.textContent = "-";
  usbProgressLabel.textContent = "0%";
  usbProgressFill.style.width = "0%";
  usbHealthDetail.textContent = "Scanning for supported audio files...";
  usbResults.innerHTML = `<tr class="empty"><td colspan="6">Scanning files...</td></tr>`;
  renderSlowReads();
  drawHistogram([]);
  setUsbControls(true);

  try {
    const { testId } = await window.doesItFly.startUsbTest(folderPath);
    currentUsbTestId = testId;
  } catch (error) {
    currentUsbTestId = null;
    finishUsbControls();
    usbStatus.textContent = error.message;
  }
}

function renderReport(report) {
  trackCount.textContent = String(report.summary.totalTracks);
  averageScore.textContent = report.summary.totalTracks ? `${report.summary.averageScore}/100` : "-";
  exportCsvButton.disabled = report.tracks.length === 0;
  exportJsonButton.disabled = report.tracks.length === 0;

  renderSummary(report.summary.byTier);

  if (report.tracks.length === 0) {
    results.innerHTML = `<tr class="empty"><td colspan="6">No supported audio files found.</td></tr>`;
    return;
  }

  results.innerHTML = report.tracks
    .map((track) => {
      return `
        <tr>
          <td>
            <div class="track-title">${escapeHtml(displayTitle(track))}</div>
            <div class="track-meta">${escapeHtml(track.fileName)}</div>
          </td>
          <td>
            <span class="score ${scoreClass(track.score)}">${track.score}</span>
            <div class="track-meta">${escapeHtml(track.tier)}</div>
          </td>
          <td>${escapeHtml(track.system)}</td>
          <td>${escapeHtml(formatCodec(track))}</td>
          <td>${escapeHtml(formatRate(track))}</td>
          <td>${escapeHtml(track.notes.join(" "))}</td>
        </tr>
      `;
    })
    .join("");
}

function renderSummary(byTier) {
  const tiers = ["Festival ready", "Club ready", "Small-rig safe", "Preview only", "Do not play out", "Could not read"];

  summary.innerHTML = tiers
    .filter((tier) => byTier[tier])
    .map((tier) => {
      return `
        <article class="summary-card">
          <span>${escapeHtml(tier)}</span>
          <strong>${byTier[tier]}</strong>
        </article>
      `;
    })
    .join("");
}

function renderUsbSample(sample, testSummary) {
  usbSamplesData.push(sample);
  if (sample.readMs > SLOW_READ_THRESHOLD_MS) {
    slowReadsData.push(sample);
    slowReadPage = getSlowReadPageCount();
    renderSlowReads();
  }

  renderUsbSummary(testSummary);
  drawHistogram(usbSamplesData);
  renderRecentReads();
}

function renderRecentReads() {
  const recentSamples = usbSamplesData.slice(-RECENT_READ_LIMIT).toReversed();

  if (recentSamples.length === 0) {
    usbResults.innerHTML = `<tr class="empty"><td colspan="6">No files read yet.</td></tr>`;
    return;
  }

  usbResults.innerHTML = recentSamples.map(renderReadRow).join("");
}

function renderSlowReads() {
  const totalPages = getSlowReadPageCount();
  slowReadPage = totalPages === 0 ? 0 : Math.min(Math.max(slowReadPage, 1), totalPages);
  slowPageLabel.textContent = `Page ${slowReadPage} / ${totalPages}`;
  slowPrevButton.disabled = slowReadPage <= 1;
  slowNextButton.disabled = slowReadPage === 0 || slowReadPage >= totalPages;

  if (slowReadsData.length === 0) {
    slowResults.innerHTML = `<tr class="empty"><td colspan="6">No slow reads over 2 seconds yet.</td></tr>`;
    return;
  }

  const startIndex = (slowReadPage - 1) * SLOW_READ_PAGE_SIZE;
  const pageReads = slowReadsData.slice(startIndex, startIndex + SLOW_READ_PAGE_SIZE);
  slowResults.innerHTML = pageReads.map(renderReadRow).join("");
}

function renderReadRow(sample) {
  return `
    <tr>
      <td>
        <div class="track-title">${escapeHtml(sample.fileName)}</div>
        <div class="track-meta">${escapeHtml(sample.filePath)}</div>
      </td>
      <td>${formatMs(sample.readMs)}</td>
      <td>${formatDuration(sample.durationSeconds)}</td>
      <td>${formatLoadRatio(sample.loadSecondsPerAudioHour)}</td>
      <td>${formatSpeed(sample.throughputMbps)}</td>
      <td>${formatMb(sample.sizeMb)}</td>
    </tr>
  `;
}

function getSlowReadPageCount() {
  return Math.ceil(slowReadsData.length / SLOW_READ_PAGE_SIZE);
}

function renderUsbSummary(testSummary) {
  usbSamples.textContent = `${testSummary.completed} / ${testSummary.total}`;
  usbP95.textContent = testSummary.samples ? formatMs(testSummary.p95ReadMs) : "-";
  usbMedian.textContent = testSummary.samples ? formatMs(testSummary.medianReadMs) : "-";
  usbMax.textContent = testSummary.samples ? formatMs(testSummary.maxReadMs) : "-";
  usbMinSpeed.textContent = testSummary.samples ? formatSpeed(testSummary.minThroughputMbps) : "-";
  usbHealth.textContent = testSummary.health.label;
  usbHealth.className = `health-${testSummary.health.level}`;
  usbHealthDetail.textContent = testSummary.health.detail;
  usbProgressLabel.textContent = `${testSummary.percent}%`;
  usbProgressFill.style.width = `${testSummary.percent}%`;
}

function drawHistogram(samples) {
  const context = usbHistogram.getContext("2d");
  const { width, height } = usbHistogram;
  const padding = 34;
  const graphWidth = width - padding * 2;
  const graphHeight = height - padding * 2;

  context.clearRect(0, 0, width, height);
  context.fillStyle = "#15151b";
  context.fillRect(0, 0, width, height);

  context.strokeStyle = "rgba(255, 255, 255, 0.12)";
  context.lineWidth = 1;
  context.strokeRect(padding, padding, graphWidth, graphHeight);

  if (samples.length === 0) {
    context.fillStyle = "#918c84";
    context.font = "18px system-ui";
    context.fillText("Distribution appears as files are read", padding + 22, height / 2);
    return;
  }

  const readTimes = samples.map((sample) => sample.readMs);
  const maxMs = Math.max(1000, Math.ceil(Math.max(...readTimes) / 500) * 500);
  const binCount = Math.min(16, Math.max(6, Math.ceil(Math.sqrt(samples.length) * 2)));
  const bins = Array.from({ length: binCount }, () => 0);

  for (const ms of readTimes) {
    const binIndex = Math.min(binCount - 1, Math.floor((ms / maxMs) * binCount));
    bins[binIndex] += 1;
  }

  const maxBin = Math.max(...bins);
  const gap = 8;
  const barWidth = graphWidth / binCount - gap;

  bins.forEach((count, index) => {
    const barHeight = maxBin ? (count / maxBin) * (graphHeight - 34) : 0;
    const x = padding + index * (graphWidth / binCount) + gap / 2;
    const y = padding + graphHeight - barHeight;
    const gradient = context.createLinearGradient(0, y, 0, height - padding);
    gradient.addColorStop(0, "#ffca3a");
    gradient.addColorStop(1, "#ff7c43");
    context.fillStyle = gradient;
    context.fillRect(x, y, barWidth, barHeight);
  });

  context.fillStyle = "#aaa49b";
  context.font = "13px system-ui";
  context.fillText("0 ms", padding, height - 10);
  context.fillText(`${formatMs(maxMs)}`, width - padding - 72, height - 10);
  context.fillText(`${samples.length} samples`, padding, 22);
}

function setMode(mode) {
  modeTabs.forEach((tab) => {
    tab.classList.toggle("active", tab.dataset.mode === mode);
  });
  modePanels.forEach((panel) => {
    panel.classList.toggle("active", panel.id === `${mode}-mode`);
  });

  if (mode === "usb") {
    drawHistogram(usbSamplesData);
  }
}

function displayTitle(track) {
  if (track.artist && track.title) {
    return `${track.artist} - ${track.title}`;
  }

  return track.title || track.fileName;
}

function formatCodec(track) {
  const bits = [track.codec, track.container].filter(Boolean);
  if (track.isLossless) {
    bits.push("lossless");
  } else if (track.isLossy) {
    bits.push("lossy");
  }
  return bits.join(" / ");
}

function formatRate(track) {
  const parts = [];

  if (track.bitrateKbps) {
    parts.push(`${track.bitrateKbps} kbps`);
  }
  if (track.sampleRate) {
    parts.push(`${(track.sampleRate / 1000).toFixed(track.sampleRate % 1000 === 0 ? 0 : 1)} kHz`);
  }
  if (track.bitDepth) {
    parts.push(`${track.bitDepth}-bit`);
  }

  return parts.join(" / ") || "unknown";
}

function scoreClass(score) {
  if (score >= 90) {
    return "great";
  }
  if (score >= 78) {
    return "good";
  }
  if (score >= 62) {
    return "ok";
  }
  if (score >= 45) {
    return "warn";
  }
  return "bad";
}

function setBusy(isBusy) {
  chooseButton.disabled = isBusy;
  chooseButton.textContent = isBusy ? "Analyzing..." : "Choose Music Folder";
}

function setUsbControls(isRunning) {
  chooseUsbButton.disabled = isRunning;
  pauseUsbButton.disabled = !isRunning;
  stopUsbButton.disabled = !isRunning;
  pauseUsbButton.textContent = "Pause";
  usbPaused = false;
  usbStatus.textContent = isRunning ? "Starting CDJ-style read test..." : "Ready to simulate CDJ file loads.";
}

function finishUsbControls() {
  currentUsbTestId = null;
  chooseUsbButton.disabled = false;
  pauseUsbButton.disabled = true;
  stopUsbButton.disabled = true;
  pauseUsbButton.textContent = "Pause";
  usbPaused = false;
}

function setStatus(message) {
  statusLabel.textContent = message;
}

function toCsv(tracks) {
  const headers = [
    "artist",
    "title",
    "fileName",
    "score",
    "tier",
    "system",
    "codec",
    "container",
    "bitrateKbps",
    "sampleRate",
    "bitDepth",
    "channels",
    "notes",
    "filePath"
  ];
  const rows = tracks.map((track) =>
    headers.map((header) => csvCell(Array.isArray(track[header]) ? track[header].join(" ") : track[header])).join(",")
  );

  return [headers.join(","), ...rows].join("\n");
}

function csvCell(value) {
  const text = value == null ? "" : String(value);
  return `"${text.replaceAll('"', '""')}"`;
}

function formatMs(value) {
  if (!Number.isFinite(value)) {
    return "-";
  }

  return value >= 1000 ? `${(value / 1000).toFixed(2)} s` : `${Math.round(value)} ms`;
}

function formatDuration(value) {
  if (!Number.isFinite(value)) {
    return "unknown";
  }

  const totalSeconds = Math.round(value);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }

  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function formatLoadRatio(value) {
  if (!Number.isFinite(value)) {
    return "unknown";
  }

  return `${value.toFixed(value >= 10 ? 1 : 2)} s/hr`;
}

function formatSpeed(value) {
  if (!Number.isFinite(value)) {
    return "-";
  }

  return `${value.toFixed(value >= 10 ? 1 : 2)} MB/s`;
}

function formatMb(value) {
  if (!Number.isFinite(value)) {
    return "-";
  }

  return `${value.toFixed(value >= 10 ? 1 : 2)} MB`;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

drawHistogram([]);
