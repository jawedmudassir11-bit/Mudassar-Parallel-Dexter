const fs = require('fs');
const os = require('os');
const dns = require('dns');
const path = require('path');
const https = require('https');
const { spawn } = require('child_process');

const SEARCH_BIN_DIRS = [
  '/opt/homebrew/bin',
  '/usr/local/bin',
  '/opt/local/bin',
  '/opt/local/sbin',
  '/usr/bin',
  '/bin',
  '/usr/sbin',
  '/sbin'
];

const EDK2_SHARE_DIRS = [
  '/opt/homebrew/share/qemu',
  '/usr/local/share/qemu',
  '/opt/local/share/qemu'
];

const VIRTIO_DOWNLOAD_URL =
  'https://fedorapeople.org/groups/virt/virtio-win/direct-downloads/stable-virtio/virtio-win.iso';

function getEnrichedPath(basePath = process.env.PATH || '') {
  const existing = basePath.split(':').filter(Boolean);
  const combined = [...SEARCH_BIN_DIRS, ...existing];
  return Array.from(new Set(combined)).join(':');
}

function resolveBinary(name) {
  const dirs = Array.from(
    new Set([...SEARCH_BIN_DIRS, ...(process.env.PATH || '').split(':').filter(Boolean)])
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

function findFirstExisting(pathsList) {
  for (const p of pathsList) {
    if (!p) continue;
    try {
      if (fs.statSync(p).isFile()) return p;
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

  const x64Code = pick(['edk2-x86_64-code.fd', 'edk2-x86_64-secure-code.fd', 'OVMF_CODE.fd']);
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
  if (findFirstExisting([preferred])) return preferred;

  const appRoot = path.resolve(__dirname, '..', '..');
  const bundled = findFirstExisting([
    process.resourcesPath ? path.join(process.resourcesPath, 'drivers', 'virtio-win.iso') : null,
    path.join(appRoot, 'resources', 'drivers', 'virtio-win.iso')
  ]);
  return bundled || null;
}

function checkDependencies() {
  const arch = os.arch() === 'arm64' ? 'arm64' : 'x64';
  const brew = resolveBinary('brew');
  const port = resolveBinary('port');
  const qemuX64 = resolveBinary('qemu-system-x86_64');
  const qemuArm64 = resolveBinary('qemu-system-aarch64');
  const qemu = arch === 'arm64' ? qemuArm64 || qemuX64 : qemuX64 || qemuArm64;
  const qemuImg = resolveBinary('qemu-img');
  const swtpm = resolveBinary('swtpm');
  const fw = findEdk2FirmwarePaths();
  const uefiFirmware =
    arch === 'arm64'
      ? fw.arm64Ready
        ? fw.arm64Code
        : null
      : fw.x64Ready
      ? fw.x64Code
      : null;
  const virtioIso = resolveVirtioIsoPath();

  const allReady = Boolean(qemu && qemuImg && swtpm && uefiFirmware && virtioIso);

  return {
    arch,
    brew,
    port,
    packageManager: brew ? 'brew' : port ? 'port' : 'brew',
    qemu,
    qemuX64,
    qemuArm64,
    qemuImg,
    swtpm,
    uefiFirmware,
    uefiDetails: fw,
    virtioIso,
    virtioTargetPath: getAppSupportVirtioPath(),
    allReady
  };
}

async function checkInternetConnectivity() {
  try {
    await dns.promises.lookup('formulae.brew.sh');
    return true;
  } catch {
    try {
      await dns.promises.lookup('github.com');
      return true;
    } catch {
      return false;
    }
  }
}

function downloadFileWithProgress(url, destPath, onProgress, onLog, maxRedirects = 6) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const tmpPath = `${destPath}.part`;

    const requestUrl = (currentUrl, remaining) => {
      const req = https.get(
        currentUrl,
        { headers: { 'User-Agent': 'HyperDesk-Installer/1.0' } },
        (res) => {
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            if (remaining <= 0) {
              return reject(new Error('Too many redirects downloading VirtIO ISO'));
            }
            const nextUrl = new URL(res.headers.location, currentUrl).toString();
            res.resume();
            return requestUrl(nextUrl, remaining - 1);
          }

          if (res.statusCode !== 200) {
            res.resume();
            return reject(new Error(`VirtIO ISO download failed: HTTP ${res.statusCode}`));
          }

          const total = parseInt(res.headers['content-length'] || '0', 10);
          let received = 0;
          let lastPct = -1;
          const file = fs.createWriteStream(tmpPath);

          res.on('data', (chunk) => {
            received += chunk.length;
            if (total > 0) {
              const pct = Math.min(100, Math.round((received / total) * 100));
              if (pct !== lastPct) {
                lastPct = pct;
                onProgress?.({
                  percent: pct,
                  downloadedMB: Math.round((received / 1024 ** 2) * 10) / 10,
                  totalMB: Math.round((total / 1024 ** 2) * 10) / 10
                });
                if (pct % 10 === 0) {
                  onLog?.(`Downloading virtio-win.iso... ${pct}% (${Math.round(received / 1024 ** 2)} MB / ${Math.round(total / 1024 ** 2)} MB)`);
                }
              }
            }
          });

          res.pipe(file);
          file.on('finish', () => {
            file.close(() => {
              try {
                fs.renameSync(tmpPath, destPath);
                resolve(destPath);
              } catch (err) {
                reject(err);
              }
            });
          });
          file.on('error', (err) => {
            try {
              if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
            } catch {}
            reject(err);
          });
        }
      );
      req.on('error', reject);
    };

    requestUrl(url, maxRedirects);
  });
}

let isInstalling = false;

async function installMissingDependencies({ onLog, onProgress } = {}) {
  if (isInstalling) {
    throw new Error('A dependency installation is already in progress.');
  }
  isInstalling = true;
  try {
    const initial = checkDependencies();
    if (initial.allReady) {
      onLog?.('All HyperDesk dependencies (QEMU, swtpm, UEFI firmware, VirtIO ISO) are ready.');
      return { ok: true, launchedTerminal: false, deps: initial };
    }

    const online = await checkInternetConnectivity();
    if (!online) {
      throw new Error('No internet connection detected. Connect to Wi-Fi/Ethernet and retry.');
    }

    // 1. Download virtio-win.iso with live percentage progress if missing
    if (!initial.virtioIso) {
      const targetVirtio = getAppSupportVirtioPath();
      onLog?.(`Downloading VirtIO Windows drivers to ${targetVirtio}...`);
      await downloadFileWithProgress(VIRTIO_DOWNLOAD_URL, targetVirtio, onProgress, onLog);
      onLog?.('virtio-win.iso downloaded successfully.');
    }

    // 2. Install QEMU & swtpm if any core virtualization binary or firmware is missing
    const needQemuOrSwtpm = !initial.qemu || !initial.qemuImg || !initial.swtpm || !initial.uefiFirmware;
    if (needQemuOrSwtpm) {
      if (initial.brew) {
        onLog?.(`Running ${initial.brew} install qemu swtpm ...`);
        await new Promise((resolve, reject) => {
          const child = spawn(initial.brew, ['install', 'qemu', 'swtpm'], {
            env: {
              ...process.env,
              PATH: getEnrichedPath(),
              HOMEBREW_NO_AUTO_UPDATE: '0'
            },
            stdio: ['ignore', 'pipe', 'pipe']
          });
          child.stdout.on('data', (d) => onLog?.(d.toString()));
          child.stderr.on('data', (d) => onLog?.(d.toString()));
          child.on('error', reject);
          child.on('exit', (code) => {
            if (code === 0) resolve();
            else reject(new Error(`brew install exited with status ${code}`));
          });
        });
      } else {
        onLog?.('Homebrew not found — opening macOS Terminal to install Homebrew + qemu + swtpm...');
        const installCmd =
          '/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)" && ' +
          '(test -x /opt/homebrew/bin/brew && eval "$(/opt/homebrew/bin/brew shellenv)" || eval "$(/usr/local/bin/brew shellenv)") && ' +
          'brew install qemu swtpm && echo "HyperDesk dependencies ready! You can return to HyperDesk."';
        const osa = `tell application "Terminal"\nactivate\ndo script ${JSON.stringify(installCmd)}\nend tell`;
        await new Promise((resolve, reject) => {
          const t = spawn('/usr/bin/osascript', ['-e', osa], { stdio: 'pipe' });
          t.on('error', reject);
          t.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`osascript failed (${code})`))));
        });
        return { ok: true, launchedTerminal: true, deps: checkDependencies() };
      }
    }

    const updated = checkDependencies();
    return { ok: updated.allReady, launchedTerminal: false, deps: updated };
  } finally {
    isInstalling = false;
  }
}

module.exports = {
  SEARCH_BIN_DIRS,
  EDK2_SHARE_DIRS,
  VIRTIO_DOWNLOAD_URL,
  getEnrichedPath,
  resolveBinary,
  findEdk2FirmwarePaths,
  getAppSupportVirtioPath,
  resolveVirtioIsoPath,
  checkDependencies,
  checkInternetConnectivity,
  installMissingDependencies,
  getIsInstalling: () => isInstalling
};
