const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  ipcMain,
  dialog,
  shell,
  clipboard,
  globalShortcut,
  screen,
  nativeImage,
  powerMonitor
} = require('electron');
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const https = require('https');
const { spawn, execFile } = require('child_process');
const { promisify } = require('util');

const engine = require('./qemu/engine');
const vmStore = require('./qemu/vmStore');
const deps = require('./qemu/dependencies');
const { DualModeUpdater } = require('./updater');
const { ThermalGuard } = require('./qemu/thermalGuard');
const { QmpClient } = require('./qemu/qmpClient');
const { VncClient } = require('./qemu/vncClient');
const { CoherenceBridge, mapGuestToHost } = require('./tools/coherenceBridge');

const execFileAsync = promisify(execFile);

process.env.PATH = engine.getAugmentedPath(process.env.PATH);

const ALLOWED_EXTERNAL_HOSTS = new Set([
  'www.microsoft.com',
  'microsoft.com',
  'www.macports.org',
  'macports.org',
  'nodejs.org',
  'go.dev',
  'fedorapeople.org',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'hyperdesk.is-a.dev',
  'antigravity.google'
]);

const runtimes = new Map(); // vmId -> runtime record
const childPids = new Map(); // pid -> { vmId, kind }
const coherenceWindows = new Map(); // `${vmId}:${hwnd}` -> BrowserWindow
const coherenceLatestFrames = new Map(); // `${vmId}:${hwnd}` -> latest FrameDelta
let mainWindow = null;
let guestWindowModeWin = null;
let tray = null;
let trayPopover = null;
let clipboardTimer = null;
let lastMacClipboard = '';
let telemetryTimer = null;
let currentTelemetryIntervalMs = 1500;
let isQuittingApp = false;
let isApplyingUpdate = false;
let latestUpdateResult = null;
let appUpdater = null;
let thermalGuard = null;

function registerChildPid(proc, vmId, kind) {
  const pid = proc?.pid;
  if (!pid || pid <= 1) return;
  childPids.set(pid, { vmId, kind, proc });
}

function unregisterChildPid(pid) {
  if (!pid) return;
  childPids.delete(pid);
  thermalGuard?.forgetPid(pid);
}

function reapAllTrackedChildren() {
  for (const [pid, meta] of childPids.entries()) {
    try {
      if (meta.proc && meta.proc.exitCode === null) {
        meta.proc.kill('SIGTERM');
      } else {
        process.kill(pid, 'SIGTERM');
      }
    } catch {
      // ignore exited PID
    }
    childPids.delete(pid);
  }
}

function syncGuestClockBestEffort(gaSockPath) {
  if (!gaSockPath || !fs.existsSync(gaSockPath)) return;
  try {
    const sock = net.createConnection(gaSockPath);
    const timer = setTimeout(() => {
      try {
        sock.destroy();
      } catch {}
    }, 1200);
    sock.once('connect', () => {
      const payload = {
        execute: 'guest-set-time',
        arguments: { time: Math.floor(Date.now() * 1000000) }
      };
      sock.write(`${JSON.stringify(payload)}\n`);
      setTimeout(() => {
        clearTimeout(timer);
        try {
          sock.end();
        } catch {}
      }, 250);
    });
    sock.on('error', () => clearTimeout(timer));
  } catch {
    // non-fatal if QGA service is not installed in guest
  }
}

function syncTelemetryAndVncRates(policy) {
  if (!policy) return;
  for (const rt of runtimes.values()) {
    if (rt.vnc && rt.status === 'running') {
      rt.vnc.setRefreshInterval(policy.viewerRefreshMs, policy.windowHiddenOrMinimized);
    }
  }
  if (policy.telemetryIntervalMs && policy.telemetryIntervalMs !== currentTelemetryIntervalMs) {
    startTelemetryLoop(policy.telemetryIntervalMs);
  }
  const activePids = [...childPids.entries()]
    .filter(([, meta]) => meta.kind === 'qemu')
    .map(([pid]) => pid);
  if (activePids.length > 0 && thermalGuard) {
    thermalGuard.syncProcessQoS(activePids).catch(() => {});
  }
}

function initThermalGuard() {
  if (thermalGuard) return thermalGuard;
  const store = vmStore.loadStore();
  thermalGuard = new ThermalGuard({
    powerMonitor,
    onPolicyChange: (policy) => {
      syncTelemetryAndVncRates(policy);
      sendToAllRenderers('event:thermal-state', policy);
    }
  });
  thermalGuard.update({ ecoMode: Boolean(store.ecoMode) });
  thermalGuard.start();
  return thermalGuard;
}

function refreshFocusAndVisibilityState() {
  if (!thermalGuard) return;
  const anyVisibleWin = [guestWindowModeWin, mainWindow].some(
    (w) => w && !w.isDestroyed() && w.isVisible() && !w.isMinimized()
  );
  const focused = [guestWindowModeWin, mainWindow].some(
    (w) => w && !w.isDestroyed() && w.isFocused()
  );
  thermalGuard.update({
    windowFocused: focused,
    windowHiddenOrMinimized: !anyVisibleWin && getActiveVmCount() > 0
  });
}

function isDevMode() {
  return process.env.ELECTRON_DEV === '1';
}

function getUiUrl(hashRoute = '') {
  const suffix = hashRoute ? `#${hashRoute}` : '';
  if (isDevMode()) {
    return `http://127.0.0.1:5173/${suffix}`;
  }
  return `file://${path.join(__dirname, '..', 'dist-ui', 'index.html')}${suffix}`;
}

function sendToAllRenderers(channel, payload) {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  }
}

function evSendVncSize(vmId, width, height) {
  sendToAllRenderers('event:vnc-size', { vmId, width, height });
}

function ensureRuntime(vmId) {
  if (!runtimes.has(vmId)) {
    runtimes.set(vmId, {
      vmId,
      status: 'stopped', // stopped | starting | running | paused
      viewMode: 'window', // window | fullscreen | coherence
      startedAt: null,
      vncDisplay: 1,
      vncPort: 5901,
      swtpmProc: null,
      qemuProc: null,
      qmp: null,
      vnc: null,
      coherence: null,
      stopTimer: null,
      vncRetryTimer: null,
      vncRetryAttempt: 0,
      balloonBytes: null,
      balloonRamMB: 0,
      bootKeyTimers: [],
      toolsConnected: false,
      startMenuApps: [],
      cpuHistory: Array(18).fill(0),
      ramHistory: Array(18).fill(0),
      fallbackNotice: null,
      smbdNotice: null,
      diagnostic: null,
      autoPausedByHide: false
    });
  }
  return runtimes.get(vmId);
}

function clearRuntimeTimers(rt) {
  if (!rt) return;
  if (rt.stopTimer) {
    clearTimeout(rt.stopTimer);
    rt.stopTimer = null;
  }
  if (rt.vncRetryTimer) {
    clearTimeout(rt.vncRetryTimer);
    rt.vncRetryTimer = null;
  }
  if (Array.isArray(rt.bootKeyTimers)) {
    for (const t of rt.bootKeyTimers) clearTimeout(t);
    rt.bootKeyTimers = [];
  }
}

function isPortFree(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => {
      srv.close(() => resolve(true));
    });
    srv.listen(port, host);
  });
}

async function allocateFreeVncDisplay(excludeVmId) {
  const claimed = new Set();
  for (const [id, r] of runtimes.entries()) {
    if (id !== excludeVmId && (r.status === 'running' || r.status === 'starting' || r.status === 'paused')) {
      claimed.add(r.vncDisplay);
    }
  }
  for (let d = 1; d <= 90; d++) {
    if (claimed.has(d)) continue;
    if (await isPortFree(5900 + d)) {
      return d;
    }
  }
  return 99;
}

function captureVncThumbnailDataUrl(rt) {
  try {
    if (!rt?.vnc) return '';
    const snap = rt.vnc.getSnapshotFrame();
    if (!snap || !snap.rgba || !snap.width || !snap.height) return '';
    const bgra = Buffer.allocUnsafe(snap.rgba.length);
    for (let i = 0; i < snap.rgba.length; i += 4) {
      bgra[i + 0] = snap.rgba[i + 2];
      bgra[i + 1] = snap.rgba[i + 1];
      bgra[i + 2] = snap.rgba[i + 0];
      bgra[i + 3] = 255;
    }
    return nativeImage
      .createFromBitmap(bgra, { width: snap.width, height: snap.height })
      .resize({ width: 260 })
      .toDataURL();
  } catch {
    return '';
  }
}

function publicRuntimeSnapshot(rt) {
  return {
    vmId: rt.vmId,
    status: rt.status,
    viewMode: rt.viewMode,
    startedAt: rt.startedAt,
    vncPort: rt.vncPort,
    toolsConnected: rt.toolsConnected,
    startMenuApps: rt.startMenuApps,
    cpuHistory: rt.cpuHistory,
    ramHistory: rt.ramHistory,
    fallbackNotice: rt.fallbackNotice,
    smbdNotice: rt.smbdNotice,
    diagnostic: rt.diagnostic
  };
}

function getActiveVmCount() {
  return [...runtimes.values()].filter(
    (r) => r.status === 'running' || r.status === 'starting' || r.status === 'paused'
  ).length;
}

function initAppUpdater() {
  if (appUpdater) return appUpdater;
  appUpdater = new DualModeUpdater({
    app,
    vmStore,
    getRunningVmCount: getActiveVmCount,
    onUpdateAvailable: (info) => {
      latestUpdateResult = info;
      sendToAllRenderers('event:update-available', info);
    },
    onProgress: (prog) => sendToAllRenderers('event:update-progress', prog),
    onState: (st) => {
      if (st?.stage === 'installing') isApplyingUpdate = true;
      sendToAllRenderers('event:update-state', st);
    }
  });
  return appUpdater;
}

async function checkForUpdates(manual = false) {
  const res = await initAppUpdater().checkForUpdates({ manual: Boolean(manual) });
  latestUpdateResult = res;
  return res;
}

async function warnIfLowDiskSpace(contextLabel) {
  const diskInfo = engine.checkFreeDiskSpace(vmStore.VMS_DATA_ROOT, 10);
  if (!diskInfo.isLow) return true;
  const parentWin = guestWindowModeWin && !guestWindowModeWin.isDestroyed()
    ? guestWindowModeWin
    : mainWindow && !mainWindow.isDestroyed()
    ? mainWindow
    : null;
  if (!parentWin) return true;
  const res = await dialog.showMessageBox(parentWin, {
    type: 'warning',
    title: 'HyperDesk — Low Disk Space Warning',
    message: `Only ${diskInfo.freeGB} GB free space remaining on macOS`,
    detail: `HyperDesk recommends at least 10 GB free before ${contextLabel} so .qcow2 virtual disks never run out of space mid-write.`,
    buttons: ['Continue Anyway', 'Cancel'],
    defaultId: 1,
    cancelId: 1
  });
  return res.response === 0;
}

function createMainWindow() {
  const store = vmStore.loadStore();
  const initialRoute = store.wizardCompleted ? '/dashboard' : '/wizard';

  mainWindow = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 960,
    minHeight: 640,
    title: 'HyperDesk',
    backgroundColor: '#1c1e26',
    vibrancy: 'under-window',
    visualEffectState: 'active',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 15 },
    icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.loadURL(getUiUrl(initialRoute));
  mainWindow.on('focus', refreshFocusAndVisibilityState);
  mainWindow.on('blur', refreshFocusAndVisibilityState);
  mainWindow.on('minimize', refreshFocusAndVisibilityState);
  mainWindow.on('restore', refreshFocusAndVisibilityState);
  mainWindow.on('hide', refreshFocusAndVisibilityState);
  mainWindow.on('show', refreshFocusAndVisibilityState);
  mainWindow.on('closed', () => {
    mainWindow = null;
    refreshFocusAndVisibilityState();
  });
}

function openOrFocusWindowMode(vmId) {
  if (guestWindowModeWin && !guestWindowModeWin.isDestroyed()) {
    guestWindowModeWin.show();
    guestWindowModeWin.focus();
    guestWindowModeWin.webContents.send('event:navigate', { route: `/vm-window/${vmId}` });
    return guestWindowModeWin;
  }

  guestWindowModeWin = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 940,
    minHeight: 540,
    title: 'HyperDesk — VM Display',
    backgroundColor: '#14161d',
    vibrancy: 'under-window',
    visualEffectState: 'active',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 13 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  guestWindowModeWin.loadURL(getUiUrl(`/vm-window/${vmId}`));
  const handleWindowHidePause = () => {
    refreshFocusAndVisibilityState();
    const store = vmStore.loadStore();
    const vm = store.vms.find((v) => v.id === vmId);
    const rt = ensureRuntime(vmId);
    if (vm?.autoPauseIdle && rt.status === 'running' && rt.qmp && rt.qmp.connected && rt.viewMode !== 'coherence') {
      rt.autoPausedByHide = true;
      rt.qmp.pause().catch(() => {});
      rt.status = 'paused';
      sendToAllRenderers('event:vm-state', publicRuntimeSnapshot(rt));
    }
  };
  const handleWindowShowResume = () => {
    refreshFocusAndVisibilityState();
    const rt = ensureRuntime(vmId);
    if (rt.autoPausedByHide && rt.status === 'paused' && rt.qmp && rt.qmp.connected) {
      rt.autoPausedByHide = false;
      rt.qmp.resume().catch(() => {});
      rt.status = 'running';
      sendToAllRenderers('event:vm-state', publicRuntimeSnapshot(rt));
    }
  };
  guestWindowModeWin.on('focus', refreshFocusAndVisibilityState);
  guestWindowModeWin.on('blur', refreshFocusAndVisibilityState);
  guestWindowModeWin.on('minimize', handleWindowHidePause);
  guestWindowModeWin.on('hide', handleWindowHidePause);
  guestWindowModeWin.on('restore', handleWindowShowResume);
  guestWindowModeWin.on('show', handleWindowShowResume);
  guestWindowModeWin.on('closed', () => {
    guestWindowModeWin = null;
    refreshFocusAndVisibilityState();
  });
  return guestWindowModeWin;
}

function closeCoherenceOverlaysForVm(vmId) {
  for (const [key, win] of coherenceWindows.entries()) {
    if (key.startsWith(`${vmId}:`)) {
      if (!win.isDestroyed()) win.close();
      coherenceWindows.delete(key);
    }
  }
  for (const key of coherenceLatestFrames.keys()) {
    if (key.startsWith(`${vmId}:`)) {
      coherenceLatestFrames.delete(key);
    }
  }
}

function syncCoherenceOverlays(vmId, guestWins) {
  const rt = ensureRuntime(vmId);
  if (rt.viewMode !== 'coherence' || rt.status !== 'running') {
    closeCoherenceOverlaysForVm(vmId);
    return;
  }

  const display = screen.getPrimaryDisplay().workArea;
  const keepKeys = new Set();

  for (const gw of guestWins) {
    if (!gw || !gw.hwnd || gw.state === 'minimized') continue;
    const key = `${vmId}:${gw.hwnd}`;
    keepKeys.add(key);
    const hostBounds = mapGuestToHost(gw.bounds, { x: display.x, y: display.y, scale: 1 });
    let overlay = coherenceWindows.get(key);
    if (!overlay || overlay.isDestroyed()) {
      overlay = new BrowserWindow({
        x: hostBounds.x,
        y: hostBounds.y,
        width: hostBounds.width,
        height: hostBounds.height,
        frame: false,
        transparent: true,
        hasShadow: true,
        skipTaskbar: true,
        resizable: false,
        webPreferences: {
          preload: path.join(__dirname, 'preload.js'),
          contextIsolation: true,
          nodeIntegration: false
        }
      });
      overlay.loadURL(getUiUrl(`/coherence-window/${vmId}/${gw.hwnd}`));
      coherenceWindows.set(key, overlay);
      overlay.on('closed', () => coherenceWindows.delete(key));
    } else {
      overlay.setBounds(hostBounds);
    }
  }

  for (const [key, win] of coherenceWindows.entries()) {
    if (key.startsWith(`${vmId}:`) && !keepKeys.has(key)) {
      if (!win.isDestroyed()) win.close();
      coherenceWindows.delete(key);
    }
  }
}

function createTray() {
  const trayPath = path.join(__dirname, '..', 'assets', 'trayTemplate.png');
  const icon = nativeImage.createFromPath(trayPath);
  icon.setTemplateImage(true);

  tray = new Tray(icon);
  tray.setToolTip('HyperDesk');

  trayPopover = new BrowserWindow({
    width: 310,
    height: 430,
    show: false,
    frame: false,
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    transparent: true,
    vibrancy: 'popover',
    visualEffectState: 'active',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  trayPopover.loadURL(getUiUrl('/tray'));
  trayPopover.on('blur', () => {
    if (trayPopover && !trayPopover.isDestroyed()) trayPopover.hide();
  });

  tray.on('click', (_ev, bounds) => {
    if (!trayPopover || trayPopover.isDestroyed()) return;
    if (trayPopover.isVisible()) {
      trayPopover.hide();
      return;
    }
    const x = Math.round(bounds.x + bounds.width / 2 - 155);
    const y = Math.round(bounds.y + bounds.height + 6);
    trayPopover.setPosition(x, y, false);
    trayPopover.show();
    trayPopover.focus();
  });
}

function buildAppMenu() {
  const template = [
    {
      label: app.name,
      submenu: [
        { role: 'about' },
        {
          label: 'Check for Updates...',
          click: async () => {
            const res = await checkForUpdates(true);
            if (!res.hasUpdate && mainWindow && !mainWindow.isDestroyed()) {
              dialog.showMessageBox(mainWindow, {
                type: 'info',
                title: 'HyperDesk Updates',
                message: res.offline
                  ? 'No Internet Connection'
                  : `You're up to date (HyperDesk v${res.currentVersion})`
              });
            }
          }
        },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' }
      ]
    },
    { role: 'fileMenu' },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        {
          label: 'Window Mode',
          click: () => {
            const running = [...runtimes.values()].find((r) => r.status === 'running');
            if (running) setVmViewMode(running.vmId, 'window');
          }
        },
        {
          label: 'Full Screen Mode',
          click: () => {
            const running = [...runtimes.values()].find((r) => r.status === 'running');
            if (running) setVmViewMode(running.vmId, 'fullscreen');
          }
        },
        {
          label: 'Toggle Coherence Mode',
          accelerator: 'Control+Command+C',
          click: () => toggleCoherenceForActiveVm()
        },
        { type: 'separator' },
        { role: 'toggleDevTools' }
      ]
    },
    {
      label: 'VirtualMachine',
      submenu: [
        {
          label: 'Control Center Dashboard',
          click: () => {
            if (mainWindow) {
              mainWindow.show();
              mainWindow.webContents.send('event:navigate', { route: '/dashboard' });
            }
          }
        },
        {
          label: 'Snapshots Manager',
          click: () => {
            if (mainWindow) {
              mainWindow.show();
              mainWindow.webContents.send('event:navigate', { route: '/snapshots' });
            }
          }
        }
      ]
    },
    { role: 'windowMenu' },
    {
      label: 'Help',
      submenu: [
        {
          label: 'Reopen First-Time Setup Wizard',
          click: () => {
            if (!mainWindow || mainWindow.isDestroyed()) createMainWindow();
            mainWindow.show();
            mainWindow.webContents.send('event:navigate', { route: '/wizard' });
          }
        }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function setVmViewMode(vmId, mode) {
  const rt = ensureRuntime(vmId);

  if (mode === 'coherence') {
    if (rt.status !== 'running' || !rt.toolsConnected) {
      rt.viewMode = 'window';
      rt.fallbackNotice =
        'Coherence Mode requires Guest Tools connected inside Windows first (click Install Tools after Windows reaches Desktop).';
      if (rt.status === 'running') {
        openOrFocusWindowMode(vmId);
      }
      sendToAllRenderers('event:vm-state', publicRuntimeSnapshot(rt));
      return publicRuntimeSnapshot(rt);
    }
    rt.viewMode = 'coherence';
    rt.fallbackNotice = null;
    if (rt.coherence && rt.toolsConnected) {
      rt.coherence.setCoherenceEnabled(true);
    }
    if (guestWindowModeWin && !guestWindowModeWin.isDestroyed()) {
      guestWindowModeWin.hide();
    }
  } else {
    rt.viewMode = mode;
    if (mode !== 'window') {
      rt.fallbackNotice = null;
    }
    if (rt.coherence) {
      rt.coherence.setCoherenceEnabled(false);
    }
    closeCoherenceOverlaysForVm(vmId);
    if (rt.status === 'running') {
      const win = openOrFocusWindowMode(vmId);
      win.setFullScreen(mode === 'fullscreen');
    }
  }

  sendToAllRenderers('event:vm-state', publicRuntimeSnapshot(rt));
  return publicRuntimeSnapshot(rt);
}

function toggleCoherenceForActiveVm() {
  const active = [...runtimes.values()].find((r) => r.status === 'running');
  if (!active) return;
  const next = active.viewMode === 'coherence' ? 'window' : 'coherence';
  setVmViewMode(active.vmId, next);
}

async function cleanupOrphanedProcessesForVm(vmId) {
  if (!vmId) return;
  const paths = vmStore.getVmPaths(vmId);
  const pids = new Set();

  for (const cmd of [
    ['/usr/bin/pgrep', ['-f', vmId]],
    ['/usr/sbin/lsof', ['-t', paths.diskPath]]
  ]) {
    try {
      const { stdout } = await execFileAsync(cmd[0], cmd[1]);
      for (const line of stdout.trim().split('\n')) {
        const pid = parseInt(line.trim(), 10);
        if (Number.isFinite(pid) && pid > 1 && pid !== process.pid) {
          pids.add(pid);
        }
      }
    } catch {
      // ignore non-zero exit when no locks/processes match
    }
  }

  for (const pid of pids) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // ignore
    }
  }
  if (pids.size > 0) {
    await new Promise((r) => setTimeout(r, 300));
  }
  for (const sockFile of [paths.tpmSock, paths.qmpSock, paths.toolsSock, paths.gaSock]) {
    try {
      if (fs.existsSync(sockFile)) fs.unlinkSync(sockFile);
    } catch {
      // ignore
    }
  }
}

async function startVm(vmId) {
  const store = vmStore.loadStore();
  const vm = store.vms.find((v) => v.id === vmId);
  if (!vm) throw new Error(`VM not found: ${vmId}`);

  const rt = ensureRuntime(vmId);
  if (rt.status === 'running' || rt.status === 'starting') {
    return publicRuntimeSnapshot(rt);
  }

  // 1. Dependency readiness guard
  const depStatus = deps.checkDependencies();
  if (!depStatus.allReady) {
    throw new Error('Required virtualization components (QEMU / swtpm / UEFI / VirtIO) are missing. Complete System Setup first.');
  }

  // 2. ISO Validation Before Boot (must exist and be > 1 GB when attached)
  if (vm.isoPath && !vm.isoEjected) {
    if (!fs.existsSync(vm.isoPath)) {
      throw new Error(`Attached ISO file not found: ${vm.isoPath}. Choose a valid ISO or Eject ISO.`);
    }
    const isoSize = fs.statSync(vm.isoPath).size;
    if (isoSize <= 1024 ** 3) {
      throw new Error(
        `Attached ISO "${path.basename(vm.isoPath)}" is only ${Math.round((isoSize / 1024 ** 2) * 10) / 10} MB (< 1 GB) and cannot boot Windows. Select a complete installer ISO (> 1 GB).`
      );
    }
    const quick = vmStore.inspectIsoQuick(vm.isoPath);
    if (!quick.isIso9660Valid || quick.isTruncated) {
      throw new Error(quick.warningMessage || `Invalid or truncated ISO: ${vm.isoPath}`);
    }
  }

  // 3. Free macOS Disk Space Guard (< 10 GB)
  const okSpace = await warnIfLowDiskSpace('booting this virtual machine');
  if (!okSpace) {
    throw new Error('Cancelled due to low macOS disk space (< 10 GB free).');
  }

  await cleanupOrphanedProcessesForVm(vmId);
  clearRuntimeTimers(rt);
  rt.stopping = false;
  rt.autoPausedBySleep = false;
  const vmArch = vm.arch || (os.arch() === 'arm64' ? 'arm64' : 'x64');
  const engineInfo = engine.checkEngineDependencies([], vmArch);
  if (!engineInfo.primaryQemu || !engineInfo.qemuImg) {
    throw new Error('QEMU is not installed. Please complete System Setup.');
  }
  if (engineInfo.hostArch === 'x64' && vmArch === 'x64' && !engineInfo.hvfSupported) {
    throw new Error('Apple Hypervisor Framework (HVF) is not available on this Mac.');
  }
  const archFw = engineInfo.edk2ByArch?.[vmArch] || {
    codePath: engineInfo.edk2CodePath,
    varsPath: engineInfo.edk2VarsPath
  };
  if (vm.uefiEnabled !== false && (!archFw.codePath || !archFw.varsPath)) {
    throw new Error(archFw.error || `EDK II UEFI firmware pair missing/unreadable for ${vmArch}. Run System Setup or Reset UEFI.`);
  }

  const existingDiskSize = (() => {
    try {
      const p = vmStore.getVmPaths(vm.id).diskPath;
      return fs.existsSync(p) ? fs.statSync(p).size : 0;
    } catch {
      return 0;
    }
  })();
  const isCleanUnformattedDisk = Boolean(vm.isoPath && !vm.isoEjected && existingDiskSize < 512 * 1024);

  const paths = await vmStore.provisionVmStorage(vm, engineInfo, engineInfo.qemuImg, {
    forceFreshVars: isCleanUnformattedDisk
  });

  const useTpm = engine.shouldAttachTpmDevice(vm, {
    hostArch: engineInfo.hostArch,
    hvfSupported: engineInfo.hvfSupported,
    tpmSock: paths.tpmSock
  });

  if (useTpm && !engineInfo.swtpm) {
    throw new Error('swtpm (TPM 2.0 emulator) is required for Windows 11.');
  }

  rt.vncDisplay = await allocateFreeVncDisplay(vmId);
  rt.vncPort = 5900 + rt.vncDisplay;
  rt.diagnostic = null;
  rt.smbdNotice = !engineInfo.smbdBin ? depStatus.smbdNotice : null;
  rt.status = 'starting';
  sendToAllRenderers('event:vm-state', publicRuntimeSnapshot(rt));

  for (const sockFile of [paths.tpmSock, paths.qmpSock, paths.toolsSock, paths.gaSock]) {
    if (fs.existsSync(sockFile)) fs.unlinkSync(sockFile);
  }

  const vmLogPath = vmStore.getVmLogPath(vm.name);
  vmStore.appendVmLogWithRotation(
    vmLogPath,
    `\n=== [${new Date().toISOString()}] HyperDesk starting VM "${vm.name}" (${vmArch}) ===\n`
  );

  try {
    // 1. Spawn external swtpm child process when TPM device is attached and confirm socket is listening
    let swtpmStderrTail = '';
    if (useTpm) {
      const swtpmArgs = engine.buildSwtpmArgs(paths.tpmDir, paths.tpmSock);
      rt.swtpmProc = spawn(engineInfo.swtpm, swtpmArgs, { stdio: ['ignore', 'ignore', 'pipe'] });
      registerChildPid(rt.swtpmProc, vmId, 'swtpm');
      rt.swtpmProc.stderr.on('data', (d) => {
        const txt = d.toString();
        swtpmStderrTail = (swtpmStderrTail + txt).slice(-600);
        vmStore.appendVmLogWithRotation(vmLogPath, `[swtpm stderr] ${txt}`);
      });
      rt.swtpmProc.on('error', (err) => {
        vmStore.appendVmLogWithRotation(vmLogPath, `[swtpm error] ${err.message}\n`);
        unregisterChildPid(rt.swtpmProc?.pid);
        rt.swtpmProc = null;
      });
      rt.swtpmProc.on('exit', (c, s) => {
        vmStore.appendVmLogWithRotation(vmLogPath, `[swtpm exit] code=${c} sig=${s}\n`);
        unregisterChildPid(rt.swtpmProc?.pid);
        rt.swtpmProc = null;
      });
      let sockReady = false;
      for (let i = 0; i < 30; i++) {
        if (!rt.swtpmProc || rt.swtpmProc.exitCode !== null) break;
        if (fs.existsSync(paths.tpmSock)) {
          try {
            if (fs.lstatSync(paths.tpmSock).isSocket()) {
              sockReady = true;
              break;
            }
          } catch {
            // keep waiting
          }
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      if (!sockReady) {
        throw new Error(`swtpm TPM 2.0 emulator failed to start (${swtpmStderrTail.trim() || 'socket not ready'}).`);
      }
    }

    // 2. Build QEMU launch command & spawn standalone external child process
    const launchSpec = engine.buildQemuArgs(vm, {
      hostArch: engineInfo.hostArch,
      hvfSupported: engineInfo.hvfSupported,
      qemuBinary: vmArch === 'arm64' ? engineInfo.qemuArm64 || engineInfo.primaryQemu : engineInfo.qemuX64 || engineInfo.primaryQemu,
      edk2CodePath: archFw.codePath,
      ovmfVarsPath: paths.activeVarsPath || paths.ovmfVarsPath,
      tpmSock: useTpm ? paths.tpmSock : null,
      diskPath: paths.diskPath,
      virtioIsoPath: engineInfo.virtioIsoPath,
      toolsIsoPath: engineInfo.toolsIsoPath,
      unattendIsoPath: engineInfo.unattendIsoPath,
      smbShareDir: paths.shareDir,
      smbdBin: engineInfo.smbdBin,
      physicalCpuCount: engineInfo.physicalCpuCount,
      qmpSock: paths.qmpSock,
      toolsSock: paths.toolsSock,
      gaSock: paths.gaSock,
      vncDisplay: rt.vncDisplay
    });

    if (Array.isArray(launchSpec.warnings) && launchSpec.warnings.length > 0) {
      vmStore.appendVmLogWithRotation(
        vmLogPath,
        launchSpec.warnings.map((w) => `[${new Date().toISOString()}] ${w}\n`).join('')
      );
    }

    vmStore.appendVmLogWithRotation(
      vmLogPath,
      `[${new Date().toISOString()}] SPAWN ${launchSpec.binary} ${launchSpec.args.join(' ')}\n`
    );

    rt.fallbackNotice = null;
    rt.balloonBytes = null;
    rt.balloonRamMB = Number(vm.ramMB) || 8192;
    rt.qemuProc = spawn(launchSpec.binary, launchSpec.args, {
      stdio: ['ignore', 'pipe', 'pipe']
    });
    registerChildPid(rt.qemuProc, vmId, 'qemu');
  } catch (err) {
    if (rt.swtpmProc) {
      unregisterChildPid(rt.swtpmProc.pid);
      rt.swtpmProc.kill('SIGTERM');
      rt.swtpmProc = null;
    }
    rt.qemuProc = null;
    rt.status = 'stopped';
    sendToAllRenderers('event:vm-state', publicRuntimeSnapshot(rt));
    throw err;
  }

  let stderrTail = '';
  let earlyExited = false;
  rt.qemuProc.on('error', (err) => {
    earlyExited = true;
    stderrTail = `${stderrTail}\n${err.message}`.slice(-1200);
    vmStore.appendVmLogWithRotation(vmLogPath, `[qemu error] ${err.message}\n`);
    unregisterChildPid(rt.qemuProc?.pid);
    if (rt.swtpmProc) {
      unregisterChildPid(rt.swtpmProc.pid);
      rt.swtpmProc.kill('SIGTERM');
      rt.swtpmProc = null;
    }
    rt.qemuProc = null;
    rt.status = 'stopped';
    rt.fallbackNotice = stderrTail.trim();
    sendToAllRenderers('event:vm-state', publicRuntimeSnapshot(rt));
  });
  rt.qemuProc.stdout.on('data', (d) => {
    vmStore.appendVmLogWithRotation(vmLogPath, `[stdout] ${d.toString()}`);
  });
  rt.qemuProc.stderr.on('data', (d) => {
    const txt = d.toString();
    stderrTail = (stderrTail + txt).slice(-1200);
    vmStore.appendVmLogWithRotation(vmLogPath, `[stderr] ${txt}`);
  });

  rt.qemuProc.on('exit', (code, sig) => {
    earlyExited = true;
    clearRuntimeTimers(rt);
    vmStore.appendVmLogWithRotation(vmLogPath, `[exit] code=${code} sig=${sig}\n`);
    unregisterChildPid(rt.qemuProc?.pid);
    rt.qemuProc = null;
    if (rt.swtpmProc) {
      unregisterChildPid(rt.swtpmProc.pid);
      rt.swtpmProc.kill('SIGTERM');
      rt.swtpmProc = null;
    }
    if (rt.vnc) {
      rt.vnc.disconnect();
      rt.vnc = null;
    }
    if (rt.qmp) {
      rt.qmp.close();
      rt.qmp = null;
    }
    if (rt.coherence) {
      rt.coherence.stop();
      rt.coherence = null;
    }
    closeCoherenceOverlaysForVm(vmId);
    const wasRunning = rt.status === 'running' || rt.status === 'paused';
    const unexpectedCrash = !rt.stopping && !isQuittingApp && code !== 0 && code !== null;
    rt.status = 'stopped';
    rt.stopping = false;
    rt.toolsConnected = false;
    rt.startedAt = null;
    const diag = code !== 0 && stderrTail ? engine.translateQemuError(stderrTail, vm) : null;
    if (diag) {
      rt.diagnostic = diag;
      rt.fallbackNotice = diag.message;
    }
    sendToAllRenderers('event:vm-state', publicRuntimeSnapshot(rt));
    if (unexpectedCrash && wasRunning && mainWindow && !mainWindow.isDestroyed()) {
      dialog.showErrorBox(
        `HyperDesk — ${diag?.title || 'Virtual Machine Stopped Unexpectedly'}`,
        `${diag?.message || `VM "${vm.name}" exited with code ${code}.`}\n\nLogs: ${vmLogPath}`
      );
    }
  });

  // Brief startup verification so immediate QEMU errors surface cleanly instead of flashing RUNNING
  await new Promise((r) => setTimeout(r, 750));
  if (earlyExited || !rt.qemuProc || rt.qemuProc.exitCode !== null) {
    const diag = engine.translateQemuError(stderrTail, vm);
    rt.diagnostic = diag;
    rt.fallbackNotice = diag.message;
    sendToAllRenderers('event:vm-state', publicRuntimeSnapshot(rt));
    throw new Error(`${diag.title}: ${diag.message}`);
  }

  rt.status = 'running';
  rt.startedAt = Date.now();
  sendToAllRenderers('event:vm-state', publicRuntimeSnapshot(rt));

  // 3. Connect QMP + Local VNC + VirtIO Coherence Bridge safely
  (async () => {
    for (let i = 0; i < 20 && rt.qemuProc && !fs.existsSync(paths.qmpSock); i++) {
      await new Promise((r) => setTimeout(r, 100));
    }
    if (!rt.qemuProc || rt.qemuProc.exitCode !== null) return;

    if (fs.existsSync(paths.qmpSock)) {
      try {
        rt.qmp = new QmpClient(paths.qmpSock);
        rt.qmp.on('error', () => {});
        await rt.qmp.connect();
      } catch {
        // Non-fatal if QEMU shut down while connecting
      }
    }

    // On clean first-install boots with Windows ISO attached, pulse Spacebar so
    // "Press any key to boot from CD or DVD..." triggers automatically.
    try {
      const diskBytes = fs.existsSync(paths.diskPath) ? fs.statSync(paths.diskPath).size : 0;
      if (vm.isoPath && !vm.isoEjected && diskBytes < 32 * 1024 * 1024 && rt.qmp && rt.qmp.connected) {
        for (const delay of [1400, 2600, 3800, 5000]) {
          const tid = setTimeout(() => {
            if (rt.qmp && rt.qmp.connected && rt.qemuProc && rt.qemuProc.exitCode === null) {
              rt.qmp.execute('send-key', { keys: [{ type: 'qcode', data: 'spc' }] }).catch(() => {});
            }
          }, delay);
          rt.bootKeyTimers.push(tid);
        }
      }
    } catch {
      // ignore
    }

    if (!rt.qemuProc || rt.qemuProc.exitCode !== null) return;

    rt.vnc = new VncClient();
    const policySnap = thermalGuard?.getSnapshot();
    if (policySnap) {
      rt.vnc.setRefreshInterval(policySnap.viewerRefreshMs, policySnap.windowHiddenOrMinimized);
    }
    rt.vnc.on('error', () => {});
    rt.vnc.on('connected', (sz) => {
      rt.vncRetryAttempt = 0;
      sendToAllRenderers('event:vnc-size', { vmId, width: sz.width, height: sz.height });
    });
    rt.vnc.on('resize', (sz) => {
      sendToAllRenderers('event:vnc-size', { vmId, width: sz.width, height: sz.height });
    });
    rt.vnc.on('frame', (rect) => {
      sendToAllRenderers('event:vnc-frame', {
        vmId,
        x: rect.x,
        y: rect.y,
        w: rect.w,
        h: rect.h,
        fbWidth: rect.fbWidth,
        fbHeight: rect.fbHeight,
        data: new Uint8Array(rect.rgba)
      });
    });
    rt.vnc.on('disconnected', () => {
      if (rt.qemuProc && rt.qemuProc.exitCode === null && !rt.stopping && !rt.vncRetryTimer) {
        const delayMs = Math.min(8000, Math.round(500 * Math.pow(2, rt.vncRetryAttempt || 0)));
        rt.vncRetryAttempt = Math.min(6, (rt.vncRetryAttempt || 0) + 1);
        rt.vncRetryTimer = setTimeout(() => {
          rt.vncRetryTimer = null;
          if (rt.vnc && rt.qemuProc && rt.qemuProc.exitCode === null && !rt.stopping) {
            rt.vnc.connect(rt.vncPort, '127.0.0.1');
          }
        }, delayMs);
      }
    });
    rt.vnc.connect(rt.vncPort, '127.0.0.1');
    refreshFocusAndVisibilityState();

    rt.coherence = new CoherenceBridge(paths.toolsSock);
    rt.coherence.on('error', () => {});
    rt.coherence.on('status', (st) => {
      rt.toolsConnected = st.connected;
      if (st.connected) {
        // Auto-swap boot priority to virtual disk once OS & HyperDesk Tools are alive
        const s = vmStore.loadStore();
        const curVm = s.vms.find((v) => v.id === vmId);
        if (curVm && !curVm.bootFromDiskFirst) {
          curVm.bootFromDiskFirst = true;
          vmStore.saveStore(s);
          sendToAllRenderers('event:vms-updated', {});
        }
      }
      sendToAllRenderers('event:tools-status', { vmId, connected: st.connected });
      sendToAllRenderers('event:vm-state', publicRuntimeSnapshot(rt));
    });
    rt.coherence.on('start-menu-apps', (apps) => {
      rt.startMenuApps = apps;
      sendToAllRenderers('event:start-menu-apps', { vmId, apps });
    });
    rt.coherence.on('windows', (wins) => {
      sendToAllRenderers('event:coherence-windows', { vmId, windows: wins });
      syncCoherenceOverlays(vmId, wins);
    });
    rt.coherence.on('frame-delta', (delta) => {
      if (delta && delta.hwnd && delta.dataBase64) {
        coherenceLatestFrames.set(`${vmId}:${delta.hwnd}`, delta);
      }
      sendToAllRenderers('event:coherence-frame', { vmId, delta });
    });
    rt.coherence.on('clipboard', (cb) => {
      if (cb.text && cb.text !== lastMacClipboard) {
        lastMacClipboard = cb.text;
        clipboard.writeText(cb.text);
      }
    });
    rt.coherence.on('fallback', ({ reason }) => {
      rt.fallbackNotice = `Switched to Window Mode (${reason})`;
      setVmViewMode(vmId, 'window');
    });
    rt.coherence.start();
  })();

  return publicRuntimeSnapshot(rt);
}

async function stopVm(vmId, force = false) {
  const rt = ensureRuntime(vmId);
  rt.stopping = true;
  clearRuntimeTimers(rt);
  if (rt.coherence) {
    rt.coherence.setCoherenceEnabled(false);
    rt.coherence.stop();
  }
  closeCoherenceOverlaysForVm(vmId);

  const waitExit = (timeoutMs) =>
    new Promise((resolve) => {
      if (!rt.qemuProc || rt.qemuProc.exitCode !== null) return resolve();
      const t = setTimeout(resolve, timeoutMs);
      rt.qemuProc.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
    });

  if (rt.qmp && rt.qmp.connected && !force) {
    try {
      await rt.qmp.powerdown();
      rt.stopTimer = setTimeout(() => {
        rt.stopTimer = null;
        if (rt.qemuProc && rt.qemuProc.exitCode === null) {
          rt.qemuProc.kill('SIGTERM');
        }
      }, 10000);
      await waitExit(10500);
      return publicRuntimeSnapshot(rt);
    } catch {
      // fallback below
    }
  }

  if (rt.qemuProc && rt.qemuProc.exitCode === null) {
    rt.qemuProc.kill(force ? 'SIGKILL' : 'SIGTERM');
    await waitExit(2500);
  }
  if (rt.swtpmProc && rt.swtpmProc.exitCode === null) {
    rt.swtpmProc.kill('SIGTERM');
  }
  return publicRuntimeSnapshot(rt);
}

function startTelemetryLoop(intervalMs = 1500) {
  if (telemetryTimer) clearInterval(telemetryTimer);
  currentTelemetryIntervalMs = Math.max(1000, Math.min(12000, Number(intervalMs) || 1500));

  let diskCheckTick = 0;
  let cachedHostFreeGB = Math.round((engine.getFreeDiskBytes(vmStore.VMS_DATA_ROOT) / 1024 ** 3) * 10) / 10;

  telemetryTimer = setInterval(async () => {
    const cpus = os.cpus().length || 4;
    const hostCpuPct = Math.min(98, Math.round((os.loadavg()[0] / cpus) * 100));
    const hostRamPct = Math.round((1 - os.freemem() / os.totalmem()) * 100);
    const totalHostGB = Math.round((os.totalmem() / 1024 ** 3) * 10) / 10;
    const usedHostGB = Math.round(((os.totalmem() - os.freemem()) / 1024 ** 3) * 10) / 10;

    if (diskCheckTick++ % 8 === 0) {
      cachedHostFreeGB = Math.round((engine.getFreeDiskBytes(vmStore.VMS_DATA_ROOT) / 1024 ** 3) * 10) / 10;
    }

    for (const rt of runtimes.values()) {
      let balloonDriverReported = false;
      if (rt.status === 'running' && rt.qmp && rt.qmp.connected && diskCheckTick % 4 === 1) {
        try {
          const bRes = await rt.qmp.execute('query-balloon');
          if (bRes && typeof bRes.actual === 'number') {
            rt.balloonBytes = bRes.actual;
          }
        } catch {
          // Guest balloon driver not responding or unsupported
        }
      }
      if (rt.status === 'running' && typeof rt.balloonBytes === 'number' && rt.balloonRamMB > 0) {
        const allocatedBytes = rt.balloonRamMB * 1024 * 1024;
        balloonDriverReported = rt.balloonBytes > 0 && rt.balloonBytes < allocatedBytes - 64 * 1024 * 1024;
      }

      const cpuVal = rt.status === 'running' ? Math.max(4, Math.min(96, hostCpuPct + Math.round(Math.random() * 6))) : 0;
      const ramVal = rt.status === 'running' ? Math.max(10, hostRamPct) : 0;
      rt.cpuHistory = [...rt.cpuHistory.slice(1), cpuVal];
      rt.ramHistory = [...rt.ramHistory.slice(1), ramVal];
      sendToAllRenderers('event:telemetry', {
        vmId: rt.vmId,
        cpuPct: cpuVal,
        ramPct: ramVal,
        hostCpuPct,
        hostRamPct,
        usedHostGB,
        totalHostGB,
        hostFreeGB: cachedHostFreeGB,
        balloonDeviceAttached: rt.status === 'running',
        balloonDriverReported,
        balloonActualMB: typeof rt.balloonBytes === 'number' ? Math.round(rt.balloonBytes / 1024 ** 2) : null,
        balloonStatusText:
          rt.status !== 'running'
            ? 'Stopped'
            : balloonDriverReported
            ? 'Reclaiming Freed Pages'
            : 'Driver Standby (Windows may not actively report freed pages)',
        cpuHistory: rt.cpuHistory,
        ramHistory: rt.ramHistory
      });
    }
  }, currentTelemetryIntervalMs);
}

function startTelemetryAndClipboardLoop() {
  lastMacClipboard = clipboard.readText() || '';
  clipboardTimer = setInterval(() => {
    const cur = clipboard.readText() || '';
    if (cur && cur !== lastMacClipboard) {
      lastMacClipboard = cur;
      for (const rt of runtimes.values()) {
        if (rt.coherence && rt.toolsConnected) {
          rt.coherence.syncClipboard(cur);
        }
      }
    }
  }, 850);

  startTelemetryLoop(thermalGuard?.getSnapshot()?.telemetryIntervalMs || 1500);
}

function registerIpcHandlers() {
  ipcMain.handle('app:getRoute', (ev) => {
    const win = BrowserWindow.fromWebContents(ev.sender);
    if (!win) return '/dashboard';
    const url = win.webContents.getURL();
    const hashIdx = url.indexOf('#');
    return hashIdx >= 0 ? url.slice(hashIdx + 1) : '/dashboard';
  });

  ipcMain.handle('app:version', () => ({
    appVersion: app.getVersion(),
    electron: process.versions.electron,
    arch: process.arch
  }));

  ipcMain.handle('app:checkUpdate', (_ev, manual = false) => checkForUpdates(Boolean(manual)));
  ipcMain.handle('update:downloadAndInstall', () => initAppUpdater().downloadAndInstall());
  ipcMain.handle('update:skipVersion', (_ev, ver) => initAppUpdater().skipVersion(ver));

  ipcMain.handle('app:openLogs', async (_ev, vmName) => {
    fs.mkdirSync(vmStore.LOGS_DIR, { recursive: true });
    if (vmName) {
      const p = vmStore.getVmLogPath(vmName);
      if (fs.existsSync(p)) {
        await shell.openPath(p);
        return p;
      }
    }
    await shell.openPath(vmStore.LOGS_DIR);
    return vmStore.LOGS_DIR;
  });

  ipcMain.handle('app:copyText', (_ev, txt) => {
    clipboard.writeText(String(txt || ''));
    return true;
  });

  ipcMain.handle('app:openExternal', async (_ev, rawUrl) => {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:' || !ALLOWED_EXTERNAL_HOSTS.has(u.hostname)) {
      throw new Error(`Blocked external URL: ${rawUrl}`);
    }
    await shell.openExternal(rawUrl);
    return true;
  });

  ipcMain.handle('app:showWizard', () => {
    if (!mainWindow || mainWindow.isDestroyed()) createMainWindow();
    mainWindow.show();
    mainWindow.webContents.send('event:navigate', { route: '/wizard' });
    return true;
  });

  ipcMain.handle('app:completeWizard', () => {
    const store = vmStore.loadStore();
    store.wizardCompleted = true;
    vmStore.saveStore(store);
    return true;
  });

  ipcMain.handle('app:openMainView', (_ev, targetView, vmId) => {
    if (!mainWindow || mainWindow.isDestroyed()) createMainWindow();
    mainWindow.show();
    mainWindow.focus();
    mainWindow.webContents.send('event:navigate', { route: targetView, vmId });
    return true;
  });

  ipcMain.handle('app:quit', () => {
    app.quit();
  });

  ipcMain.handle('app:getThermalState', () => initThermalGuard().getSnapshot());
  ipcMain.handle('app:setEcoMode', (_ev, enabled) => {
    const store = vmStore.loadStore();
    store.ecoMode = Boolean(enabled);
    vmStore.saveStore(store);
    return initThermalGuard().update({ ecoMode: Boolean(enabled) });
  });
  ipcMain.handle('app:syncProcessQoS', async () => {
    const activePids = [...childPids.entries()]
      .filter(([, meta]) => meta.kind === 'qemu')
      .map(([pid]) => pid);
    return initThermalGuard().syncProcessQoS(activePids);
  });

  ipcMain.handle('env:checkSystem', () => engine.checkSystemRequirements());
  ipcMain.handle('env:checkEngine', () => engine.checkEngineDependencies());
  ipcMain.handle('deps:check', () => deps.checkDependencies());
  ipcMain.handle('deps:install', async () => {
    return deps.installMissingDependencies({
      onLog: (line) => sendToAllRenderers('deps:install-log', line),
      onProgress: (prog) => sendToAllRenderers('event:download-progress', prog),
      onLockNotice: (notice) => sendToAllRenderers('deps:lock-notice', notice)
    });
  });
  ipcMain.handle('deps:cancelInstall', () => deps.cancelDependencyInstall());
  ipcMain.handle('deps:pickVirtioIso', async () => {
    const res = await dialog.showOpenDialog({
      title: 'Select Downloaded virtio-win.iso',
      properties: ['openFile'],
      filters: [{ name: 'ISO Disk Images', extensions: ['iso'] }]
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    return deps.installVirtioFromLocalFile(res.filePaths[0], {
      onLog: (line) => sendToAllRenderers('deps:install-log', line)
    });
  });

  ipcMain.handle('env:downloadVirtio', async () => {
    const outPath = app.isPackaged
      ? deps.getAppSupportVirtioPath()
      : path.join(__dirname, '..', 'resources', 'drivers', 'virtio-win.iso');
    return deps.downloadVirtioIso({
      targetPath: outPath,
      onLog: (line) => sendToAllRenderers('deps:install-log', line),
      onProgress: (prog) => sendToAllRenderers('event:download-progress', prog)
    });
  });

  ipcMain.handle('env:buildToolsIso', async () => {
    const script = path.join(__dirname, '..', 'scripts', 'build-tools-iso.sh');
    if (!fs.existsSync(script)) {
      const engineInfo = engine.checkEngineDependencies();
      return {
        ok: Boolean(engineInfo.toolsIsoPath),
        output: engineInfo.toolsIsoPath ? `Using bundled ${engineInfo.toolsIsoPath}` : 'Tools ISO build script unavailable in packaged bundle.'
      };
    }
    const { stdout } = await execFileAsync('/bin/bash', [script], { env: process.env });
    return { ok: true, output: stdout };
  });

  ipcMain.handle('iso:pick', async () => {
    const res = await dialog.showOpenDialog({
      title: 'Select Windows 10, Windows 11, or Ubuntu ISO',
      properties: ['openFile'],
      filters: [{ name: 'Disk Images', extensions: ['iso', 'img'] }]
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    const info = vmStore.inspectIsoFile(res.filePaths[0]);
    const sha256 = await vmStore.computeFileSha256(res.filePaths[0]);
    return { ...info, sha256 };
  });

  ipcMain.handle('iso:inspect', async (_ev, filePath) => {
    const info = vmStore.inspectIsoFile(filePath);
    const sha256 = await vmStore.computeFileSha256(filePath);
    return { ...info, sha256 };
  });

  ipcMain.handle('vm:list', () => {
    const store = vmStore.loadStore();
    return store.vms.map((v) => {
      let isoCheck = null;
      if (v.isoPath) {
        try {
          isoCheck = vmStore.inspectIsoQuick(v.isoPath);
        } catch (err) {
          isoCheck = {
            path: v.isoPath,
            isIso9660Valid: false,
            warningMessage: `Cannot read ISO file (${err.message})`
          };
        }
      }
      return {
        ...v,
        isoCheck,
        runtime: publicRuntimeSnapshot(ensureRuntime(v.id))
      };
    });
  });

  ipcMain.handle('vm:create', async (_ev, spec) => {
    const okSpace = await warnIfLowDiskSpace('creating this virtual machine');
    if (!okSpace) {
      throw new Error('VM creation cancelled due to low macOS disk space (< 10 GB free).');
    }
    const store = vmStore.loadStore();
    const id = `vm-${Date.now()}`;
    const autoBalance = spec.autoBalance !== false;
    const resourceProfile = spec.resourceProfile || (autoBalance ? 'balanced' : 'manual');
    const physCores = engine.getPhysicalCpuCount();
    const balanced = engine.calculateAutoResources(
      os.totalmem(),
      physCores,
      resourceProfile === 'manual' ? 'balanced' : resourceProfile
    );
    const osType = spec.osType || 'windows11';
    const vm = {
      id,
      name: spec.name || (osType === 'windows10' ? 'Windows 10' : osType === 'ubuntu' ? 'Ubuntu Linux' : 'Windows 11'),
      osType,
      arch: spec.arch || (os.arch() === 'arm64' ? 'arm64' : 'x64'),
      preset: spec.preset || 'coding',
      autoBalance,
      resourceProfile,
      ramMB: resourceProfile !== 'manual' ? balanced.ramMB : Number(spec.ramMB) || balanced.ramMB,
      cpuCores:
        resourceProfile !== 'manual'
          ? balanced.cpuCores
          : Math.min(Number(spec.cpuCores) || balanced.cpuCores, physCores),
      diskGB: Number(spec.diskGB) || 80,
      isoPath: spec.isoPath || '',
      isoSha256: spec.isoSha256 || '',
      isoEjected: false,
      bootFromDiskFirst: false,
      storageController: spec.storageController || (osType === 'ubuntu' ? 'virtio-scsi' : 'sata'),
      safeInstallMode: Boolean(spec.safeInstallMode),
      safeGraphicsMode: Boolean(spec.safeGraphicsMode),
      ecoMode: Boolean(spec.ecoMode),
      audioDisabled: Boolean(spec.audioDisabled),
      enableRetinaHidpi: Boolean(spec.enableRetinaHidpi),
      enableHvEnlightenments: Boolean(spec.enableHvEnlightenments),
      autoPauseIdle: Boolean(spec.autoPauseIdle),
      enableIntelIommu: Boolean(spec.enableIntelIommu),
      uefiEnabled: spec.uefiEnabled !== false,
      tpmEnabled: osType === 'windows11' ? true : Boolean(spec.tpmEnabled),
      expressSetup: spec.expressSetup !== false,
      mountVirtio: spec.mountVirtio !== undefined ? Boolean(spec.mountVirtio) : spec.expressSetup !== false,
      mountTools: spec.expressSetup !== false,
      virtioDisk: false,
      sharedFolders: vmStore.defaultSharedFolders(),
      usbDevices: [],
      bidirectionalClipboard: true,
      autoResize: true,
      createdAt: new Date().toISOString()
    };

    const engineInfo = engine.checkEngineDependencies([], vm.arch);
    if (engineInfo.qemuImg) {
      await vmStore.provisionVmStorage(vm, engineInfo, engineInfo.qemuImg);
    }

    store.vms.push(vm);
    store.wizardCompleted = true;
    vmStore.saveStore(store);

    let isoCheck = null;
    if (vm.isoPath) {
      try { isoCheck = vmStore.inspectIsoQuick(vm.isoPath); } catch {}
    }
    const created = { ...vm, isoCheck, runtime: publicRuntimeSnapshot(ensureRuntime(vm.id)) };
    sendToAllRenderers('event:vms-updated', {});
    return created;
  });

  ipcMain.handle('vm:update', (_ev, vmId, patch) => {
    const store = vmStore.loadStore();
    const idx = store.vms.findIndex((v) => v.id === vmId);
    if (idx === -1) throw new Error('VM not found');
    store.vms[idx] = { ...store.vms[idx], ...patch };
    vmStore.syncSharedFolderLinks(store.vms[idx]);
    vmStore.saveStore(store);
    let isoCheck = null;
    if (store.vms[idx].isoPath) {
      try {
        isoCheck = vmStore.inspectIsoQuick(store.vms[idx].isoPath);
      } catch (err) {
        isoCheck = { path: store.vms[idx].isoPath, isIso9660Valid: false, warningMessage: err.message };
      }
    }
    const updated = { ...store.vms[idx], isoCheck };
    sendToAllRenderers('event:vms-updated', {});
    return updated;
  });

  ipcMain.handle('vm:delete', async (_ev, vmId) => {
    await stopVm(vmId, true);
    const rt = runtimes.get(vmId);
    clearRuntimeTimers(rt);
    runtimes.delete(vmId);
    vmStore.deleteVmStorage(vmId);
    const store = vmStore.loadStore();
    store.vms = store.vms.filter((v) => v.id !== vmId);
    vmStore.saveStore(store);
    sendToAllRenderers('event:vms-updated', {});
    return true;
  });

  ipcMain.handle('vm:start', (_ev, vmId) => startVm(vmId));
  ipcMain.handle('vm:stop', (_ev, vmId, force) => stopVm(vmId, force));
  ipcMain.handle('vm:reset', async (_ev, vmId) => {
    const rt = ensureRuntime(vmId);
    clearRuntimeTimers(rt);
    if (rt.qmp && rt.qmp.connected) {
      await rt.qmp.execute('system_reset');
      return publicRuntimeSnapshot(rt);
    }
    await stopVm(vmId, true);
    return startVm(vmId);
  });
  ipcMain.handle('vm:sendBootKey', async (_ev, vmId) => {
    const rt = ensureRuntime(vmId);
    if (rt.qmp && rt.qmp.connected) {
      await rt.qmp.execute('send-key', { keys: [{ type: 'qcode', data: 'ret' }] }).catch(() => {});
      await rt.qmp.execute('send-key', { keys: [{ type: 'qcode', data: 'spc' }] }).catch(() => {});
    }
    if (rt.vnc) {
      rt.vnc.sendKey(0xff0d, true);
      rt.vnc.sendKey(0x0020, true);
      setTimeout(() => {
        if (rt.vnc) {
          rt.vnc.sendKey(0xff0d, false);
          rt.vnc.sendKey(0x0020, false);
        }
      }, 60);
    }
    return true;
  });

  ipcMain.handle('vm:sendKeyName', async (_ev, vmId, qcode) => {
    const rt = ensureRuntime(vmId);
    if (qcode === 'esc' && Array.isArray(rt.bootKeyTimers)) {
      for (const t of rt.bootKeyTimers) clearTimeout(t);
      rt.bootKeyTimers = [];
    }
    if (rt.qmp && rt.qmp.connected) {
      await rt.qmp.execute('send-key', { keys: [{ type: 'qcode', data: qcode }] }).catch(() => {});
    }
    if (rt.vnc && qcode === 'esc') {
      rt.vnc.sendKey(0xff1b, true);
      setTimeout(() => rt.vnc && rt.vnc.sendKey(0xff1b, false), 60);
    }
    return true;
  });

  ipcMain.handle('vm:sendOobeBypass', async (_ev, vmId, step) => {
    const rt = ensureRuntime(vmId);
    if (rt.status !== 'running') {
      throw new Error('Start the VM first to run the OOBE Local Account Helper.');
    }
    if (step === 'shift-f10') {
      if (rt.qmp && rt.qmp.connected) {
        await rt.qmp
          .execute('send-key', {
            keys: [
              { type: 'qcode', data: 'shift' },
              { type: 'qcode', data: 'f10' }
            ]
          })
          .catch(() => {});
      }
      if (rt.vnc) {
        rt.vnc.sendKey(0xffe1, true);
        rt.vnc.sendKey(0xffc7, true);
        setTimeout(() => {
          if (rt.vnc) {
            rt.vnc.sendKey(0xffc7, false);
            rt.vnc.sendKey(0xffe1, false);
          }
        }, 80);
      }
      return { ok: true, action: 'shift-f10' };
    }

    const cmdText = 'oobe\\bypassnro';
    clipboard.writeText(cmdText);
    if (rt.coherence && rt.toolsConnected) {
      rt.coherence.syncClipboard(cmdText);
    }
    const qcodes = ['o', 'o', 'b', 'e', 'backslash', 'b', 'y', 'p', 'a', 's', 's', 'n', 'r', 'o', 'ret'];
    if (rt.qmp && rt.qmp.connected) {
      for (const qc of qcodes) {
        await rt.qmp.execute('send-key', { keys: [{ type: 'qcode', data: qc }] }).catch(() => {});
        await new Promise((r) => setTimeout(r, 30));
      }
    } else if (rt.vnc) {
      for (const ch of 'oobe\\bypassnro') {
        rt.vnc.sendKey(ch.charCodeAt(0), true);
        rt.vnc.sendKey(ch.charCodeAt(0), false);
      }
      rt.vnc.sendKey(0xff0d, true);
      rt.vnc.sendKey(0xff0d, false);
    }
    return { ok: true, action: 'bypassnro' };
  });

  ipcMain.handle('vm:compactDisk', async (_ev, vmId) => {
    const rt = ensureRuntime(vmId);
    if (rt.status !== 'stopped') {
      throw new Error('Shut down the VM before compacting its .qcow2 virtual disk.');
    }
    const engineInfo = engine.checkEngineDependencies();
    const paths = vmStore.getVmPaths(vmId);
    const result = await engine.compactQcow2Disk(paths.diskPath, engineInfo.qemuImg);
    sendToAllRenderers('event:vms-updated', {});
    return result;
  });

  ipcMain.handle('vm:getStorageInfo', async (_ev, vmId) => {
    const store = vmStore.loadStore();
    const vm = store.vms.find((v) => v.id === vmId);
    if (!vm) return null;
    const engineInfo = engine.checkEngineDependencies();
    return vmStore.inspectVmStorage(vm, engineInfo.qemuImg);
  });

  ipcMain.handle('vm:removeIsoFile', async (_ev, vmId, deleteFromDisk = false) => {
    const store = vmStore.loadStore();
    const vm = store.vms.find((v) => v.id === vmId);
    if (!vm) throw new Error('VM not found');
    const prevIso = vm.isoPath;
    vm.isoPath = '';
    vm.isoSha256 = '';
    vm.isoEjected = true;
    vm.bootFromDiskFirst = true;
    vmStore.saveStore(store);

    let deletedFile = false;
    if (deleteFromDisk && prevIso && fs.existsSync(prevIso)) {
      const parentWin = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
      const confirm = parentWin
        ? await dialog.showMessageBox(parentWin, {
            type: 'warning',
            title: 'Delete Installer ISO File?',
            message: `Move "${path.basename(prevIso)}" from Mac disk permanently?`,
            detail: prevIso,
            buttons: ['Delete ISO File', 'Keep File (Detach Only)'],
            defaultId: 1,
            cancelId: 1
          })
        : { response: 1 };
      if (confirm.response === 0) {
        await shell.trashItem(prevIso).catch(() => fs.unlinkSync(prevIso));
        deletedFile = true;
      }
    }
    sendToAllRenderers('event:vms-updated', {});
    return { detached: true, deletedFile };
  });

  ipcMain.handle('vm:pruneSnapshots', async (_ev, vmId) => {
    const rt = ensureRuntime(vmId);
    if (rt.status !== 'stopped') {
      throw new Error('Shut down the VM before pruning unused snapshots.');
    }
    const engineInfo = engine.checkEngineDependencies();
    const paths = vmStore.getVmPaths(vmId);
    const meta = vmStore.readSnapshotMetadata(vmId);
    const toDelete = meta.filter((s) => !s.active);
    for (const snap of toDelete) {
      if (engineInfo.qemuImg && fs.existsSync(paths.diskPath)) {
        const args = engine.buildSnapshotCommands(paths.diskPath, 'delete', snap.id);
        await execFileAsync(engineInfo.qemuImg, args).catch(() => {});
      }
    }
    const kept = meta.filter((s) => s.active);
    vmStore.writeSnapshotMetadata(vmId, kept);
    sendToAllRenderers('event:vms-updated', {});
    return { removedCount: toDelete.length, remainingCount: kept.length };
  });

  ipcMain.handle('vm:bootFromIso', async (_ev, vmId) => {
    const store = vmStore.loadStore();
    const vm = store.vms.find((v) => v.id === vmId);
    if (!vm || !vm.isoPath) {
      throw new Error('No installer ISO is configured on this VM.');
    }
    vm.isoEjected = false;
    vm.bootFromDiskFirst = false;
    vmStore.saveStore(store);
    const rt = ensureRuntime(vmId);
    sendToAllRenderers('event:vms-updated', {});
    if (rt.status === 'running') {
      await stopVm(vmId, false);
      return startVm(vmId);
    }
    return startVm(vmId);
  });

  ipcMain.handle('vm:executeFix', async (_ev, vmId, fixAction) => {
    const store = vmStore.loadStore();
    const vm = store.vms.find((v) => v.id === vmId);
    if (!vm) throw new Error('VM not found');
    const rt = ensureRuntime(vmId);

    if (fixAction === 'cleanupLocks') {
      await cleanupOrphanedProcessesForVm(vmId);
      rt.diagnostic = null;
      rt.fallbackNotice = null;
      return startVm(vmId);
    }
    if (fixAction === 'resetNvram') {
      const engineInfo = engine.checkEngineDependencies([], vm.arch);
      await vmStore.ensureVmNvram(vm, engineInfo, engineInfo.qemuImg, true);
      rt.diagnostic = null;
      rt.fallbackNotice = null;
      sendToAllRenderers('event:vm-state', publicRuntimeSnapshot(rt));
      return true;
    }
    if (fixAction === 'switchToSata') {
      vm.storageController = 'sata';
      vmStore.saveStore(store);
      rt.diagnostic = null;
      sendToAllRenderers('event:vms-updated', {});
      return true;
    }
    if (fixAction === 'enableSafeInstall') {
      vm.safeInstallMode = true;
      vm.storageController = 'sata';
      vmStore.saveStore(store);
      rt.diagnostic = null;
      sendToAllRenderers('event:vms-updated', {});
      return true;
    }
    if (fixAction === 'enableBalanced') {
      const bal = engine.calculateAutoResources();
      vm.autoBalance = true;
      vm.resourceProfile = 'balanced';
      vm.ramMB = bal.ramMB;
      vm.cpuCores = bal.cpuCores;
      vmStore.saveStore(store);
      rt.diagnostic = null;
      sendToAllRenderers('event:vms-updated', {});
      return true;
    }
    if (fixAction === 'openLogs') {
      const lp = vmStore.getVmLogPath(vm.name);
      if (fs.existsSync(lp)) shell.showItemInFolder(lp);
      else shell.openPath(vmStore.LOGS_DIR);
      return true;
    }
    return false;
  });

  ipcMain.handle('vm:dropFiles', async (_ev, vmId, filePaths) => {
    const rt = ensureRuntime(vmId);
    const paths = vmStore.getVmPaths(vmId);
    const dropDir = path.join(paths.shareDir, 'DroppedFiles');
    fs.mkdirSync(dropDir, { recursive: true });

    const copied = [];
    for (const src of Array.isArray(filePaths) ? filePaths : []) {
      if (!src || !fs.existsSync(src)) continue;
      const stat = fs.statSync(src);
      if (!stat.isFile()) continue;
      const parsed = path.parse(src);
      let destName = parsed.base;
      let destPath = path.join(dropDir, destName);
      let n = 1;
      while (fs.existsSync(destPath)) {
        destName = `${parsed.name} (${n++})${parsed.ext}`;
        destPath = path.join(dropDir, destName);
      }
      fs.copyFileSync(src, destPath);
      copied.push(destName);
    }

    if (copied.length === 0) {
      throw new Error('No readable files were dropped.');
    }

    const firstWinPath = `\\\\10.0.2.4\\qemu\\DroppedFiles\\${copied[0]}`;
    let openedInGuest = false;
    if (rt.coherence && rt.toolsConnected) {
      rt.coherence.launchApp(firstWinPath);
      openedInGuest = true;
    } else {
      clipboard.writeText(firstWinPath);
    }
    return {
      copied,
      firstWinPath,
      openedInGuest
    };
  });

  ipcMain.handle('vm:resetNvram', async (_ev, vmId) => {
    const store = vmStore.loadStore();
    const vm = store.vms.find((v) => v.id === vmId) || { id: vmId, arch: os.arch() === 'arm64' ? 'arm64' : 'x64' };
    const engineInfo = engine.checkEngineDependencies([], vm.arch);
    await vmStore.ensureVmNvram(vm, engineInfo, engineInfo.qemuImg, true);
    return true;
  });

  ipcMain.handle('vm:pause', async (_ev, vmId) => {
    const rt = ensureRuntime(vmId);
    if (rt.qmp && rt.qmp.connected) await rt.qmp.pause();
    rt.status = 'paused';
    sendToAllRenderers('event:vm-state', publicRuntimeSnapshot(rt));
    return publicRuntimeSnapshot(rt);
  });

  ipcMain.handle('vm:resume', async (_ev, vmId) => {
    const rt = ensureRuntime(vmId);
    if (rt.qmp && rt.qmp.connected) await rt.qmp.resume();
    rt.status = 'running';
    sendToAllRenderers('event:vm-state', publicRuntimeSnapshot(rt));
    return publicRuntimeSnapshot(rt);
  });

  ipcMain.handle('vm:ejectIso', async (_ev, vmId) => {
    const rt = ensureRuntime(vmId);
    if (rt.qmp && rt.qmp.connected) {
      await rt.qmp.execute('eject', { id: 'cd0_dev', force: true }).catch(() =>
        rt.qmp.ejectCd('winiso').catch(() => rt.qmp.ejectCd('cd0').catch(() => {}))
      );
    }
    const store = vmStore.loadStore();
    const vm = store.vms.find((v) => v.id === vmId);
    if (vm) {
      vm.isoEjected = true;
      vm.bootFromDiskFirst = true;
      vmStore.saveStore(store);
    }
    sendToAllRenderers('event:vms-updated', {});
    return true;
  });

  ipcMain.handle('vm:mountToolsIso', async (_ev, vmId) => {
    const store = vmStore.loadStore();
    const vm = store.vms.find((v) => v.id === vmId);
    if (vm) {
      vm.mountTools = true;
      vm.mountVirtio = true;
      vm.cleanIsoBoot = false;
      vmStore.saveStore(store);
    }
    const engineInfo = engine.checkEngineDependencies([], vm?.arch);
    const rt = ensureRuntime(vmId);
    let liveMounted = false;
    let needsRestart = false;
    if (rt.status === 'running' && rt.qmp && rt.qmp.connected && engineInfo.toolsIsoPath) {
      try {
        await rt.qmp.execute('blockdev-change-medium', {
          id: 'cd2_dev',
          filename: engineInfo.toolsIsoPath,
          format: 'raw'
        });
        liveMounted = true;
      } catch {
        try {
          await rt.qmp.execute('blockdev-change-medium', {
            id: 'cd0_dev',
            filename: engineInfo.toolsIsoPath,
            format: 'raw'
          });
          liveMounted = true;
        } catch {
          needsRestart = true;
        }
      }
    }
    sendToAllRenderers('event:vms-updated', {});
    return {
      toolsIsoPath: engineInfo.toolsIsoPath,
      virtioIsoPath: engineInfo.virtioIsoPath,
      toolsConnected: rt.toolsConnected,
      liveMounted,
      needsRestart
    };
  });

  ipcMain.handle('vm:setViewMode', (_ev, vmId, mode) => setVmViewMode(vmId, mode));
  ipcMain.handle('vm:runtimeState', (_ev, vmId) => publicRuntimeSnapshot(ensureRuntime(vmId)));

  // Snapshots Manager (.qcow2 delta snapshots via qemu-img / QMP)
  ipcMain.handle('vm:snapshots:list', async (_ev, vmId) => {
    const meta = vmStore.readSnapshotMetadata(vmId);
    const engineInfo = engine.checkEngineDependencies();
    const paths = vmStore.getVmPaths(vmId);
    const deltas = await vmStore.readQcow2SnapshotDeltas(paths.diskPath, engineInfo.qemuImg);
    return meta.map((s) => {
      if (deltas.has(s.id)) {
        const vmStateBytes = deltas.get(s.id);
        return {
          ...s,
          deltaMB: Math.round((vmStateBytes / 1024 ** 2) * 10) / 10
        };
      }
      return s;
    });
  });

  ipcMain.handle('vm:snapshots:create', async (_ev, vmId, name, note, thumbnailDataUrl, forceLive = false) => {
    const okSpace = await warnIfLowDiskSpace('creating a snapshot');
    if (!okSpace) {
      throw new Error('Snapshot cancelled due to low macOS disk space (< 10 GB free).');
    }
    const rt = ensureRuntime(vmId);
    const safety = engine.checkSnapshotSafety({
      isRunning: Boolean(rt.qmp && rt.qmp.connected),
      hvfEnabled: true
    });
    if (!safety.safe && !forceLive) {
      throw new Error(safety.warning);
    }
    const engineInfo = engine.checkEngineDependencies();
    const paths = vmStore.getVmPaths(vmId);
    const snapId = `snap_${Date.now()}`;
    const snapName = name || `Snapshot ${new Date().toLocaleTimeString()}`;

    if (rt.qmp && rt.qmp.connected) {
      await rt.qmp.humanMonitorCommand(`savevm ${snapId}`);
    } else if (engineInfo.qemuImg && fs.existsSync(paths.diskPath)) {
      const args = engine.buildSnapshotCommands(paths.diskPath, 'create', snapId);
      await execFileAsync(engineInfo.qemuImg, args);
    } else {
      throw new Error('Virtual disk does not exist yet — start the VM once before taking snapshots.');
    }

    const resolvedThumb = thumbnailDataUrl || captureVncThumbnailDataUrl(rt);
    const deltas = await vmStore.readQcow2SnapshotDeltas(paths.diskPath, engineInfo.qemuImg);
    const deltaBytes = deltas.get(snapId) || 0;
    const deltaMB = Math.round((deltaBytes / 1024 ** 2) * 10) / 10;

    let sizeGB = 0;
    try {
      sizeGB = Math.round((fs.statSync(paths.diskPath).size / 1024 ** 3) * 100) / 100;
    } catch {
      sizeGB = 0;
    }

    const items = vmStore.readSnapshotMetadata(vmId);
    const next = items.map((s) => ({ ...s, active: false }));
    next.push({
      id: snapId,
      name: snapName,
      note: note || 'Delta checkpoint in .qcow2 (no base disk duplication)',
      createdAt: new Date().toISOString(),
      deltaMB,
      sizeGB: deltaMB > 0 ? Math.round((deltaMB / 1024) * 100) / 100 : sizeGB || 0.1,
      thumbnailDataUrl: resolvedThumb || '',
      active: true
    });
    return vmStore.writeSnapshotMetadata(vmId, next);
  });

  ipcMain.handle('vm:snapshots:restore', async (_ev, vmId, snapshotId, forceLive = false) => {
    const rt = ensureRuntime(vmId);
    const safety = engine.checkSnapshotSafety({
      isRunning: Boolean(rt.qmp && rt.qmp.connected),
      hvfEnabled: true
    });
    if (!safety.safe && !forceLive) {
      throw new Error('Shut down the VM before restoring an HVF .qcow2 snapshot.');
    }
    const engineInfo = engine.checkEngineDependencies();
    const paths = vmStore.getVmPaths(vmId);

    if (rt.qmp && rt.qmp.connected) {
      await rt.qmp.humanMonitorCommand(`loadvm ${snapshotId}`);
      if (rt.vnc) rt.vnc.requestUpdate(false);
    } else if (engineInfo.qemuImg && fs.existsSync(paths.diskPath)) {
      const args = engine.buildSnapshotCommands(paths.diskPath, 'restore', snapshotId);
      await execFileAsync(engineInfo.qemuImg, args);
    } else {
      throw new Error('Cannot restore snapshot: VM disk missing.');
    }

    const items = vmStore.readSnapshotMetadata(vmId).map((s) => ({
      ...s,
      active: s.id === snapshotId
    }));
    return vmStore.writeSnapshotMetadata(vmId, items);
  });

  ipcMain.handle('vm:snapshots:delete', async (_ev, vmId, snapshotId) => {
    const rt = ensureRuntime(vmId);
    const engineInfo = engine.checkEngineDependencies();
    const paths = vmStore.getVmPaths(vmId);

    if (rt.qmp && rt.qmp.connected) {
      await rt.qmp.humanMonitorCommand(`delvm ${snapshotId}`).catch(() => {});
    } else if (engineInfo.qemuImg && fs.existsSync(paths.diskPath)) {
      const args = engine.buildSnapshotCommands(paths.diskPath, 'delete', snapshotId);
      await execFileAsync(engineInfo.qemuImg, args).catch(() => {});
    }

    const items = vmStore.readSnapshotMetadata(vmId).filter((s) => s.id !== snapshotId);
    return vmStore.writeSnapshotMetadata(vmId, items);
  });

  ipcMain.handle('sharedFolders:pick', async () => {
    const res = await dialog.showOpenDialog({
      title: 'Choose macOS Folder to Share with Windows',
      properties: ['openDirectory']
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    const p = res.filePaths[0];
    return {
      id: `custom-${Date.now()}`,
      name: path.basename(p),
      displayPath: p.replace(os.homedir(), '~'),
      hostPath: p,
      enabled: true
    };
  });

  ipcMain.handle('usb:list', async () => {
    try {
      const { stdout } = await execFileAsync('/usr/sbin/system_profiler', ['SPUSBDataType', '-json']);
      const data = JSON.parse(stdout);
      const found = [];
      const walk = (nodes) => {
        if (!Array.isArray(nodes)) return;
        for (const node of nodes) {
          if (node._name && node.vendor_id && node.product_id && !node._name.includes('Root Hub')) {
            found.push({
              name: node._name,
              vendorId: node.vendor_id.split(' ')[0],
              productId: node.product_id.split(' ')[0],
              enabled: false
            });
          }
          if (node._items) walk(node._items);
        }
      };
      walk(data.SPUSBDataType);
      return found;
    } catch {
      return [];
    }
  });

  ipcMain.handle('vnc:pointer', (_ev, vmId, x, y, mask) => {
    const rt = runtimes.get(vmId);
    if (rt && rt.vnc) rt.vnc.sendPointer(x, y, mask);
  });

  ipcMain.handle('vnc:relativePointer', (_ev, vmId, dx, dy) => {
    const rt = runtimes.get(vmId);
    if (rt && rt.coherence && rt.toolsConnected) {
      rt.coherence.sendInput({ kind: 'relmousemove', x: Math.round(dx), y: Math.round(dy) });
      return { viaTools: true };
    }
    return { viaTools: false };
  });

  ipcMain.handle('vnc:key', (_ev, vmId, keysym, down) => {
    const rt = runtimes.get(vmId);
    if (rt && rt.vnc) rt.vnc.sendKey(keysym, down);
  });

  ipcMain.handle('vnc:wheel', (_ev, vmId, x, y, deltaY) => {
    const rt = runtimes.get(vmId);
    if (rt && rt.vnc) rt.vnc.sendWheel(x, y, deltaY);
  });

  ipcMain.handle('vnc:refresh', (ev, vmId) => {
    const rt = runtimes.get(vmId);
    if (rt && rt.vnc) {
      if (rt.vnc.width && rt.vnc.height) {
        ev.sender.send('event:vnc-size', { vmId, width: rt.vnc.width, height: rt.vnc.height });
      }
      const snap = rt.vnc.getSnapshotFrame();
      if (snap) {
        ev.sender.send('event:vnc-frame', {
          vmId,
          x: 0,
          y: 0,
          w: snap.w,
          h: snap.h,
          fbWidth: snap.width,
          fbHeight: snap.height,
          data: new Uint8Array(snap.rgba)
        });
      }
      rt.vnc.requestUpdate(false);
    }
  });

  ipcMain.handle('coherence:launchApp', (_ev, vmId, appPath) => {
    const rt = runtimes.get(vmId);
    if (rt && rt.coherence) return rt.coherence.launchApp(appPath);
    return false;
  });

  ipcMain.handle('coherence:input', (_ev, vmId, evPayload) => {
    const rt = runtimes.get(vmId);
    if (rt && rt.coherence) return rt.coherence.sendInput(evPayload);
    return false;
  });

  ipcMain.handle('coherence:getLatestFrame', (_ev, vmId, hwnd) => {
    return coherenceLatestFrames.get(`${vmId}:${hwnd}`) || null;
  });
}

app.whenReady().then(() => {
  app.setName('HyperDesk');
  app.setAboutPanelOptions({
    applicationName: 'HyperDesk',
    applicationVersion: app.getVersion(),
    copyright: 'Copyright © 2026 HyperDesk. Free Forever & Open Source.',
    credits: 'Powered by QEMU, Apple Hypervisor Framework (HVF), VirtIO-SCSI, swtpm, and Go Coherence Bridge.'
  });
  vmStore.cleanupOrphanedSockets();
  initThermalGuard();
  registerIpcHandlers();
  buildAppMenu();
  createMainWindow();
  createTray();
  startTelemetryAndClipboardLoop();

  // Non-blocking periodic GitHub Release + Electron-Updater checks (silent when offline)
  initAppUpdater().startPeriodicChecks();

  globalShortcut.register('Control+Command+C', () => {
    toggleCoherenceForActiveVm();
  });

  // Pause running VMs on Mac sleep and resume cleanly + sync guest clock on wake
  powerMonitor.on('suspend', () => {
    for (const rt of runtimes.values()) {
      if (rt.status === 'running' && rt.qmp && rt.qmp.connected) {
        rt.autoPausedBySleep = true;
        rt.qmp.pause().catch(() => {});
        rt.status = 'paused';
        sendToAllRenderers('event:vm-state', publicRuntimeSnapshot(rt));
      }
    }
  });

  powerMonitor.on('resume', () => {
    for (const rt of runtimes.values()) {
      if (rt.autoPausedBySleep && rt.status === 'paused' && rt.qmp && rt.qmp.connected) {
        rt.autoPausedBySleep = false;
        rt.qmp.resume().catch(() => {});
        rt.status = 'running';
        const paths = vmStore.getVmPaths(rt.vmId);
        setTimeout(() => syncGuestClockBestEffort(paths.gaSock), 600);
        sendToAllRenderers('event:vm-state', publicRuntimeSnapshot(rt));
      }
    }
  });

  powerMonitor.on('shutdown', async (ev) => {
    ev?.preventDefault?.();
    const activeVms = [...runtimes.values()].filter(
      (r) => r.qemuProc && r.qemuProc.exitCode === null
    );
    if (activeVms.length > 0 && !isQuittingApp) {
      isQuittingApp = true;
      await Promise.race([
        Promise.all(activeVms.map((r) => stopVm(r.vmId, false).catch(() => {}))),
        new Promise((r) => setTimeout(r, 9000))
      ]);
      reapAllTrackedChildren();
      vmStore.cleanupOrphanedSockets();
    }
    app.quit();
  });

  app.on('activate', () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      createMainWindow();
    } else {
      mainWindow.show();
    }
  });
});

process.on('uncaughtException', (err) => {
  console.error('[HyperDesk uncaughtException]', err);
  reapAllTrackedChildren();
});

process.on('exit', () => {
  reapAllTrackedChildren();
});

app.on('before-quit', async (ev) => {
  if (isQuittingApp) return;
  const activeVms = [...runtimes.values()].filter(
    (r) => r.qemuProc && r.qemuProc.exitCode === null
  );
  globalShortcut.unregisterAll();
  if (clipboardTimer) clearInterval(clipboardTimer);
  if (telemetryTimer) clearInterval(telemetryTimer);
  appUpdater?.stopPeriodicChecks();
  thermalGuard?.stop();

  if (activeVms.length > 0 && !isApplyingUpdate) {
    ev.preventDefault();
    const parentWin =
      mainWindow && !mainWindow.isDestroyed()
        ? mainWindow
        : guestWindowModeWin && !guestWindowModeWin.isDestroyed()
        ? guestWindowModeWin
        : null;
    const choice = parentWin
      ? await dialog.showMessageBox(parentWin, {
          type: 'question',
          title: 'HyperDesk — Virtual Machine Running',
          message: `${activeVms.length} virtual machine(s) still running.`,
          detail:
            'Shut down running virtual machines cleanly before quitting to avoid Windows disk corruption.',
          buttons: ['Shut Down VMs & Quit', 'Force Stop & Quit', 'Cancel'],
          defaultId: 0,
          cancelId: 2
        })
      : { response: 0 };
    if (choice.response === 2) {
      return;
    }
    const force = choice.response === 1;
    isQuittingApp = true;
    await Promise.race([
      Promise.all(activeVms.map((r) => stopVm(r.vmId, force).catch(() => {}))),
      new Promise((r) => setTimeout(r, 11000))
    ]);
    reapAllTrackedChildren();
    vmStore.cleanupOrphanedSockets();
    app.quit();
  } else {
    reapAllTrackedChildren();
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
