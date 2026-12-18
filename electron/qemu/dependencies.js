const fs = require('fs');
const os = require('os');
const dns = require('dns');
const path = require('path');
const http = require('http');
const https = require('https');
const { spawn } = require('child_process');

const SEARCH_BIN_DIRS = [
  '/opt/local/bin',
  '/opt/local/sbin',
  '/opt/homebrew/bin',
  '/opt/homebrew/sbin',
  '/usr/local/bin',
  '/usr/local/sbin',
  '/usr/bin',
  '/bin',
  '/usr/sbin',
  '/sbin'
];

const EDK2_SHARE_DIRS = [
  '/opt/local/share/qemu',
  '/opt/homebrew/share/qemu',
  '/usr/local/share/qemu'
];

const SMBD_CANDIDATES = [
  '/opt/local/sbin/smbd',
  '/opt/homebrew/sbin/smbd',
  '/usr/local/sbin/smbd'
];

const VIRTIO_DOWNLOAD_URL =
  'https://fedorapeople.org/groups/virt/virtio-win/direct-downloads/stable-virtio/virtio-win.iso';

const MIN_VIRTIO_ISO_BYTES = 50 * 1024 * 1024;
const MAX_VIRTIO_ISO_BYTES = 2 * 1024 ** 3;
const DOWNLOAD_IDLE_TIMEOUT_MS = 30000;

const MACPORTS_LOCK_RECOVERY_CMD =
  'ps aux | grep port; sudo rm -f /opt/local/var/macports/registry/.registry.lock && sudo /opt/local/bin/port selfupdate && sudo /opt/local/bin/port install qemu swtpm';

function appendLog(onLog, msg) {
  if (!onLog || msg == null) return;
  const text = String(msg);
  onLog(text.endsWith('\n') ? text : `${text}\n`);
}

function getEnrichedPath(basePath = process.env.PATH || '') {
  const existing = basePath.split(':').filter(Boolean);
  const combined = [...SEARCH_BIN_DIRS, ...existing];
  return Array.from(new Set(combined)).join(':');
}

function resolveBinary(name, extraDirs = []) {
  const dirs = Array.from(
    new Set([...extraDirs, ...SEARCH_BIN_DIRS, ...(process.env.PATH || '').split(':').filter(Boolean)])
  );
  for (const dir of dirs) {
    const candidate = path.join(dir, name);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // continue
    }
  }
  return null;
}

function resolveSmbdBinary(candidates = SMBD_CANDIDATES) {
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // continue
    }
  }
  return null;
}

function findFirstExisting(pathsList, minBytes = 1) {
  for (const p of pathsList) {
    if (!p) continue;
    try {
      const stat = fs.statSync(p);
      if (stat.isFile() && stat.size >= minBytes) return p;
    } catch {
      // continue
    }
  }
  return null;
}

function findEdk2FirmwarePaths() {
  const dirs = [...EDK2_SHARE_DIRS];
  for (const cellar of ['/opt/homebrew/Cellar/qemu', '/usr/local/Cellar/qemu']) {
    try {
      if (fs.existsSync(cellar)) {
        for (const ver of fs.readdirSync(cellar)) {
          dirs.unshift(path.join(cellar, ver, 'share', 'qemu'));
        }
      }
    } catch {
      // ignore
    }
  }

  const pick = (filenames) =>
    findFirstExisting(dirs.flatMap((d) => filenames.map((n) => path.join(d, n))));

  const x64Code = pick(['edk2-x86_64-code.fd', 'OVMF_CODE.fd']);
  const x64Vars = pick(['edk2-i386-vars.fd', 'edk2-x86_64-vars.fd', 'OVMF_VARS.fd']);
  const arm64Code = pick(['edk2-aarch64-code.fd', 'QEMU_EFI.fd']);
  const arm64Vars = pick(['edk2-arm-vars.fd', 'edk2-aarch64-vars.fd', 'QEMU_VARS.fd']);

  return {
    x64Code,
    x64Vars,
    arm64Code,
    arm64Vars,
    x64Ready: Boolean(x64Code && x64Vars),
    arm64Ready: Boolean(arm64Code && arm64Vars)
  };
}

function getAppSupportVirtioPath() {
  return path.join(os.homedir(), 'Library', 'Application Support', 'HyperDesk', 'drivers', 'virtio-win.iso');
}

function resolveVirtioIsoPath() {
  const preferred = getAppSupportVirtioPath();
  if (findFirstExisting([preferred], MIN_VIRTIO_ISO_BYTES)) return preferred;

  const appRoot = path.resolve(__dirname, '..', '..');
  const bundled = findFirstExisting(
    [
      process.resourcesPath ? path.join(process.resourcesPath, 'drivers', 'virtio-win.iso') : null,
      path.join(appRoot, 'resources', 'drivers', 'virtio-win.iso')
    ],
    MIN_VIRTIO_ISO_BYTES
  );
  return bundled || null;
}

function detectMacPortsLockNotice(outputText = '') {
  const txt = String(outputText || '');
  if (/Waiting for lock on[^\n]*\.registry\.lock/i.test(txt)) {
    return {
      locked: true,
      message:
        'MacPorts is waiting for its registry lock (another port sync/install is running in the background). Wait 1–2 minutes; if it stays stuck, use the stale-lock recovery command below.',
      recoveryCommand: MACPORTS_LOCK_RECOVERY_CMD
    };
  }
  return null;
}

function buildManualInstallCommand(deps) {
  const arch = deps?.arch || (os.arch() === 'arm64' ? 'arm64' : 'x64');
  const isIntel = arch === 'x64';
  const commands = [];
  const needQemuOrSwtpm = !deps?.qemu || !deps?.qemuImg || !deps?.swtpm || !deps?.uefiFirmware;

  if (needQemuOrSwtpm) {
    if (isIntel) {
      if (deps?.port) {
        commands.push('sudo /opt/local/bin/port install qemu swtpm');
      } else {
        commands.push(
          'xcode-select --install || true; echo "Install MacPorts .pkg from https://www.macports.org/install.php then run:"; sudo /opt/local/bin/port install qemu swtpm'
        );
      }
    } else if (deps?.port && !deps?.brew) {
      commands.push('sudo /opt/local/bin/port install qemu swtpm');
    } else if (deps?.brew) {
      commands.push('brew install qemu swtpm');
    } else {
      commands.push(
        '/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)" && ' +
          '(test -x /opt/homebrew/bin/brew && eval "$(/opt/homebrew/bin/brew shellenv)" || eval "$(/usr/local/bin/brew shellenv)") && ' +
          'brew install qemu swtpm'
      );
    }
  }

  if (!deps?.virtioIso) {
    const destDir = '"$HOME/Library/Application Support/HyperDesk/drivers"';
    const partFile = '"$HOME/Library/Application Support/HyperDesk/drivers/virtio-win.iso.part"';
    const finalFile = '"$HOME/Library/Application Support/HyperDesk/drivers/virtio-win.iso"';
    commands.push(
      `mkdir -p ${destDir} && curl -fSL --http1.1 --retry 3 "${VIRTIO_DOWNLOAD_URL}" -o ${partFile} && mv ${partFile} ${finalFile}`
    );
  }

  if (commands.length === 0) {
    return isIntel || deps?.packageManager === 'port'
      ? 'sudo /opt/local/bin/port upgrade qemu swtpm'
      : 'brew upgrade qemu swtpm';
  }
  return commands.join(' && ');
}

function resolveDependenciesWithOverrides(opts = {}) {
  const hostArch = opts.arch || (os.arch() === 'arm64' ? 'arm64' : 'x64');
  const findBin = opts.resolveBinary || resolveBinary;
  const findSmbd = opts.resolveSmbd || resolveSmbdBinary;
  const fwFinder = opts.findEdk2FirmwarePaths || findEdk2FirmwarePaths;
  const virtioFinder = opts.resolveVirtioIsoPath || resolveVirtioIsoPath;

  const brew = findBin('brew');
  const port = findBin('port');
  const qemuX64 = findBin('qemu-system-x86_64');
  const qemuArm64 = findBin('qemu-system-aarch64');
  const qemu = hostArch === 'arm64' ? qemuArm64 || qemuX64 : qemuX64 || qemuArm64;
  const qemuImg = findBin('qemu-img');
  const swtpm = findBin('swtpm');
  const smbd = findSmbd();
  const fw = fwFinder();
  const uefiFirmware =
    hostArch === 'arm64'
      ? fw.arm64Ready
        ? fw.arm64Code
        : null
      : fw.x64Ready
      ? fw.x64Code
      : null;
  const virtioIso = virtioFinder();

  // Homebrew 7.0 moved Intel Macs to Tier 3 and recommends MacPorts
  const packageManager = hostArch === 'x64' ? (port || !brew ? 'port' : 'brew') : brew ? 'brew' : 'port';
  const needsMacPortsInstall = hostArch === 'x64' && !port && (!qemu || !qemuImg || !swtpm || !uefiFirmware);
  const allReady = Boolean(qemu && qemuImg && swtpm && uefiFirmware && virtioIso);

  const summary = {
    arch: hostArch,
    isIntel: hostArch === 'x64',
    brew,
    port,
    packageManager,
    needsMacPortsInstall,
    macPortsUrl: 'https://www.macports.org/install.php',
    macPortsLockRecoveryCmd: MACPORTS_LOCK_RECOVERY_CMD,
    qemu,
    qemuX64,
    qemuArm64,
    qemuImg,
    swtpm,
    smbd,
    smbdNotice: smbd
      ? null
      : packageManager === 'port'
      ? 'Optional Shared Folders SMB server (smbd) not installed — VMs still boot normally with NAT networking. Install later: sudo /opt/local/bin/port install samba4'
      : 'Optional Shared Folders SMB server (smbd) not installed — VMs still boot normally with NAT networking. Install later: brew install samba',
    uefiFirmware,
    uefiDetails: fw,
    virtioIso,
    virtioTargetPath: getAppSupportVirtioPath(),
    allReady
  };
  summary.manualCommand = buildManualInstallCommand(summary);
  return summary;
}

function checkDependencies() {
  return resolveDependenciesWithOverrides();
}

async function checkInternetConnectivity() {
  for (const host of ['fedorapeople.org', 'github.com', 'www.macports.org']) {
    try {
      await dns.promises.lookup(host);
      return true;
    } catch {
      // try next host
    }
  }
  return false;
}

function unlinkQuietly(filePath) {
  try {
    if (filePath && fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // ignore cleanup failures
  }
}

function verifyDownloadedSize(filePath, minBytes = MIN_VIRTIO_ISO_BYTES) {
  const stat = fs.statSync(filePath);
  if (!stat.isFile() || stat.size < minBytes) {
    throw new Error(
      `Downloaded file is incomplete (${Math.round(stat.size / 1024)} KB, expected >= ${Math.round(
        minBytes / 1024 ** 2
      )} MB).`
    );
  }
}

let isInstalling = false;
let activeCancelFn = null;

function downloadViaNodeHttp(url, destPath, onProgress, onLog, options = {}) {
  const {
    maxRedirects = 10,
    minBytes = MIN_VIRTIO_ISO_BYTES,
    idleTimeoutMs = DOWNLOAD_IDLE_TIMEOUT_MS,
    registerCancel
  } = options;

  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const tmpPath = `${destPath}.part`;
    unlinkQuietly(tmpPath);

    let settled = false;
    let activeReq = null;
    let activeFile = null;
    let cancelled = false;

    const cleanupPartial = () => {
      try {
        activeFile?.destroy?.();
      } catch {}
      unlinkQuietly(tmpPath);
    };

    const rejectOnce = (err) => {
      if (settled) return;
      settled = true;
      cleanupPartial();
      reject(err instanceof Error ? err : new Error(String(err)));
    };

    const resolveOnce = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    registerCancel?.(() => {
      cancelled = true;
      try {
        activeReq?.destroy?.(new Error('Download cancelled by user.'));
      } catch {}
      rejectOnce(new Error('Download cancelled by user.'));
    });

    const requestUrl = (currentUrl, remaining) => {
      if (cancelled || settled) return;
      try {
        const parsed = new URL(currentUrl);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          return rejectOnce(new Error(`Unsupported URL protocol: ${parsed.protocol}`));
        }
        const transport = parsed.protocol === 'http:' ? http : https;

        const req = transport.get(
          currentUrl,
          {
            headers: {
              'User-Agent': 'HyperDesk-Installer/1.0',
              Accept: '*/*'
            }
          },
          (res) => {
            if (cancelled || settled) {
              res.resume();
              return;
            }

            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
              if (remaining <= 0) {
                res.resume();
                return rejectOnce(new Error('Too many redirects while downloading VirtIO ISO.'));
              }
              let nextUrl;
              try {
                nextUrl = new URL(res.headers.location, currentUrl).toString();
              } catch (err) {
                res.resume();
                return rejectOnce(err);
              }
              res.resume();
              return requestUrl(nextUrl, remaining - 1);
            }

            if (res.statusCode !== 200) {
              res.resume();
              return rejectOnce(new Error(`VirtIO ISO download failed: HTTP ${res.statusCode}`));
            }

            const total = parseInt(res.headers['content-length'] || '0', 10);
            const totalMB = total > 0 ? Math.round((total / 1024 ** 2) * 10) / 10 : 0;
            if (total > 0) {
              appendLog(onLog, `Connected (${totalMB} MB). Streaming VirtIO drivers...`);
            } else {
              appendLog(onLog, 'Connected. Streaming VirtIO drivers...');
            }

            let received = 0;
            let lastLogPct = -1;
            let lastEmitMs = 0;
            const startedAt = Date.now();
            const file = fs.createWriteStream(tmpPath);
            activeFile = file;

            onProgress?.({
              percent: 0,
              downloadedMB: 0,
              totalMB,
              speedMBps: 0
            });

            res.on('data', (chunk) => {
              if (cancelled || settled) return;
              received += chunk.length;
              const now = Date.now();
              const elapsedSec = Math.max(0.2, (now - startedAt) / 1000);
              const speedMBps = Math.round(((received / 1024 ** 2) / elapsedSec) * 10) / 10;
              const downloadedMB = Math.round((received / 1024 ** 2) * 10) / 10;
              const pct = total > 0 ? Math.min(100, Math.round((received / total) * 100)) : 0;

              if (now - lastEmitMs >= 250 || pct === 100) {
                lastEmitMs = now;
                onProgress?.({
                  percent: pct,
                  downloadedMB,
                  totalMB,
                  speedMBps
                });
              }

              if (total > 0 && pct >= lastLogPct + 5) {
                lastLogPct = Math.floor(pct / 5) * 5;
                appendLog(
                  onLog,
                  `Downloading virtio-win.iso... ${lastLogPct}% (${downloadedMB} / ${totalMB} MB • ${speedMBps} MB/s)`
                );
              }
            });

            res.on('error', rejectOnce);
            file.on('error', rejectOnce);
            file.on('finish', () => {
              file.close(() => {
                if (cancelled || settled) return;
                try {
                  verifyDownloadedSize(tmpPath, minBytes);
                  fs.renameSync(tmpPath, destPath);
                  onProgress?.({ percent: 100, downloadedMB: totalMB, totalMB, speedMBps: 0 });
                  resolveOnce(destPath);
                } catch (err) {
                  rejectOnce(err);
                }
              });
            });

            res.pipe(file);
          }
        );

        activeReq = req;
        req.setTimeout(idleTimeoutMs, () => {
          req.destroy(new Error(`Download stalled for ${Math.round(idleTimeoutMs / 1000)}s.`));
        });
        req.on('error', rejectOnce);
      } catch (err) {
        rejectOnce(err);
      }
    };

    requestUrl(url, maxRedirects);
  });
}

function downloadViaCurlFallback(url, destPath, onProgress, onLog, options = {}) {
  const { minBytes = MIN_VIRTIO_ISO_BYTES, registerCancel } = options;

  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const tmpPath = `${destPath}.part`;
    unlinkQuietly(tmpPath);

    let cancelled = false;
    const child = spawn(
      '/usr/bin/curl',
      [
        '-fSL',
        '-L',
        '--http1.1',
        '--connect-timeout',
        '20',
        '--speed-time',
        '30',
        '--speed-limit',
        '1024',
        '--retry',
        '2',
        '--progress-bar',
        url,
        '-o',
        tmpPath
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    );

    registerCancel?.(() => {
      cancelled = true;
      try {
        child.kill('SIGTERM');
      } catch {}
    });

    let lastPct = -1;
    let errTail = '';
    child.stderr.on('data', (chunk) => {
      const str = chunk.toString();
      errTail = (errTail + str).slice(-1200);
      const matches = [...str.matchAll(/(\d{1,3}(?:\.\d+)?)%/g)];
      if (matches.length > 0) {
        const pct = Math.min(100, Math.round(parseFloat(matches[matches.length - 1][1])));
        if (pct !== lastPct) {
          lastPct = pct;
          onProgress?.({ percent: pct, downloadedMB: 0, totalMB: 0, speedMBps: 0 });
          if (pct % 10 === 0) {
            appendLog(onLog, `curl fallback progress: ${pct}%`);
          }
        }
      }
    });

    child.on('error', (err) => {
      unlinkQuietly(tmpPath);
      reject(err);
    });

    child.on('exit', (code) => {
      if (cancelled) {
        unlinkQuietly(tmpPath);
        return reject(new Error('Download cancelled by user.'));
      }
      if (code !== 0) {
        unlinkQuietly(tmpPath);
        return reject(
          new Error(`curl download failed (exit ${code}): ${errTail.trim().split('\n').pop() || 'network error'}`)
        );
      }
      try {
        verifyDownloadedSize(tmpPath, minBytes);
        fs.renameSync(tmpPath, destPath);
        onProgress?.({ percent: 100, downloadedMB: 0, totalMB: 0, speedMBps: 0 });
        resolve(destPath);
      } catch (err) {
        unlinkQuietly(tmpPath);
        reject(err);
      }
    });
  });
}

async function downloadFileWithProgress(url, destPath, onProgress, onLog, options = {}) {
  const opts = typeof options === 'number' ? { maxRedirects: options } : options;
  let userCancelled = false;

  const trackCancel = (fn) => {
    activeCancelFn = () => {
      userCancelled = true;
      fn?.();
    };
  };

  try {
    return await downloadViaNodeHttp(url, destPath, onProgress, onLog, {
      ...opts,
      registerCancel: trackCancel
    });
  } catch (err) {
    if (userCancelled) throw err;
    appendLog(onLog, `Direct HTTP download hit an issue (${err.message}). Retrying with curl HTTP/1.1 fallback...`);
    return await downloadViaCurlFallback(url, destPath, onProgress, onLog, {
      ...opts,
      registerCancel: trackCancel
    });
  } finally {
    activeCancelFn = null;
  }
}

async function downloadVirtioIso({
  targetPath = getAppSupportVirtioPath(),
  url = VIRTIO_DOWNLOAD_URL,
  onProgress,
  onLog,
  options
} = {}) {
  if (isInstalling && options?.allowConcurrent !== true) {
    throw new Error('A component download is already in progress.');
  }
  const ownLock = !isInstalling;
  if (ownLock) isInstalling = true;
  try {
    appendLog(onLog, `Downloading VirtIO Windows drivers to ${targetPath}...`);
    const saved = await downloadFileWithProgress(url, targetPath, onProgress, onLog, options);
    appendLog(onLog, 'virtio-win.iso downloaded and verified successfully.');
    return { path: saved, deps: checkDependencies() };
  } finally {
    if (ownLock) isInstalling = false;
  }
}

function installVirtioFromLocalFile(sourcePath, { targetPath = getAppSupportVirtioPath(), onLog } = {}) {
  if (!sourcePath || !fs.existsSync(sourcePath)) {
    throw new Error('Selected ISO file does not exist.');
  }
  const stat = fs.statSync(sourcePath);
  if (!stat.isFile()) {
    throw new Error('Selected path is not a file.');
  }
  if (stat.size < MIN_VIRTIO_ISO_BYTES) {
    throw new Error(
      `Selected file is too small (${Math.round(stat.size / 1024 ** 2)} MB) to be virtio-win.iso (~700-837 MB).`
    );
  }
  if (stat.size > MAX_VIRTIO_ISO_BYTES) {
    throw new Error(
      'Selected ISO is over 2 GB — that looks like a Windows installer ISO rather than virtio-win.iso.'
    );
  }

  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  if (path.resolve(sourcePath) !== path.resolve(targetPath)) {
    const tmpPath = `${targetPath}.part`;
    unlinkQuietly(tmpPath);
    try {
      fs.copyFileSync(sourcePath, tmpPath);
      fs.renameSync(tmpPath, targetPath);
    } catch (err) {
      unlinkQuietly(tmpPath);
      throw err;
    }
  }
  appendLog(onLog, `Imported local VirtIO drivers ISO into ${targetPath}.`);
  return { path: targetPath, deps: checkDependencies() };
}

function cancelDependencyInstall() {
  if (activeCancelFn) {
    activeCancelFn();
    return true;
  }
  return false;
}

async function installMissingDependencies({ onLog, onProgress, onLockNotice } = {}) {
  if (isInstalling) {
    throw new Error('A dependency installation is already in progress.');
  }
  isInstalling = true;
  try {
    const initial = checkDependencies();
    if (initial.allReady) {
      appendLog(onLog, 'All HyperDesk dependencies (QEMU, swtpm, UEFI firmware, VirtIO ISO) are ready.');
      return { ok: true, launchedTerminal: false, deps: initial };
    }

    const online = await checkInternetConnectivity();
    if (!online) {
      throw new Error(
        'No internet connection detected. Connect to Wi-Fi/Ethernet and retry (or select a local virtio-win.iso).'
      );
    }

    // 1. Download virtio-win.iso with live progress & curl fallback if missing
    if (!initial.virtioIso) {
      const targetVirtio = getAppSupportVirtioPath();
      appendLog(onLog, `Downloading VirtIO Windows drivers to ${targetVirtio}...`);
      await downloadFileWithProgress(VIRTIO_DOWNLOAD_URL, targetVirtio, onProgress, onLog);
      appendLog(onLog, 'virtio-win.iso downloaded successfully.');
    }

    // 2. Install QEMU & swtpm if any core virtualization binary or firmware is missing
    const needQemuOrSwtpm = !initial.qemu || !initial.qemuImg || !initial.swtpm || !initial.uefiFirmware;
    if (needQemuOrSwtpm) {
      if (initial.isIntel) {
        if (initial.port) {
          appendLog(onLog, 'Intel Mac + MacPorts detected — opening Terminal to run: sudo /opt/local/bin/port install qemu swtpm');
          const portCmd =
            '/opt/local/bin/port version >/dev/null 2>&1 && ' +
            'sudo /opt/local/bin/port install qemu swtpm && ' +
            'echo "HyperDesk dependencies ready! You can return to HyperDesk."';
          const osa = `tell application "Terminal"\nactivate\ndo script ${JSON.stringify(portCmd)}\nend tell`;
          await new Promise((resolve, reject) => {
            const t = spawn('/usr/bin/osascript', ['-e', osa], { stdio: 'pipe' });
            t.on('error', reject);
            t.on('exit', (code) =>
              code === 0
                ? resolve()
                : reject(
                    new Error(
                      `Could not open Terminal automatically (osascript ${code}). Use Copy Manual Command instead.`
                    )
                  )
            );
          });
          onLockNotice?.({
            locked: false,
            message:
              'Terminal opened for MacPorts installation. If MacPorts displays "Waiting for lock on .../.registry.lock", initial sync is running — wait 1–2 minutes or use the stale-lock recovery command.',
            recoveryCommand: MACPORTS_LOCK_RECOVERY_CMD
          });
          return { ok: true, launchedTerminal: true, manager: 'port', deps: checkDependencies() };
        }

        // Intel Mac without MacPorts installed: instruct user cleanly (do NOT run Homebrew script on Intel)
        const updated = checkDependencies();
        appendLog(
          onLog,
          'Intel Mac requires MacPorts (Homebrew 7.0 moved Intel to Tier 3).\n' +
            '1) Run: xcode-select --install\n' +
            '2) Install MacPorts .pkg from https://www.macports.org/install.php\n' +
            '3) Run: sudo /opt/local/bin/port install qemu swtpm'
        );
        return {
          ok: false,
          launchedTerminal: false,
          needsMacPortsInstall: true,
          deps: updated
        };
      }

      // Apple Silicon Mac: prefer Homebrew, fallback to MacPorts or Homebrew bootstrap Terminal
      if (initial.brew) {
        appendLog(onLog, `Running ${initial.brew} install qemu swtpm ...`);
        await new Promise((resolve, reject) => {
          const child = spawn(initial.brew, ['install', 'qemu', 'swtpm'], {
            env: {
              ...process.env,
              PATH: getEnrichedPath(),
              HOMEBREW_NO_AUTO_UPDATE: '0'
            },
            stdio: ['ignore', 'pipe', 'pipe']
          });
          activeCancelFn = () => {
            try {
              child.kill('SIGTERM');
            } catch {}
          };
          const handleOutput = (txt) => {
            const lockNotice = detectMacPortsLockNotice(txt);
            if (lockNotice) onLockNotice?.(lockNotice);
            onLog?.(txt);
          };
          child.stdout.on('data', (d) => handleOutput(d.toString()));
          child.stderr.on('data', (d) => handleOutput(d.toString()));
          child.on('error', reject);
          child.on('exit', (code) => {
            activeCancelFn = null;
            if (code === 0) resolve();
            else reject(new Error(`brew install exited with status ${code}`));
          });
        });
      } else if (initial.port) {
        appendLog(onLog, 'MacPorts detected — opening Terminal to run: sudo /opt/local/bin/port install qemu swtpm');
        const portCmd =
          'sudo /opt/local/bin/port install qemu swtpm && echo "HyperDesk dependencies ready! You can return to HyperDesk."';
        const osa = `tell application "Terminal"\nactivate\ndo script ${JSON.stringify(portCmd)}\nend tell`;
        await new Promise((resolve, reject) => {
          const t = spawn('/usr/bin/osascript', ['-e', osa], { stdio: 'pipe' });
          t.on('error', reject);
          t.on('exit', (code) =>
            code === 0
              ? resolve()
              : reject(new Error(`Could not open Terminal automatically (osascript ${code}). Use Copy Manual Command instead.`))
          );
        });
        return { ok: true, launchedTerminal: true, manager: 'port', deps: checkDependencies() };
      } else {
        appendLog(onLog, 'Homebrew not found on Apple Silicon — opening macOS Terminal to install Homebrew + qemu + swtpm...');
        const installCmd =
          '/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)" && ' +
          '(test -x /opt/homebrew/bin/brew && eval "$(/opt/homebrew/bin/brew shellenv)" || eval "$(/usr/local/bin/brew shellenv)") && ' +
          'brew install qemu swtpm && echo "HyperDesk dependencies ready! You can return to HyperDesk."';
        const osa = `tell application "Terminal"\nactivate\ndo script ${JSON.stringify(installCmd)}\nend tell`;
        await new Promise((resolve, reject) => {
          const t = spawn('/usr/bin/osascript', ['-e', osa], { stdio: 'pipe' });
          t.on('error', reject);
          t.on('exit', (code) =>
            code === 0
              ? resolve()
              : reject(new Error(`Could not open Terminal automatically (osascript ${code}). Use Copy Manual Command instead.`))
          );
        });
        return { ok: true, launchedTerminal: true, manager: 'brew', deps: checkDependencies() };
      }
    }

    const updated = checkDependencies();
    return { ok: updated.allReady, launchedTerminal: false, deps: updated };
  } finally {
    activeCancelFn = null;
    isInstalling = false;
  }
}

module.exports = {
  SEARCH_BIN_DIRS,
  EDK2_SHARE_DIRS,
  SMBD_CANDIDATES,
  VIRTIO_DOWNLOAD_URL,
  MIN_VIRTIO_ISO_BYTES,
  MAX_VIRTIO_ISO_BYTES,
  MACPORTS_LOCK_RECOVERY_CMD,
  getEnrichedPath,
  resolveBinary,
  resolveSmbdBinary,
  findEdk2FirmwarePaths,
  getAppSupportVirtioPath,
  resolveVirtioIsoPath,
  detectMacPortsLockNotice,
  buildManualInstallCommand,
  resolveDependenciesWithOverrides,
  checkDependencies,
  checkInternetConnectivity,
  downloadFileWithProgress,
  downloadVirtioIso,
  installVirtioFromLocalFile,
  cancelDependencyInstall,
  installMissingDependencies,
  getIsInstalling: () => isInstalling
};
