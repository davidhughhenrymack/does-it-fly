const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("doesItFly", {
  chooseFolder: () => ipcRenderer.invoke("folder:choose"),
  analyzeFolder: (folderPath) => ipcRenderer.invoke("folder:analyze", folderPath),
  startUsbTest: (folderPath) => ipcRenderer.invoke("usb-test:start", folderPath),
  pauseUsbTest: (testId) => ipcRenderer.invoke("usb-test:pause", testId),
  resumeUsbTest: (testId) => ipcRenderer.invoke("usb-test:resume", testId),
  stopUsbTest: (testId) => ipcRenderer.invoke("usb-test:stop", testId),
  onUsbTestEvent: (callback) => {
    const channels = ["usb:test-status", "usb:test-started", "usb:test-sample", "usb:test-complete", "usb:test-error"];
    const listeners = channels.map((channel) => {
      const listener = (_event, payload) => callback(channel, payload);
      ipcRenderer.on(channel, listener);
      return [channel, listener];
    });

    return () => {
      for (const [channel, listener] of listeners) {
        ipcRenderer.removeListener(channel, listener);
      }
    };
  },
  saveReport: (payload) => ipcRenderer.invoke("report:save", payload)
});
