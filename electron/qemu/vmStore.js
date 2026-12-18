const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);

const APP_SUPPORT_DIR = path.join(os.homedir(), 'Library', 'Application Support', 'HyperDesk');
const LEGACY_APP_SUPPORT_DIR = path.join(
  os.homedir(),
  'Library',
  'Application Support',
  'Mudassir Parallels Desktop'
);
const VMS_JSON_PATH = path.join(APP_SUPPORT_DIR, 'vms.json');
const LEGACY_VMS_JSON_PATH = path.join(LEGACY_APP_SUPPORT_DIR, 'vms.json');
const VMS_DATA_ROOT = path.join(os.homedir(), 'MudassirParallelsVMs');
const LOGS_DIR = path.join(os.homedir(), 'Library', 'Logs', 'HyperDesk');

const PRESETS = {
  productivity: { label: 'Productivity', ramMB: 4096, cpuCores: 2, diskGB: 64 },
  coding: { label: 'Coding & Apps', ramMB: 8192, cpuCores: 4, diskGB: 80 },
  gaming: { label: 'Light Gaming', ramMB: 12288, cpuCores: 6, diskGB: 128 }
};

function ensureDirectories() {
  fs.mkdirSync(APP_SUPPORT_DIR, { recursive: true });
  fs.mkdirSync(VMS_DATA_ROOT, { recursive: true });
  fs.mkdirSync(LOGS_DIR, { recursive: true });
  // One-time seamless migration of existing VM list from Mudassir Parallels Desktop -> HyperDesk
  try {
    if (!fs.existsSync(VMS_JSON_PATH) && fs.existsSync(LEGACY_VMS_JSON_PATH)) {
      fs.copyFileSync(LEGACY_VMS_JSON_PATH, VMS_JSON_PATH);
    }
  } catch {
    // ignore migration fallback
  }
}

function getVmLogPath(vmName = 'HyperDesk-VM') {
  fs.mkdirSync(LOGS_DIR, { recursive: true });
  const safe = String(vmName || 'HyperDesk-VM')
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-');
  return path.join(LOGS_DIR, `${safe || 'HyperDesk-VM'}.log`);
}

function cleanupOrphanedSockets() {
  try {
    if (!fs.existsSync(VMS_DATA_ROOT)) return;
    for (const vmDir of fs.readdirSync(VMS_DATA_ROOT)) {
      const fullDir = path.join(VMS_DATA_ROOT, vmDir);
      try {
        if (!fs.statSync(fullDir).isDirectory()) continue;
        for (const sockName of ['tpm.sock', 'qmp.sock', 'tools.sock', 'qga.sock']) {
          const sockPath = path.join(fullDir, sockName);
          if (fs.existsSync(sockPath)) {
            fs.unlinkSync(sockPath);
          }
        }
      } catch {
        // ignore per-dir errors
      }
    }
  } catch {
    // ignore
  }
}

function defaultSharedFolders() {
  return [
    { id: 'desktop', name: 'Desktop', displayPath: '~/Desktop', hostPath: path.join(os.homedir(), 'Desktop'), enabled: true },
    { id: 'documents', name: 'Documents', displayPath: '~/Documents', hostPath: path.join(os.homedir(), 'Documents'), enabled: true },
    { id: 'downloads', name: 'Downloads', displayPath: '~/Downloads', hostPath: path.join(os.homedir(), 'Downloads'), enabled: true }
  ];
}

function loadStore() {
  ensureDirectories();
  try {
    if (!fs.existsSync(VMS_JSON_PATH)) {
      return { wizardCompleted: false, skippedVersion: '', vms: [] };
    }
    const raw = fs.readFileSync(VMS_JSON_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      wizardCompleted: Boolean(parsed.wizardCompleted),
      skippedVersion: typeof parsed.skippedVersion === 'string' ? parsed.skippedVersion : '',
      vms: Array.isArray(parsed.vms) ? parsed.vms : []
    };
  } catch {
    return { wizardCompleted: false, skippedVersion: '', vms: [] };
  }
}

function saveStore(data) {
  ensureDirectories();
  const safe = {
    wizardCompleted: Boolean(data.wizardCompleted),
    skippedVersion: typeof data.skippedVersion === 'string' ? data.skippedVersion : '',
    vms: Array.isArray(data.vms) ? data.vms : []
  };
  fs.writeFileSync(VMS_JSON_PATH, JSON.stringify(safe, null, 2), 'utf8');
  return safe;
}

function getVmPaths(vmId) {
  const dir = path.join(VMS_DATA_ROOT, vmId);
  return {
    dir,
    diskPath: path.join(dir, 'disk.qcow2'),
    ovmfVarsPath: path.join(dir, 'OVMF_VARS.fd'),
    ovmfVarsQcow2Path: path.join(dir, 'OVMF_VARS.qcow2'),
    tpmDir: path.join(dir, 'tpm'),
    tpmSock: path.join(dir, 'tpm.sock'),
    qmpSock: path.join(dir, 'qmp.sock'),
    toolsSock: path.join(dir, 'tools.sock'),
    gaSock: path.join(dir, 'qga.sock'),
    shareDir: path.join(dir, 'shared'),
    snapshotsMetaPath: path.join(dir, 'snapshots.json')
  };
}

function computeFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

function inspectIsoQuick(filePath) {
  const stat = fs.statSync(filePath);
  const base = path.basename(filePath).toLowerCase();
  let detectedArch = os.arch() === 'arm64' ? 'arm64' : 'x64';
  if (base.includes('arm64') || base.includes('aarch64')) detectedArch = 'arm64';
  if (base.includes('x64') || base.includes('amd64') || base.includes('x86_64')) detectedArch = 'x64';

  let detectedOs = 'windows11';
  if (base.includes('win10') || base.includes('windows10')) detectedOs = 'windows10';
  else if (base.includes('ubuntu') || base.includes('linux')) detectedOs = 'ubuntu';

  let isIso9660Valid = false;
  let expectedBytes = 0;
  try {
    const fd = fs.openSync(filePath, 'r');
    try {
      if (stat.size >= 0x8800) {
        const pvd = Buffer.alloc(2048);
        const bytesRead = fs.readSync(fd, pvd, 0, 2048, 0x8000);
        if (bytesRead >= 90 && pvd[0] === 0x01 && pvd.subarray(1, 6).toString('ascii') === 'CD001') {
          isIso9660Valid = true;
          const volumeSpaceBlocks = pvd.readUInt32LE(80);
          expectedBytes = volumeSpaceBlocks * 2048;
        }
      }
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    isIso9660Valid = false;
  }

  const isTruncated = Boolean(isIso9660Valid && expectedBytes > 0 && stat.size < expectedBytes);
  const sizeGB = Math.round((stat.size / 1024 ** 3) * 100) / 100;
  const expectedGB = Math.round((expectedBytes / 1024 ** 3) * 100) / 100;

  let warningMessage = '';
  if (!isIso9660Valid) {
    warningMessage = 'File is not a valid ISO-9660 disk image (header CD001 missing).';
  } else if (isTruncated) {
    warningMessage = `Incomplete ISO download: file is ${sizeGB} GB on disk, expected ${expectedGB} GB.`;
  } else if ((detectedOs === 'windows11' || detectedOs === 'windows10') && stat.size < 2.5 * 1024 ** 3) {
    warningMessage = `ISO is only ${sizeGB} GB — a complete Windows 10/11 ISO is normally 4.5–9.5 GB.`;
  }

  return {
    path: filePath,
    name: path.basename(filePath),
    sizeBytes: stat.size,
    sizeGB,
    expectedBytes,
    expectedGB,
    isIso9660Valid,
    isTruncated,
    warningMessage,
    detectedArch,
    detectedOs
  };
}

function inspectIsoFile(filePath) {
  return inspectIsoQuick(filePath);
}

function syncSharedFolderLinks(vm) {
  const paths = getVmPaths(vm.id);
  fs.mkdirSync(paths.shareDir, { recursive: true });
  // Remove stale symlinks safely
  for (const entry of fs.readdirSync(paths.shareDir)) {
    const p = path.join(paths.shareDir, entry);
    try {
      if (fs.lstatSync(p).isSymbolicLink()) fs.unlinkSync(p);
    } catch {
      // ignore
    }
  }
  const folders = Array.isArray(vm.sharedFolders) ? vm.sharedFolders : [];
  fs.mkdirSync(path.join(paths.shareDir, 'DroppedFiles'), { recursive: true });
  const usedNames = new Set(['DroppedFiles']);
  for (let idx = 0; idx < folders.length; idx++) {
    const f = folders[idx];
    if (f.enabled && f.hostPath && fs.existsSync(f.hostPath)) {
      let linkName = (f.name || `folder_${idx + 1}`).replace(/[/\\:]/g, '_');
      if (usedNames.has(linkName)) {
        linkName = `${linkName}_${idx + 1}`;
      }
      usedNames.add(linkName);
      const target = path.join(paths.shareDir, linkName);
      try {
        fs.symlinkSync(f.hostPath, target, 'dir');
      } catch {
        // ignore if already exists
      }
    }
  }
  return paths.shareDir;
}

async function ensureVmNvram(vm, engineInfo, qemuImgBin, forceReset = false) {
  const paths = getVmPaths(vm.id);
  fs.mkdirSync(paths.dir, { recursive: true });
  const archFw = engineInfo?.edk2ByArch?.[vm.arch] || {
    codePath: engineInfo?.edk2CodePath,
    varsPath: engineInfo?.edk2VarsPath
  };
  const templateVars = archFw?.varsPath;

  if (qemuImgBin && templateVars && fs.existsSync(templateVars)) {
    const srcForConversion =
      !forceReset && !fs.existsSync(paths.ovmfVarsQcow2Path) && fs.existsSync(paths.ovmfVarsPath)
        ? paths.ovmfVarsPath
        : templateVars;

    let needRecreate = forceReset || !fs.existsSync(paths.ovmfVarsQcow2Path);
    if (!needRecreate) {
      // Detect arch NVRAM size mismatch (e.g. x64 vs arm64 switched after creation)
      try {
        const expectedBytes = fs.statSync(templateVars).size;
        const { stdout } = await execFileAsync(qemuImgBin, ['info', '--output=json', paths.ovmfVarsQcow2Path]);
        const info = JSON.parse(stdout);
        if (info['virtual-size'] && expectedBytes && info['virtual-size'] !== expectedBytes) {
          needRecreate = true;
        }
      } catch {
        needRecreate = true;
      }
    }

    if (needRecreate) {
      const convertSrc =
        !forceReset && srcForConversion !== templateVars
          ? (() => {
              try {
                return fs.statSync(srcForConversion).size === fs.statSync(templateVars).size
                  ? srcForConversion
                  : templateVars;
              } catch {
                return templateVars;
              }
            })()
          : templateVars;
      await execFileAsync(qemuImgBin, ['convert', '-f', 'raw', '-O', 'qcow2', convertSrc, paths.ovmfVarsQcow2Path]);
    }
    return paths.ovmfVarsQcow2Path;
  }

  if ((forceReset || !fs.existsSync(paths.ovmfVarsPath)) && templateVars && fs.existsSync(templateVars)) {
    fs.copyFileSync(templateVars, paths.ovmfVarsPath);
  }
  return paths.ovmfVarsPath;
}

async function provisionVmStorage(vm, engineInfo, qemuImgBin, opts = {}) {
  const paths = getVmPaths(vm.id);
  fs.mkdirSync(paths.dir, { recursive: true });
  fs.mkdirSync(paths.tpmDir, { recursive: true });
  syncSharedFolderLinks(vm);

  const activeVarsPath = await ensureVmNvram(vm, engineInfo, qemuImgBin, Boolean(opts.forceFreshVars));

  if (!fs.existsSync(paths.diskPath)) {
    if (!qemuImgBin) {
      throw new Error('qemu-img is required to create disk.qcow2. Run Step 2 engine installation first.');
    }
    const diskGB = Number(vm.diskGB) || 80;
    // Always thin-provision expanding qcow2 (no preallocation)
    await execFileAsync(qemuImgBin, ['create', '-f', 'qcow2', paths.diskPath, `${diskGB}G`]);
  }

  return { ...paths, activeVarsPath };
}

function deleteVmStorage(vmId) {
  if (!vmId) return;
  const resolvedRoot = path.resolve(VMS_DATA_ROOT);
  const targetDir = path.resolve(path.join(resolvedRoot, path.basename(vmId)));
  if (targetDir.startsWith(resolvedRoot + path.sep) && fs.existsSync(targetDir)) {
    fs.rmSync(targetDir, { recursive: true, force: true });
  }
}

function readSnapshotMetadata(vmId) {
  const { snapshotsMetaPath } = getVmPaths(vmId);
  try {
    if (!fs.existsSync(snapshotsMetaPath)) return [];
    const data = JSON.parse(fs.readFileSync(snapshotsMetaPath, 'utf8'));
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function writeSnapshotMetadata(vmId, items) {
  const { snapshotsMetaPath } = getVmPaths(vmId);
  fs.mkdirSync(path.dirname(snapshotsMetaPath), { recursive: true });
  fs.writeFileSync(snapshotsMetaPath, JSON.stringify(items, null, 2), 'utf8');
  return items;
}

async function readQcow2SnapshotDeltas(diskPath, qemuImgBin) {
  const map = new Map();
  if (!qemuImgBin || !fs.existsSync(diskPath)) return map;
  try {
    const { stdout } = await execFileAsync(qemuImgBin, ['info', '--output=json', diskPath]);
    const parsed = JSON.parse(stdout);
    const list = Array.isArray(parsed.snapshots) ? parsed.snapshots : [];
    for (const snap of list) {
      if (snap.name) {
        map.set(snap.name, Number(snap['vm-state-size']) || 0);
      }
    }
  } catch {
    // ignore
  }
  return map;
}

async function inspectVmStorage(vm, qemuImgBin) {
  const paths = getVmPaths(vm.id);
  const virtualFallback = (Number(vm.diskGB) || 80) * 1024 ** 3;
  let actualBytes = 0;
  let virtualBytes = virtualFallback;
  let snapshotCount = 0;
  let snapshotsBytes = 0;
  let estimatedReclaimableBytes = 0;

  if (fs.existsSync(paths.diskPath)) {
    try {
      actualBytes = fs.statSync(paths.diskPath).size;
      if (qemuImgBin) {
        const { stdout } = await execFileAsync(qemuImgBin, ['info', '--output=json', paths.diskPath]);
        const info = JSON.parse(stdout);
        actualBytes = Number(info['actual-size']) || actualBytes;
        virtualBytes = Number(info['virtual-size']) || virtualBytes;
        const snaps = Array.isArray(info.snapshots) ? info.snapshots : [];
        snapshotCount = snaps.length;
        for (const s of snaps) {
          snapshotsBytes += Number(s['vm-state-size']) || 0;
        }
        const mapOut = await execFileAsync(qemuImgBin, ['map', '--output=json', paths.diskPath]).catch(() => null);
        if (mapOut?.stdout) {
          try {
            const segments = JSON.parse(mapOut.stdout);
            let allocatedDataBytes = 0;
            if (Array.isArray(segments)) {
              for (const seg of segments) {
                if (seg.data && !seg.zero) {
                  allocatedDataBytes += Number(seg.length) || 0;
                }
              }
            }
            if (allocatedDataBytes > 0) {
              estimatedReclaimableBytes = Math.max(0, actualBytes - allocatedDataBytes - snapshotsBytes);
            }
          } catch {
            // fallback estimate below
          }
        }
      }
      if (estimatedReclaimableBytes === 0 && actualBytes > 512 * 1024 * 1024) {
        // Conservative fragmentation estimate (~8%) if qemu-img map wasn't available
        estimatedReclaimableBytes = Math.round(actualBytes * 0.08);
      }
    } catch {
      // ignore info errors
    }
  }

  let isoSizeBytes = 0;
  if (vm.isoPath && fs.existsSync(vm.isoPath)) {
    try {
      isoSizeBytes = fs.statSync(vm.isoPath).size;
    } catch {
      isoSizeBytes = 0;
    }
  }

  return {
    vmId: vm.id,
    diskPath: paths.diskPath,
    actualBytes,
    virtualBytes,
    snapshotCount,
    snapshotsBytes,
    estimatedReclaimableBytes,
    isoPath: vm.isoPath || '',
    isoSizeBytes
  };
}

const MAX_VM_LOG_BYTES = 10 * 1024 * 1024; // 10 MB per-VM rolling log cap

function appendVmLogWithRotation(logPath, text, maxBytes = MAX_VM_LOG_BYTES) {
  if (!logPath || !text) return;
  try {
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    if (fs.existsSync(logPath)) {
      const st = fs.statSync(logPath);
      if (st.size + Buffer.byteLength(text, 'utf8') > maxBytes) {
        const rotatedPath = `${logPath}.1`;
        if (fs.existsSync(rotatedPath)) fs.rmSync(rotatedPath, { force: true });
        fs.renameSync(logPath, rotatedPath);
      }
    }
    fs.appendFileSync(logPath, text, 'utf8');
  } catch {
    // ignore log I/O failure
  }
}

module.exports = {
  APP_SUPPORT_DIR,
  VMS_JSON_PATH,
  VMS_DATA_ROOT,
  LOGS_DIR,
  MAX_VM_LOG_BYTES,
  PRESETS,
  defaultSharedFolders,
  getVmLogPath,
  appendVmLogWithRotation,
  cleanupOrphanedSockets,
  loadStore,
  saveStore,
  getVmPaths,
  computeFileSha256,
  inspectIsoQuick,
  inspectIsoFile,
  syncSharedFolderLinks,
  ensureVmNvram,
  provisionVmStorage,
  deleteVmStorage,
  readSnapshotMetadata,
  writeSnapshotMetadata,
  readQcow2SnapshotDeltas,
  inspectVmStorage
};
