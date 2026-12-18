const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, execFileSync } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);

const EXTENDED_BIN_DIRS = [
  '/opt/local/bin',
  '/opt/local/sbin',
  '/opt/homebrew/bin',
  '/opt/homebrew/sbin',
  '/usr/local/bin',
  '/usr/bin',
  '/bin'
];

const QEMU_SHARE_DIRS = [
  '/opt/local/share/qemu',
  '/opt/homebrew/share/qemu',
  '/usr/local/share/qemu',
  '/opt/homebrew/Cellar/qemu',
  '/opt/local/share/OVMF'
];

function getAugmentedPath(basePath = process.env.PATH || '') {
  const parts = basePath.split(':').filter(Boolean);
  for (const dir of EXTENDED_BIN_DIRS) {
    if (!parts.includes(dir)) parts.unshift(dir);
  }
  return parts.join(':');
}

function findBinary(name, extraDirs = []) {
  const dirs = [...extraDirs, ...EXTENDED_BIN_DIRS, ...(process.env.PATH || '').split(':').filter(Boolean)];
  const seen = new Set();
  for (const dir of dirs) {
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    const full = path.join(dir, name);
    try {
      fs.accessSync(full, fs.constants.X_OK);
      const stat = fs.statSync(full);
      if (stat.isFile()) return full;
    } catch {
      // continue searching
    }
  }
  return null;
}

function firstExistingFile(candidates, minBytes = 1) {
  for (const p of candidates) {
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

function findEdk2Firmware(arch = process.arch === 'arm64' ? 'arm64' : 'x64') {
  const shareDirs = [...QEMU_SHARE_DIRS];
  // Include Homebrew versioned Cellar share/qemu if present
  for (const cellar of ['/opt/homebrew/Cellar/qemu', '/usr/local/Cellar/qemu']) {
    try {
      if (fs.existsSync(cellar)) {
        for (const ver of fs.readdirSync(cellar)) {
          shareDirs.unshift(path.join(cellar, ver, 'share', 'qemu'));
        }
      }
    } catch {
      // ignore
    }
  }

  const codeNames =
    arch === 'arm64'
      ? ['edk2-aarch64-code.fd', 'QEMU_EFI.fd']
      : ['edk2-x86_64-code.fd', 'edk2-x86_64-secure-code.fd', 'OVMF_CODE.fd'];

  const varsNames =
    arch === 'arm64'
      ? ['edk2-arm-vars.fd', 'edk2-aarch64-vars.fd', 'QEMU_VARS.fd']
      : ['edk2-i386-vars.fd', 'edk2-x86_64-vars.fd', 'OVMF_VARS.fd'];

  let codePath = null;
  let varsPath = null;

  for (const dir of shareDirs) {
    if (!codePath) {
      codePath = firstExistingFile(codeNames.map((n) => path.join(dir, n)));
    }
    if (!varsPath) {
      varsPath = firstExistingFile(varsNames.map((n) => path.join(dir, n)));
    }
    if (codePath && varsPath) break;
  }

  return { codePath, varsPath };
}

function resolveResourcePaths(customRoots = []) {
  const appRoot = path.resolve(__dirname, '..', '..');
  const appSupportRoot = path.join(os.homedir(), 'Library', 'Application Support', 'HyperDesk');
  const legacySupportRoot = path.join(
    os.homedir(),
    'Library',
    'Application Support',
    'Mudassir Parallels Desktop'
  );
  const roots = [
    ...customRoots,
    appSupportRoot,
    process.resourcesPath || '',
    path.join(appRoot, 'resources'),
    legacySupportRoot,
    appRoot
  ].filter(Boolean);

  const virtioCandidates = [];
  const toolsCandidates = [];
  const unattendCandidates = [];

  for (const r of roots) {
    virtioCandidates.push(
      path.join(r, 'drivers', 'virtio-win.iso'),
      path.join(r, 'resources', 'drivers', 'virtio-win.iso'),
      path.join(r, 'virtio-win.iso')
    );
    toolsCandidates.push(
      path.join(r, 'MudassirTools.iso'),
      path.join(r, 'resources', 'MudassirTools.iso')
    );
    unattendCandidates.push(
      path.join(r, 'Win11Unattend.iso'),
      path.join(r, 'resources', 'Win11Unattend.iso')
    );
  }

  return {
    virtioIso: firstExistingFile(virtioCandidates, 50 * 1024 * 1024),
    toolsIso: firstExistingFile(toolsCandidates),
    unattendIso: firstExistingFile(unattendCandidates)
  };
}

function getFreeDiskBytes(targetPath = os.homedir()) {
  try {
    const out = execFileSync('/bin/df', ['-k', targetPath], { encoding: 'utf8' });
    const lines = out.trim().split('\n');
    const cols = lines[lines.length - 1].trim().split(/\s+/);
    const availKB = parseInt(cols[3], 10);
    return Number.isFinite(availKB) ? availKB * 1024 : 0;
  } catch {
    return 0;
  }
}

function checkFreeDiskSpace(targetPath = os.homedir(), minGB = 10) {
  const freeBytes = getFreeDiskBytes(targetPath);
  const freeGB = Math.round((freeBytes / 1024 ** 3) * 10) / 10;
  const isLow = freeBytes > 0 && freeBytes < minGB * 1024 ** 3;
  return {
    freeBytes,
    freeGB,
    minGB,
    isLow,
    warningMessage: isLow
      ? `Low macOS disk space: only ${freeGB} GB free (recommended >= ${minGB} GB so .qcow2 never corrupts mid-write).`
      : ''
  };
}

function calculateAutoResources(totalMemBytes = os.totalmem(), cpuCount = os.cpus().length) {
  const totalGB = Math.max(4, Math.round(totalMemBytes / 1024 ** 3));
  const halfGB = Math.floor(totalGB * 0.5);
  const ramGB = Math.max(4, Math.min(16, halfGB));
  return {
    ramMB: ramGB * 1024,
    cpuCores: Math.max(2, (Number(cpuCount) || 4) - 2)
  };
}

function checkHvfSupport() {
  try {
    const out = execFileSync('/usr/sbin/sysctl', ['-n', 'kern.hv_support'], { encoding: 'utf8' }).trim();
    return out === '1';
  } catch {
    return false;
  }
}

function getMacOsVersion() {
  try {
    return execFileSync('/usr/bin/sw_vers', ['-productVersion'], { encoding: 'utf8' }).trim();
  } catch {
    return os.release();
  }
}

function checkSystemRequirements() {
  const arch = os.arch();
  const totalMemBytes = os.totalmem();
  const cpuCount = os.cpus().length;
  const freeDiskBytes = getFreeDiskBytes(os.homedir());
  const lowDisk = checkFreeDiskSpace(os.homedir(), 10);
  const autoBalanced = calculateAutoResources(totalMemBytes, cpuCount);
  const hvfSupported = checkHvfSupport();
  const macOsVersion = getMacOsVersion();

  return {
    arch,
    isIntel: arch === 'x64',
    isAppleSilicon: arch === 'arm64',
    macOsVersion,
    cpuCount,
    totalMemBytes,
    totalMemGB: Math.round((totalMemBytes / 1024 ** 3) * 10) / 10,
    freeDiskBytes,
    freeDiskGB: Math.round((freeDiskBytes / 1024 ** 3) * 10) / 10,
    lowDisk,
    autoBalanced,
    hvfSupported,
    packageManager: arch === 'x64' ? 'MacPorts' : 'Homebrew',
    recommendedInstallCmd:
      arch === 'x64' ? 'sudo port install qemu swtpm go' : 'brew install qemu swtpm go'
  };
}

function checkEngineDependencies(customRoots = [], targetArch = null) {
  const hostArch = os.arch() === 'arm64' ? 'arm64' : 'x64';
  const qemuX64 = findBinary('qemu-system-x86_64');
  const qemuArm64 = findBinary('qemu-system-aarch64');
  const qemuImg = findBinary('qemu-img');
  const swtpm = findBinary('swtpm');
  const goBin = findBinary('go');
  const smbdBin = findBinary('smbd', ['/opt/local/sbin', '/opt/homebrew/sbin', '/usr/local/sbin']);
  const hvfSupported = checkHvfSupport();
  const edk2ByArch = {
    x64: findEdk2Firmware('x64'),
    arm64: findEdk2Firmware('arm64')
  };
  const desiredArch = targetArch === 'arm64' || targetArch === 'x64' ? targetArch : hostArch;
  const edk2 = edk2ByArch[desiredArch];
  const res = resolveResourcePaths(customRoots);

  const primaryQemu = hostArch === 'arm64' ? qemuArm64 || qemuX64 : qemuX64 || qemuArm64;

  return {
    hostArch,
    hvfSupported,
    qemuX64,
    qemuArm64,
    primaryQemu,
    qemuImg,
    swtpm,
    goBin,
    smbdBin,
    edk2ByArch,
    edk2CodePath: edk2.codePath,
    edk2VarsPath: edk2.varsPath,
    virtioIsoPath: res.virtioIso,
    toolsIsoPath: res.toolsIso,
    unattendIsoPath: res.unattendIso,
    checks: {
      appleHvf: Boolean(hvfSupported),
      qemuAndTpm: Boolean(primaryQemu && qemuImg && swtpm && edk2.codePath),
      virtioDrivers: Boolean(res.virtioIso),
      toolsIso: Boolean(res.toolsIso)
    }
  };
}

function buildSwtpmArgs(tpmDir, tpmSock) {
  return [
    'socket',
    '--tpmstate',
    `dir=${tpmDir}`,
    '--ctrl',
    `type=unixio,path=${tpmSock}`,
    '--tpm2'
  ];
}

function shouldAttachTpmDevice(vm, opts = {}) {
  if (vm.tpmEnabled === false || !opts.tpmSock) return false;
  const hostArch = opts.hostArch || (os.arch() === 'arm64' ? 'arm64' : 'x64');
  const guestArch = vm.arch || hostArch;
  const canUseHvf = Boolean(opts.hvfSupported !== false && hostArch === guestArch);
  // Intel macOS HVF + QEMU tpm-tis/tpm-crb freezes at OVMF TPM2PP (0xFED45000);
  // bypass via LabConfig Win11Unattend.iso unless forceIntelTpm is set.
  if (canUseHvf && hostArch === 'x64' && !opts.forceIntelTpm) {
    return false;
  }
  return true;
}

function buildQemuArgs(vm, opts = {}) {
  const hostArch = opts.hostArch || (os.arch() === 'arm64' ? 'arm64' : 'x64');
  const guestArch = vm.arch || hostArch;
  const isArm = guestArch === 'arm64';
  const canUseHvf = Boolean(opts.hvfSupported !== false && hostArch === guestArch);
  const useTpm = shouldAttachTpmDevice(vm, { ...opts, hostArch });

  const binary = opts.qemuBinary || (isArm ? 'qemu-system-aarch64' : 'qemu-system-x86_64');
  const args = [];

  // 1. Acceleration & CPU (with Hyper-V enlightenments on Intel x64 HVF)
  if (canUseHvf) {
    const cpuSpec = isArm ? 'host' : 'host,hv_relaxed,hv_spinlocks=0x1fff,hv_vapic,hv_time';
    args.push('-accel', 'hvf', '-cpu', cpuSpec);
  } else {
    args.push('-accel', 'tcg', '-cpu', isArm ? 'cortex-a72' : 'qemu64');
  }

  // 2. Machine, RAM, CPU cores, & Memory Ballooning
  const autoRes = vm.autoBalance ? calculateAutoResources() : null;
  const ramMB = autoRes ? autoRes.ramMB : Number(vm.ramMB) || 8192;
  const cpuCores = autoRes ? autoRes.cpuCores : Number(vm.cpuCores) || 4;
  args.push('-machine', isArm ? 'virt,highmem=on' : 'q35');
  args.push('-m', String(ramMB));
  args.push('-smp', String(cpuCores));
  args.push('-name', vm.name || 'HyperDesk VM');
  args.push('-device', 'virtio-balloon');

  // 3. UEFI Firmware (EDK2 Code + per-VM writable OVMF_VARS.qcow2/fd)
  if (vm.uefiEnabled !== false && opts.edk2CodePath) {
    args.push('-drive', `if=pflash,format=raw,readonly=on,file=${opts.edk2CodePath}`);
    if (opts.ovmfVarsPath) {
      const varsFmt = String(opts.ovmfVarsPath).endsWith('.qcow2') ? 'qcow2' : 'raw';
      args.push('-drive', `if=pflash,format=${varsFmt},file=${opts.ovmfVarsPath}`);
    }
  }

  // 4. TPM 2.0 via external swtpm socket (enabled on Apple Silicon / TCG / explicit override)
  if (useTpm) {
    args.push('-chardev', `socket,id=chrtpm,path=${opts.tpmSock}`);
    args.push('-tpmdev', 'emulator,id=tpm0,chardev=chrtpm');
    args.push('-device', `${isArm ? 'tpm-tis-device' : 'tpm-tis'},tpmdev=tpm0`);
  }

  // 5. Native macOS CoreAudio + xHCI USB keyboard & tablet (no duplicate xhci bus if USB host passthrough enabled)
  if (opts.audioEnabled !== false) {
    args.push('-audiodev', 'coreaudio,id=snd0');
    args.push('-device', 'ich9-intel-hda');
    args.push('-device', 'hda-output,audiodev=snd0');
  }
  args.push('-device', 'qemu-xhci,id=xhci', '-device', 'usb-kbd', '-device', 'usb-tablet');

  if (Array.isArray(vm.usbDevices) && vm.usbDevices.length > 0) {
    for (const dev of vm.usbDevices) {
      if (dev.enabled && dev.vendorId && dev.productId) {
        args.push(
          '-device',
          `usb-host,bus=xhci.0,vendorid=${dev.vendorId},productid=${dev.productId}`
        );
      }
    }
  }

  // 6. Display & Local VNC framebuffer for embedded Electron canvas
  const vncDisplay = Number.isInteger(opts.vncDisplay) ? opts.vncDisplay : 1;
  if (isArm) {
    args.push('-device', 'ramfb');
    args.push('-device', 'virtio-gpu-pci');
  } else {
    args.push('-device', 'VGA,vgamem_mb=64');
  }
  args.push('-boot', 'menu=on');
  args.push('-display', 'none');
  args.push('-vnc', `127.0.0.1:${vncDisplay},share=force-shared`);

  // 7. Primary .qcow2 virtual disk (VirtIO-SCSI + iothread + UNMAP/TRIM)
  let hasScsi0 = false;
  if (opts.diskPath) {
    if (vm.legacyIdeDisk && !isArm) {
      args.push('-drive', `id=hd0,if=none,format=qcow2,discard=unmap,detect-zeroes=unmap,file=${opts.diskPath}`);
      args.push('-device', 'ide-hd,id=hd0_dev,drive=hd0,bus=ide.0,bootindex=2');
    } else {
      hasScsi0 = true;
      args.push('-object', 'iothread,id=io1');
      args.push('-device', 'virtio-scsi-pci,id=scsi0,iothread=io1');
      args.push('-drive', `id=hd0,if=none,format=qcow2,discard=unmap,detect-zeroes=unmap,file=${opts.diskPath}`);
      args.push('-device', 'scsi-hd,id=hd0_dev,drive=hd0,bus=scsi0.0,bootindex=2');
    }
  }

  // 8. ISO Media (Windows 11 ISO bootindex=1, VirtIO Drivers / HyperDesk Tools / Unattend with NO bootindex)
  const attachCd = (isoPath, driveId, devId, busIdx, boot) => {
    if (!isoPath) return;
    if (isArm) {
      args.push('-drive', `id=${driveId},if=none,format=raw,media=cdrom,readonly=on,file=${isoPath}`);
      args.push('-device', `scsi-cd,id=${devId},drive=${driveId},bus=scsi0.0,scsi-id=${busIdx}${boot ? ',bootindex=1' : ''}`);
    } else {
      args.push('-drive', `id=${driveId},if=none,format=raw,media=cdrom,readonly=on,file=${isoPath}`);
      args.push('-device', `ide-cd,id=${devId},drive=${driveId},bus=ide.${busIdx}${boot ? ',bootindex=1' : ''}`);
    }
  };

  const attachMainCd = Boolean(vm.isoPath && !vm.isoEjected);
  const attachVirtioCd = Boolean(!vm.cleanIsoBoot && opts.virtioIsoPath && vm.mountVirtio !== false);
  const attachToolsCd = Boolean(!vm.cleanIsoBoot && opts.toolsIsoPath && vm.mountTools && opts.toolsIsoPath !== vm.isoPath);
  const attachUnattendCd = Boolean(!useTpm && vm.osType === 'windows11' && vm.isoPath && !vm.isoEjected && opts.unattendIsoPath);

  if (isArm && !hasScsi0 && (attachMainCd || attachVirtioCd || attachToolsCd || attachUnattendCd)) {
    args.push('-device', 'virtio-scsi-pci,id=scsi0');
  }
  if (attachMainCd) {
    attachCd(vm.isoPath, 'winiso', 'cd0_dev', 1, true);
  }
  if (attachVirtioCd) {
    attachCd(opts.virtioIsoPath, 'cd1', 'cd1_dev', 2, false);
  }
  if (attachToolsCd) {
    attachCd(opts.toolsIsoPath, 'cd2', 'cd2_dev', 3, false);
  }
  if (attachUnattendCd) {
    attachCd(opts.unattendIsoPath, 'cd3', 'cd3_dev', 4, false);
  }

  // 9. Networking & Optional User-mode SMB Shared Folders (romfile= skips slow PXE timeout)
  let netdevArg = 'user,id=net0';
  if (opts.smbShareDir) {
    netdevArg += `,smb=${opts.smbShareDir}`;
  }
  args.push('-netdev', netdevArg);
  args.push('-device', 'virtio-net-pci,netdev=net0,romfile=');

  // 10. QMP Control Socket
  if (opts.qmpSock) {
    args.push('-qmp', `unix:${opts.qmpSock},server=on,wait=off`);
  }

  // 11. Mudassir Tools VirtIO Serial Pipe
  if (opts.toolsSock) {
    args.push('-chardev', `socket,path=${opts.toolsSock},server=on,wait=off,id=mtools0`);
    args.push('-device', 'virtio-serial');
    args.push('-device', 'virtserialport,chardev=mtools0,name=com.mudassir.tools.0');
  }

  return { binary, args };
}

function buildSnapshotCommands(diskPath, action, snapshotName) {
  switch (action) {
    case 'list':
      return ['snapshot', '-l', diskPath];
    case 'create':
      if (!snapshotName) throw new Error('snapshotName required for create');
      return ['snapshot', '-c', snapshotName, diskPath];
    case 'apply':
    case 'restore':
      if (!snapshotName) throw new Error('snapshotName required for restore');
      return ['snapshot', '-a', snapshotName, diskPath];
    case 'delete':
      if (!snapshotName) throw new Error('snapshotName required for delete');
      return ['snapshot', '-d', snapshotName, diskPath];
    default:
      throw new Error(`Unsupported snapshot action: ${action}`);
  }
}

function buildCompactDiskCommands(diskPath, compactPath) {
  if (!diskPath || !compactPath) throw new Error('diskPath and compactPath are required');
  return {
    convertArgs: ['convert', '-O', 'qcow2', diskPath, compactPath],
    checkArgs: ['check', compactPath]
  };
}

async function compactQcow2Disk(diskPath, qemuImgBin) {
  if (!qemuImgBin) throw new Error('qemu-img binary is required to compact disk');
  if (!fs.existsSync(diskPath)) throw new Error('Virtual disk does not exist yet');

  const compactPath = `${diskPath}.compact.qcow2`;
  const beforeBytes = fs.statSync(diskPath).size;
  const { convertArgs, checkArgs } = buildCompactDiskCommands(diskPath, compactPath);

  try {
    if (fs.existsSync(compactPath)) fs.unlinkSync(compactPath);
    await execFileAsync(qemuImgBin, convertArgs);
    await execFileAsync(qemuImgBin, checkArgs);
    const afterBytes = fs.statSync(compactPath).size;
    fs.renameSync(compactPath, diskPath);
    const reclaimedBytes = Math.max(0, beforeBytes - afterBytes);
    return {
      beforeBytes,
      afterBytes,
      reclaimedBytes,
      beforeMB: Math.round((beforeBytes / 1024 ** 2) * 10) / 10,
      afterMB: Math.round((afterBytes / 1024 ** 2) * 10) / 10,
      reclaimedMB: Math.round((reclaimedBytes / 1024 ** 2) * 10) / 10,
      reclaimedGB: Math.round((reclaimedBytes / 1024 ** 3) * 100) / 100
    };
  } finally {
    try {
      if (fs.existsSync(compactPath)) fs.unlinkSync(compactPath);
    } catch {
      // ignore cleanup error
    }
  }
}

module.exports = {
  getAugmentedPath,
  findBinary,
  findEdk2Firmware,
  resolveResourcePaths,
  getFreeDiskBytes,
  checkFreeDiskSpace,
  calculateAutoResources,
  checkHvfSupport,
  checkSystemRequirements,
  checkEngineDependencies,
  buildSwtpmArgs,
  shouldAttachTpmDevice,
  buildQemuArgs,
  buildSnapshotCommands,
  buildCompactDiskCommands,
  compactQcow2Disk
};
