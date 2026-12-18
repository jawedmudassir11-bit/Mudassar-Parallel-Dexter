const { contextBridge, ipcRenderer, webUtils } = require('electron');

function subscribe(channel, handler) {
  const listener = (_event, payload) => handler(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const apiObject = {
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return file?.path || '';
    }
  },
  // Window & Navigation context
  getInitialRoute: () => ipcRenderer.invoke('app:getRoute'),
  getVersionInfo: () => ipcRenderer.invoke('app:version'),
  checkUpdate: () => ipcRenderer.invoke('app:checkUpdate'),
  openLogs: (vmName) => ipcRenderer.invoke('app:openLogs', vmName),
  copyText: (txt) => ipcRenderer.invoke('app:copyText', txt),
  openExternal: (url) => ipcRenderer.invoke('app:openExternal', url),
  showWizardWindow: () => ipcRenderer.invoke('app:showWizard'),
  completeWizard: () => ipcRenderer.invoke('app:completeWizard'),
  quitApp: () => ipcRenderer.invoke('app:quit'),

  // Environment & Engine Setup Wizard
  checkSystem: () => ipcRenderer.invoke('env:checkSystem'),
  checkEngine: () => ipcRenderer.invoke('env:checkEngine'),
  checkDeps: () => ipcRenderer.invoke('deps:check'),
  installDeps: () => ipcRenderer.invoke('deps:install'),
  cancelDepsInstall: () => ipcRenderer.invoke('deps:cancelInstall'),
  pickVirtioIso: () => ipcRenderer.invoke('deps:pickVirtioIso'),
  downloadVirtioIso: () => ipcRenderer.invoke('env:downloadVirtio'),
  buildToolsIso: () => ipcRenderer.invoke('env:buildToolsIso'),

  // ISO Inspection & Selection
  pickIsoFile: () => ipcRenderer.invoke('iso:pick'),
  inspectIsoFile: (filePath) => ipcRenderer.invoke('iso:inspect', filePath),

  // VM CRUD & Power State
  listVms: () => ipcRenderer.invoke('vm:list'),
  createVm: (spec) => ipcRenderer.invoke('vm:create', spec),
  updateVm: (vmId, patch) => ipcRenderer.invoke('vm:update', vmId, patch),
  deleteVm: (vmId) => ipcRenderer.invoke('vm:delete', vmId),
  startVm: (vmId) => ipcRenderer.invoke('vm:start', vmId),
  stopVm: (vmId, force = false) => ipcRenderer.invoke('vm:stop', vmId, force),
  resetVm: (vmId) => ipcRenderer.invoke('vm:reset', vmId),
  resetNvram: (vmId) => ipcRenderer.invoke('vm:resetNvram', vmId),
  sendBootKey: (vmId) => ipcRenderer.invoke('vm:sendBootKey', vmId),
  sendKeyName: (vmId, qcode) => ipcRenderer.invoke('vm:sendKeyName', vmId, qcode),
  sendOobeBypass: (vmId, step) => ipcRenderer.invoke('vm:sendOobeBypass', vmId, step),
  compactDisk: (vmId) => ipcRenderer.invoke('vm:compactDisk', vmId),
  dropFiles: (vmId, filePaths) => ipcRenderer.invoke('vm:dropFiles', vmId, filePaths),
  pauseVm: (vmId) => ipcRenderer.invoke('vm:pause', vmId),
  resumeVm: (vmId) => ipcRenderer.invoke('vm:resume', vmId),
  ejectIso: (vmId) => ipcRenderer.invoke('vm:ejectIso', vmId),
  mountToolsIso: (vmId) => ipcRenderer.invoke('vm:mountToolsIso', vmId),
  setViewMode: (vmId, mode) => ipcRenderer.invoke('vm:setViewMode', vmId, mode),
  getRuntimeState: (vmId) => ipcRenderer.invoke('vm:runtimeState', vmId),

  // Snapshots Manager
  listSnapshots: (vmId) => ipcRenderer.invoke('vm:snapshots:list', vmId),
  createSnapshot: (vmId, name, note, thumbnailDataUrl) =>
    ipcRenderer.invoke('vm:snapshots:create', vmId, name, note, thumbnailDataUrl),
  restoreSnapshot: (vmId, snapshotId) =>
    ipcRenderer.invoke('vm:snapshots:restore', vmId, snapshotId),
  deleteSnapshot: (vmId, snapshotId) =>
    ipcRenderer.invoke('vm:snapshots:delete', vmId, snapshotId),

  // Shared Folders & USB Passthrough
  pickSharedFolder: () => ipcRenderer.invoke('sharedFolders:pick'),
  listUsbDevices: () => ipcRenderer.invoke('usb:list'),

  // Live VNC Framebuffer & Input
  vncSendPointer: (vmId, x, y, mask) => ipcRenderer.invoke('vnc:pointer', vmId, x, y, mask),
  vncSendKey: (vmId, keysym, down) => ipcRenderer.invoke('vnc:key', vmId, keysym, down),
  vncSendWheel: (vmId, x, y, deltaY) => ipcRenderer.invoke('vnc:wheel', vmId, x, y, deltaY),
  vncRequestRefresh: (vmId) => ipcRenderer.invoke('vnc:refresh', vmId),

  // Coherence Guest Integration & Menu Bar Popover
  launchGuestApp: (vmId, appPath) => ipcRenderer.invoke('coherence:launchApp', vmId, appPath),
  coherenceSendInput: (vmId, ev) => ipcRenderer.invoke('coherence:input', vmId, ev),
  coherenceGetLatestFrame: (vmId, hwnd) => ipcRenderer.invoke('coherence:getLatestFrame', vmId, hwnd),
  openMainView: (targetView, vmId) => ipcRenderer.invoke('app:openMainView', targetView, vmId),

  // Event Streams
  onVmStateChanged: (cb) => subscribe('event:vm-state', cb),
  onVmsUpdated: (cb) => subscribe('event:vms-updated', cb),
  onTelemetry: (cb) => subscribe('event:telemetry', cb),
  onVncFrame: (cb) => subscribe('event:vnc-frame', cb),
  onVncSize: (cb) => subscribe('event:vnc-size', cb),
  onToolsStatus: (cb) => subscribe('event:tools-status', cb),
  onStartMenuApps: (cb) => subscribe('event:start-menu-apps', cb),
  onCoherenceWindows: (cb) => subscribe('event:coherence-windows', cb),
  onCoherenceFrame: (cb) => subscribe('event:coherence-frame', cb),
  onDownloadProgress: (cb) => subscribe('event:download-progress', cb),
  onDepsInstallLog: (cb) => subscribe('deps:install-log', cb),
  onNavigate: (cb) => subscribe('event:navigate', cb),
  onUpdateAvailable: (cb) => subscribe('event:update-available', cb)
};

contextBridge.exposeInMainWorld('mudassirAPI', apiObject);
contextBridge.exposeInMainWorld('hyperdeskAPI', apiObject);
