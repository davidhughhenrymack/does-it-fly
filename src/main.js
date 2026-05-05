import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, dialog, ipcMain } from "electron";
import { analyzeFolder } from "./quality.js";
import { UsbReadTestRunner } from "./usb-test.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const usbReadTests = new UsbReadTestRunner();

function createWindow() {
  const window = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 980,
    minHeight: 680,
    title: "Does It Fly",
    icon: path.join(__dirname, "..", "build", "icon.icns"),
    backgroundColor: "#101014",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  window.loadFile(path.join(__dirname, "index.html"));
}

app.whenReady().then(() => {
  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

ipcMain.handle("folder:choose", async () => {
  const result = await dialog.showOpenDialog({
    title: "Choose a folder",
    properties: ["openDirectory"]
  });

  if (result.canceled || result.filePaths.length === 0) {
    return null;
  }

  return result.filePaths[0];
});

ipcMain.handle("folder:analyze", async (_event, folderPath) => {
  if (!folderPath) {
    throw new Error("No folder path provided.");
  }

  return analyzeFolder(folderPath);
});

ipcMain.handle("usb-test:start", async (event, folderPath) => {
  if (!folderPath) {
    throw new Error("No folder path provided.");
  }

  const window = BrowserWindow.fromWebContents(event.sender);
  if (!window) {
    throw new Error("Could not find app window.");
  }

  return usbReadTests.start({ folderPath, window });
});

ipcMain.handle("usb-test:pause", async (_event, testId) => {
  usbReadTests.pause(testId);
});

ipcMain.handle("usb-test:resume", async (_event, testId) => {
  usbReadTests.resume(testId);
});

ipcMain.handle("usb-test:stop", async (_event, testId) => {
  usbReadTests.stop(testId);
});

ipcMain.handle("report:save", async (_event, payload) => {
  const { defaultPath, contents } = payload;
  const result = await dialog.showSaveDialog({
    title: "Save report",
    defaultPath,
    filters: [
      { name: "CSV", extensions: ["csv"] },
      { name: "JSON", extensions: ["json"] }
    ]
  });

  if (result.canceled || !result.filePath) {
    return null;
  }

  const { writeFile } = await import("node:fs/promises");
  await writeFile(result.filePath, contents, "utf8");
  return result.filePath;
});
