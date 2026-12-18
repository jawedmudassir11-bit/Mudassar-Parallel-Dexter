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
  '/usr/local/sbin',
  '/usr/bin',
  '/bin'
];

const QEMU_SHARE_DIRS = [
  '/opt/local/share/qemu',
  '/opt/homebrew/share/qemu',
  '/usr/local/share/qemu',
  '/opt/local/share/OVMF'
];

const SMBD_CANDIDATES = ['/opt/local/sbin/smbd', '/opt/homebrew/sbin/smbd', '/usr/local/sbin/smbd'];

const RESOURCE_PROFILES = {
  balanced: {
    id: 'balanced',
    label: 'Balanced (Automatic)',
    description: '~50% host RAM, reserves >= 2 physical cores for macOS'
  },
  battery: {
    id: 'battery',
    label: 'Productivity / Battery Saver',
    description: 'Lower CPU/RAM footprint for long battery life'
  },
  performance: {
    id: 'performance',
    label: 'High Performance (Games & 3D)',
    description: 'Maximum safe RAM and physical vCPU headroom'
  },
  manual: {
    id: 'manual',
    label: 'Manual Override',
    description: 'Custom RAM and CPU core sliders'
  }
};

const capabilityCache = new Map();
let cachedPhysicalCpuCount = null;

function getAugmentedPath(basePath = process.env.PATH || '') {
  const parts = basePath.split(':').filter(Boolean);
  for (const dir of [...EXTENDED_BIN_DIRS].reverse()) {
    if (!parts.includes(dir)) parts.unshift(dir);
  }
  return parts.join(':');
}

function getPhysicalCpuCount() {
  if (cachedPhysicalCpuCount && Number.isFinite(cachedPhysicalCpuCount)) {
    return cachedPhysicalCpuCount;
  }
  try {
    const out = execFileSync('/usr/sbin/sysctl', ['-n', 'hw.physicalcpu'], { encoding: 'utf8' }).trim();
    const parsed = parseInt(out, 10);
    if (Number.isFinite(parsed) && parsed >= 1) {
      cachedPhysicalCpuCount = parsed;
      return parsed;
    }
  } catch {
    // fallback below
  }
  const logical = os.cpus().length || 4;
  cachedPhysicalCpuCount = logical >= 8 ? Math.max(2, Math.floor(logical / 2)) : logical;
  return cachedPhysicalCpuCount;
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

function findSmbdBinary(candidates = SMBD_CANDIDATES) {
  for (const p of candidates) {
    if (!p) continue;
    try {
      fs.accessSync(p, fs.constants.X_OK);
      const stat = fs.statSync(p);
      if (stat.isFile()) return p;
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

function isReadableRegularFile(filePath, minBytes = 4096) {
  if (!filePath) return { ok: false, error: 'Firmware path missing' };
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) {
      return { ok: false, error: `${filePath} is not a regular file` };
    }
    if (stat.size < minBytes) {
      return {
        ok: false,
        error: `${filePath} is too small (${stat.size} bytes) or compressed — reinstall QEMU firmware`
      };
    }
    const fd = fs.openSync(filePath, 'r');
    try {
      const probe = Buffer.alloc(16);
      const n = fs.readSync(fd, probe, 0, 16, 0);
      if (n <= 0) {
        return { ok: false, error: `${filePath} could not be read (0 bytes)` };
      }
    } finally {
      fs.closeSync(fd);
    }
    return { ok: true, sizeBytes: stat.size };
  } catch (err) {
    return { ok: false, error: `Unreadable firmware file ${filePath}: ${err.message}` };
  }
}

function collectQemuShareDirs(customShareDirs) {
  if (Array.isArray(customShareDirs) && customShareDirs.length > 0) {
    return [...customShareDirs];
  }
  const shareDirs = [...QEMU_SHARE_DIRS];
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
  return Array.from(new Set(shareDirs));
}

function findEdk2FirmwareFromJson(shareDirs, arch) {
  const wantedArch = arch === 'arm64' ? 'aarch64' : 'x86_64';
  for (const shareDir of shareDirs) {
    const fwDir = path.join(shareDir, 'firmware');
    try {
      if (!fs.existsSync(fwDir) || !fs.statSync(fwDir).isDirectory()) continue;
      const files = fs
        .readdirSync(fwDir)
        .filter((f) => f.endsWith('.json'))
        .sort();
      for (const file of files) {
        if (file.toLowerCase().includes('secure')) continue;
        try {
          const parsed = JSON.parse(fs.readFileSync(path.join(fwDir, file), 'utf8'));
          if (!Array.isArray(parsed['interface-types']) || !parsed['interface-types'].includes('uefi')) {
            continue;
          }
          const features = Array.isArray(parsed.features) ? parsed.features : [];
          if (features.includes('requires-smm') || features.includes('secure-boot')) {
            continue;
          }
          const targets = Array.isArray(parsed.targets) ? parsed.targets : [];
          if (!targets.some((t) => t.architecture === wantedArch)) continue;

          const codePath = parsed?.mapping?.executable?.filename;
          const varsPath = parsed?.mapping?.['nvram-template']?.filename;
          if (!codePath || !varsPath) continue;
          const codeCheck = isReadableRegularFile(codePath);
          const varsCheck = isReadableRegularFile(varsPath);
          if (codeCheck.ok && varsCheck.ok) {
            return { codePath, varsPath, source: path.join(fwDir, file), error: null };
          }
        } catch {
          // try next descriptor
        }
      }
    } catch {
      // continue scanning other share dirs
    }
  }
  return null;
}

function findEdk2Firmware(arch = process.arch === 'arm64' ? 'arm64' : 'x64', customShareDirs = null) {
  const shareDirs = collectQemuShareDirs(customShareDirs);

  // 1. Prefer QEMU firmware JSON descriptors when available (avoids Secure Boot key mismatch)
  const fromJson = findEdk2FirmwareFromJson(shareDirs, arch);
  if (fromJson) return fromJson;

  // 2. Fallback to well-known non-Secure-Boot EDK II pairs
  const codeNames =
    arch === 'arm64'
      ? ['edk2-aarch64-code.fd', 'QEMU_EFI.fd']
      : ['edk2-x86_64-code.fd', 'OVMF_CODE.fd'];

  const varsNames =
    arch === 'arm64'
      ? ['edk2-arm-vars.fd', 'edk2-aarch64-vars.fd', 'QEMU_VARS.fd']
      : ['edk2-i386-vars.fd', 'edk2-x86_64-vars.fd', 'OVMF_VARS.fd'];

  let codePath = null;
  let varsPath = null;
  let error = null;

  for (const dir of shareDirs) {
    if (!codePath) {
      const candidate = firstExistingFile(codeNames.map((n) => path.join(dir, n)));
      if (candidate) {
        const chk = isReadableRegularFile(candidate);
        if (chk.ok) codePath = candidate;
        else error = chk.error;
      }
    }
    if (!varsPath) {
      const candidate = firstExistingFile(varsNames.map((n) => path.join(dir, n)));
      if (candidate) {
        const chk = isReadableRegularFile(candidate);
        if (chk.ok) varsPath = candidate;
        else error = chk.error;
      }
    }
    if (codePath && varsPath) break;
  }

  if ((!codePath || !varsPath) && !error) {
    error = `EDK II UEFI firmware pair not found for ${arch} in ${shareDirs.join(', ')}`;
  }

  return { codePath, varsPath, source: codePath && varsPath ? 'fallback-scan' : null, error };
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
    const checkPath = fs.existsSync(targetPath) ? targetPath : path.dirname(targetPath);
    const out = execFileSync('/bin/df', ['-k', fs.existsSync(checkPath) ? checkPath : os.homedir()], {
      encoding: 'utf8'
    });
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

function calculateAutoResources(
  totalMemBytes = os.totalmem(),
  physicalCores = getPhysicalCpuCount(),
  profile = 'balanced'
) {
  const totalGB = Math.max(4, Math.round(totalMemBytes / 1024 ** 3));
  const phys = Math.max(1, Number(physicalCores) || 4);

  if (profile === 'battery') {
    const ramGB = Math.max(4, Math.min(8, Math.floor(totalGB * 0.35)));
    const cpuCores = Math.max(2, Math.min(4, Math.floor(phys / 2) || 2));
    return { ramMB: ramGB * 1024, cpuCores };
  }

  if (profile === 'performance') {
    const ramGB = Math.max(4, Math.min(24, Math.floor(totalGB * 0.65)));
    const cpuCores = Math.max(2, phys > 2 ? phys - 1 : phys);
    return { ramMB: ramGB * 1024, cpuCores };
  }

  // Default Balanced (Automatic): ~50% host RAM (4-16 GB), reserve >= 2 physical cores for macOS
  const halfGB = Math.floor(totalGB * 0.5);
  const ramGB = Math.max(4, Math.min(16, halfGB));
  const headroom = phys >= 4 ? 2 : 1;
  return {
    ramMB: ramGB * 1024,
    cpuCores: Math.max(2, phys - headroom)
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
  const physicalCpuCount = getPhysicalCpuCount();
  const logicalCpuCount = os.cpus().length;
  const freeDiskBytes = getFreeDiskBytes(os.homedir());
  const lowDisk = checkFreeDiskSpace(os.homedir(), 10);
  const autoBalanced = calculateAutoResources(totalMemBytes, physicalCpuCount, 'balanced');
  const hvfSupported = checkHvfSupport();
  const macOsVersion = getMacOsVersion();

  return {
    arch,
    isIntel: arch === 'x64',
    isAppleSilicon: arch === 'arm64',
    macOsVersion,
    cpuCount: physicalCpuCount,
    physicalCpuCount,
    logicalCpuCount,
    totalMemBytes,
    totalMemGB: Math.round((totalMemBytes / 1024 ** 3) * 10) / 10,
    freeDiskBytes,
    freeDiskGB: Math.round((freeDiskBytes / 1024 ** 3) * 10) / 10,
    lowDisk,
    autoBalanced,
    profilePresets: {
      balanced: calculateAutoResources(totalMemBytes, physicalCpuCount, 'balanced'),
      battery: calculateAutoResources(totalMemBytes, physicalCpuCount, 'battery'),
      performance: calculateAutoResources(totalMemBytes, physicalCpuCount, 'performance')
    },
    hvfSupported,
    packageManager: arch === 'x64' ? 'MacPorts' : 'Homebrew',
    recommendedInstallCmd:
      arch === 'x64' ? 'sudo /opt/local/bin/port install qemu swtpm' : 'brew install qemu swtpm'
  };
}

function probeQemuDryRun(qemuBinary, extraArgs = []) {
  try {
    execFileSync(
      qemuBinary,
      ['-nodefaults', '-nographic', '-machine', 'none', ...extraArgs, '-S', '-qmp', 'stdio'],
      {
        input: '{"execute":"qmp_capabilities"}\n{"execute":"quit"}\n',
        stdio: ['pipe', 'ignore', 'ignore'],
        timeout: 2500
      }
    );
    return true;
  } catch {
    return false;
  }
}

function probeQemuHvfCpu(qemuBinary, cpuExpr) {
  try {
    execFileSync(
      qemuBinary,
      ['-nodefaults', '-nographic', '-machine', 'q35,accel=hvf', '-cpu', cpuExpr, '-S', '-qmp', 'stdio'],
      {
        input: '{"execute":"qmp_capabilities"}\n{"execute":"quit"}\n',
        stdio: ['pipe', 'ignore', 'ignore'],
        timeout: 2500
      }
    );
    return true;
  } catch {
    return false;
  }
}

function probeQemuHelpPattern(qemuBinary, pattern) {
  try {
    const out = execFileSync(qemuBinary, ['-help'], { encoding: 'utf8', timeout: 2500 });
    return pattern.test(out);
  } catch {
    return false;
  }
}

function probeDevicePropertySupport(qemuBinary, deviceHelpArg, propPattern) {
  try {
    const out = execFileSync(qemuBinary, ['-device', `${deviceHelpArg},help`], {
      encoding: 'utf8',
      timeout: 4000
    });
    return propPattern.test(out);
  } catch {
    return false;
  }
}

function probeQemuCapabilities(qemuBinary, opts = {}) {
  if (!qemuBinary || opts.skipProbe) {
    return {
      probed: false,
      supportsFreePageReporting: false,
      supportsDiscardGranularity: false,
      supportsRotationRate: false,
      supportsIntelIommu: false,
      supportsInvtscAndHideHv: false,
      supportsHvEnlightenments: false,
      supportsCoreAudio48k: false,
      supportsCoreAudioBuffer: false,
      supportsCoreAudioTimerPeriod: false,
      supportsCocoaShowCursor: false,
      supportsSataAhci: true,
      supportsNvme: true
    };
  }
  if (!opts.noCache && capabilityCache.has(qemuBinary)) {
    return capabilityCache.get(qemuBinary);
  }

  const isArmBinary = path.basename(qemuBinary).includes('aarch64');
  const supportsCoreAudio48k = probeQemuDryRun(qemuBinary, [
    '-audiodev',
    'coreaudio,id=snd0,out.channels=2,out.frequency=48000'
  ]);
  const supportsCoreAudioBuffer =
    supportsCoreAudio48k &&
    probeQemuDryRun(qemuBinary, [
      '-audiodev',
      'coreaudio,id=snd0,out.channels=2,out.frequency=48000,out.buffer-length=5000,out.buffer-count=40'
    ]);
  const supportsCoreAudioTimerPeriod =
    supportsCoreAudio48k &&
    probeQemuDryRun(qemuBinary, [
      '-audiodev',
      'coreaudio,id=snd0,timer-period=5000'
    ]);

  const caps = {
    probed: true,
    supportsFreePageReporting: probeDevicePropertySupport(
      qemuBinary,
      'virtio-balloon-pci',
      /free-page-reporting/
    ),
    supportsDiscardGranularity: probeDevicePropertySupport(
      qemuBinary,
      'scsi-hd',
      /discard_granularity/
    ),
    supportsRotationRate: probeDevicePropertySupport(qemuBinary, 'ide-hd', /rotation_rate/),
    supportsSataAhci: probeDevicePropertySupport(qemuBinary, 'ich9-ahci', /ahci/),
    supportsNvme: probeDevicePropertySupport(qemuBinary, 'nvme', /drive=/),
    supportsIntelIommu:
      !isArmBinary && probeDevicePropertySupport(qemuBinary, 'intel-iommu', /dma-translation/),
    supportsInvtscAndHideHv: !isArmBinary && probeQemuHvfCpu(qemuBinary, 'host,+invtsc,-hypervisor'),
    supportsHvEnlightenments:
      !isArmBinary && probeQemuHvfCpu(qemuBinary, 'host,hv_relaxed,hv_spinlocks=0x1fff,hv_vapic,hv_time'),
    supportsCoreAudio48k,
    supportsCoreAudioBuffer,
    supportsCoreAudioTimerPeriod,
    supportsCocoaShowCursor: probeQemuHelpPattern(qemuBinary, /show-cursor=on\|off/)
  };

  if (!opts.noCache) {
    capabilityCache.set(qemuBinary, caps);
  }
  return caps;
}

function checkEngineDependencies(customRoots = [], targetArch = null) {
  const hostArch = os.arch() === 'arm64' ? 'arm64' : 'x64';
  const qemuX64 = findBinary('qemu-system-x86_64');
  const qemuArm64 = findBinary('qemu-system-aarch64');
  const qemuImg = findBinary('qemu-img');
  const swtpm = findBinary('swtpm');
  const goBin = findBinary('go');
  const smbdBin = findSmbdBinary();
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
    physicalCpuCount: getPhysicalCpuCount(),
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
      qemuAndTpm: Boolean(primaryQemu && qemuImg && swtpm && edk2.codePath && edk2.varsPath),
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
  // Intel macOS HVF + QEMU tpm-tis freezes at OVMF TPM2PP (0xFED45000);
  // bypass via LabConfig Win11Unattend.iso unless forceIntelTpm is set.
  if (canUseHvf && hostArch === 'x64' && !opts.forceIntelTpm) {
    return false;
  }
  return true;
}

function resolveStorageController(vm) {
  if (vm.safeInstallMode) return 'sata';
  if (vm.storageController === 'sata' || vm.storageController === 'nvme' || vm.storageController === 'virtio-scsi') {
    return vm.storageController;
  }
  if (vm.legacyIdeDisk) return 'sata';
  if (vm.osType === 'ubuntu') return 'virtio-scsi';
  return 'sata';
}

function buildQemuArgs(vm, opts = {}) {
  const hostArch = opts.hostArch || (os.arch() === 'arm64' ? 'arm64' : 'x64');
  const guestArch = vm.arch || hostArch;
  const isArm = guestArch === 'arm64';
  const canUseHvf = Boolean(opts.hvfSupported !== false && hostArch === guestArch);
  const useTpm = shouldAttachTpmDevice(vm, { ...opts, hostArch });
  const binary = opts.qemuBinary || (isArm ? 'qemu-system-aarch64' : 'qemu-system-x86_64');
  const caps =
    opts.capabilities ||
    probeQemuCapabilities(path.isAbsolute(binary) ? binary : findBinary(binary), opts);
  const warnings = [];
  const args = [];

  // 1. Acceleration & CPU (minimal probed HVF default; never mix KVM hv_* flags with -hypervisor)
  if (canUseHvf) {
    let cpuSpec = 'host';
    if (!isArm) {
      if (vm.safeInstallMode || vm.safeGraphicsMode) {
        cpuSpec = 'host';
      } else if (vm.enableHvEnlightenments && caps.supportsHvEnlightenments) {
        // Explicit opt-in Advanced mode only (without -hypervisor conflict)
        cpuSpec = 'host,hv_relaxed,hv_spinlocks=0x1fff,hv_vapic,hv_time';
      } else if (caps.supportsInvtscAndHideHv) {
        cpuSpec = 'host,+invtsc,-hypervisor';
      }
    }
    args.push('-accel', 'hvf', '-cpu', cpuSpec);
  } else {
    args.push('-accel', 'tcg', '-cpu', isArm ? 'cortex-a72' : 'qemu64');
  }

  // 2. Machine, Physical-Core-Safe CPU/RAM Allocation & VirtIO Balloon
  const physCores = Math.max(2, Number(opts.physicalCpuCount) || getPhysicalCpuCount());
  const profile = vm.safeInstallMode
    ? 'safe'
    : vm.autoBalance === false && vm.resourceProfile === 'manual'
    ? 'manual'
    : vm.resourceProfile || (vm.autoBalance !== false ? 'balanced' : 'manual');

  let ramMB;
  let cpuCores;
  if (vm.safeInstallMode) {
    ramMB = Math.min(Number(vm.ramMB) || 4096, 4096);
    cpuCores = Math.min(4, Math.max(2, physCores - 2));
  } else if (profile !== 'manual') {
    const autoRes = calculateAutoResources(opts.totalMemBytes || os.totalmem(), physCores, profile);
    ramMB = autoRes.ramMB;
    cpuCores = autoRes.cpuCores;
  } else {
    ramMB = Number(vm.ramMB) || 8192;
    const rawCores = Number(vm.cpuCores) || 4;
    // Cap manual Intel vCPU count at physical core count unless explicit forceLogicalCpus is set
    cpuCores =
      !isArm && canUseHvf && !opts.allowLogicalOvercommit ? Math.min(rawCores, physCores) : rawCores;
  }
  if (vm.ecoMode && !vm.safeInstallMode) {
    cpuCores = Math.max(2, Math.min(cpuCores, Math.max(2, physCores - 2)));
  }

  args.push('-machine', isArm ? 'virt,highmem=on' : 'q35');
  args.push('-m', String(ramMB));
  args.push('-smp', String(cpuCores));
  args.push('-name', vm.name || 'HyperDesk VM');

  if (!isArm && !vm.safeInstallMode && vm.enableIntelIommu && caps.supportsIntelIommu) {
    args.push('-device', 'intel-iommu,intremap=on,eim=on,dma-translation=off');
  }

  const balloonProp = caps.supportsFreePageReporting ? ',free-page-reporting=on' : '';
  args.push('-device', `virtio-balloon-pci${balloonProp}`);

  // 3. UEFI Firmware (Non-Secure-Boot EDK II Code + per-VM writable OVMF_VARS)
  if (vm.uefiEnabled !== false && opts.edk2CodePath) {
    args.push('-drive', `if=pflash,format=raw,readonly=on,file=${opts.edk2CodePath}`);
    if (opts.ovmfVarsPath) {
      const varsFmt = String(opts.ovmfVarsPath).endsWith('.qcow2') ? 'qcow2' : 'raw';
      args.push('-drive', `if=pflash,format=${varsFmt},file=${opts.ovmfVarsPath}`);
    }
  }

  // 4. TPM 2.0 via external swtpm socket
  if (useTpm) {
    args.push('-chardev', `socket,id=chrtpm,path=${opts.tpmSock}`);
    args.push('-tpmdev', 'emulator,id=tpm0,chardev=chrtpm');
    args.push('-device', `${isArm ? 'tpm-tis-device' : 'tpm-tis'},tpmdev=tpm0`);
  }

  // 5. Native macOS CoreAudio (probed 48 kHz + microsecond buffer sizing + timer-period, with mute toggle) & xHCI USB keyboard/tablet
  if (opts.audioEnabled !== false && vm.audioDisabled !== true) {
    const audioOpts = ['coreaudio', 'id=snd0'];
    if (caps.supportsCoreAudio48k) {
      audioOpts.push('out.channels=2', 'out.frequency=48000');
    }
    if (caps.supportsCoreAudioBuffer) {
      audioOpts.push('out.buffer-length=5000', 'out.buffer-count=40');
    }
    if (caps.supportsCoreAudioTimerPeriod) {
      audioOpts.push('timer-period=5000');
    }
    args.push('-audiodev', audioOpts.join(','));
    args.push('-device', 'ich9-intel-hda');
    args.push('-device', 'hda-output,audiodev=snd0');
  }
  args.push('-device', 'qemu-xhci,id=xhci', '-device', 'usb-kbd,bus=xhci.0', '-device', 'usb-tablet,bus=xhci.0');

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

  // 6. Display & Local VNC framebuffer (balanced default vs opt-in HiDPI vs Safe Graphics recovery)
  const vncDisplay = Number.isInteger(opts.vncDisplay) ? opts.vncDisplay : 1;
  if (isArm) {
    args.push('-device', 'ramfb');
    if (!vm.safeGraphicsMode) {
      args.push('-device', 'virtio-gpu-pci');
    }
  } else {
    const vgamemMb = vm.safeGraphicsMode ? 32 : vm.enableRetinaHidpi ? 128 : 64;
    args.push('-device', `VGA,vgamem_mb=${vgamemMb}`);
  }
  args.push('-boot', 'menu=on');
  if (opts.displayMode === 'cocoa') {
    args.push('-display', caps.supportsCocoaShowCursor ? 'cocoa,show-cursor=off' : 'cocoa');
  } else {
    args.push('-display', 'none');
    args.push('-vnc', `127.0.0.1:${vncDisplay},share=force-shared`);
  }

  // 7. Primary Thin-Provisioned .qcow2 Storage Controller & Dynamic Boot Priority
  const controller = resolveStorageController(vm);
  const isoAttached = Boolean(vm.isoPath && !vm.isoEjected);
  const bootIsoFirst = Boolean(isoAttached && !vm.bootFromDiskFirst);
  const diskBootIdx = bootIsoFirst ? 2 : 1;

  let hasScsi0 = false;
  let hasAhci0 = false;

  if (opts.diskPath) {
    args.push('-drive', `id=hd0,if=none,format=qcow2,discard=unmap,detect-zeroes=unmap,file=${opts.diskPath}`);
    const rotProp = caps.supportsRotationRate ? ',rotation_rate=1' : '';
    const granProp = caps.supportsDiscardGranularity ? ',discard_granularity=32768' : '';

    if (controller === 'nvme' && caps.supportsNvme !== false) {
      args.push('-device', `nvme,id=nvme0,serial=HYPERDESK0,drive=hd0,bootindex=${diskBootIdx}`);
    } else if (controller === 'virtio-scsi') {
      hasScsi0 = true;
      args.push('-object', 'iothread,id=io1');
      args.push('-device', 'virtio-scsi-pci,id=scsi0,iothread=io1');
      args.push('-device', `scsi-hd,id=hd0_dev,drive=hd0,bus=scsi0.0,bootindex=${diskBootIdx}${rotProp}${granProp}`);
    } else {
      // Native SATA/AHCI default for Windows 11 (eliminates vioscsi Load Driver setup crashes)
      hasAhci0 = true;
      args.push('-device', 'ich9-ahci,id=ahci0');
      args.push('-device', `ide-hd,id=hd0_dev,drive=hd0,bus=ahci0.0,bootindex=${diskBootIdx}${rotProp}`);
    }
  }

  // 8. ISO Media: Installer ISO gets bootindex=1 only while installing; VirtIO / Tools / Unattend stay secondary SATA/CD with NO bootindex
  const attachMainCd = isoAttached;
  const attachVirtioCd = Boolean(!vm.cleanIsoBoot && opts.virtioIsoPath && vm.mountVirtio !== false);
  const attachToolsCd = Boolean(!vm.cleanIsoBoot && opts.toolsIsoPath && vm.mountTools && opts.toolsIsoPath !== vm.isoPath);
  const attachUnattendCd = Boolean(!useTpm && vm.osType === 'windows11' && isoAttached && opts.unattendIsoPath);

  if (isArm && !hasScsi0 && (attachMainCd || attachVirtioCd || attachToolsCd || attachUnattendCd)) {
    args.push('-device', 'virtio-scsi-pci,id=scsi0');
    hasScsi0 = true;
  }

  const attachCd = (isoPath, driveId, devId, busIdx, isPrimaryBoot) => {
    if (!isoPath) return;
    args.push('-drive', `id=${driveId},if=none,format=raw,media=cdrom,readonly=on,file=${isoPath}`);
    const bootSuffix = isPrimaryBoot && bootIsoFirst ? ',bootindex=1' : '';
    if (isArm) {
      args.push('-device', `scsi-cd,id=${devId},drive=${driveId},bus=scsi0.0,scsi-id=${busIdx}${bootSuffix}`);
    } else {
      args.push('-device', `ide-cd,id=${devId},drive=${driveId},bus=ide.${busIdx}${bootSuffix}`);
    }
  };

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

  // 9. Networking & Optional User-mode SMB Shared Folders (check smbd before adding ,smb=)
  let netdevArg = 'user,id=net0';
  const resolvedSmbd =
    opts.smbdBin !== undefined
      ? opts.smbdBin
      : findSmbdBinary(Array.isArray(opts.smbdPaths) ? opts.smbdPaths : SMBD_CANDIDATES);
  if (opts.smbShareDir) {
    if (resolvedSmbd) {
      netdevArg += `,smb=${opts.smbShareDir}`;
    } else {
      const warnMsg = `[HyperDesk] Warning: smbd binary not found in ${SMBD_CANDIDATES.join(', ')}; omitting ,smb=${opts.smbShareDir} from -netdev user to prevent VM startup failure.`;
      warnings.push(warnMsg);
      console.warn(warnMsg);
    }
  }
  args.push('-netdev', netdevArg);
  args.push('-device', 'virtio-net-pci,netdev=net0,romfile=');

  // 10. QMP Control Socket
  if (opts.qmpSock) {
    args.push('-qmp', `unix:${opts.qmpSock},server=on,wait=off`);
  }

  // 11. Mudassir Tools + Optional QEMU Guest Agent VirtIO Serial Ports
  if (opts.toolsSock || opts.gaSock) {
    args.push('-device', 'virtio-serial-pci');
    if (opts.toolsSock) {
      args.push('-chardev', `socket,path=${opts.toolsSock},server=on,wait=off,id=mtools0`);
      args.push('-device', 'virtserialport,chardev=mtools0,name=com.mudassir.tools.0');
    }
    if (opts.gaSock) {
      args.push('-chardev', `socket,path=${opts.gaSock},server=on,wait=off,id=qga0`);
      args.push('-device', 'virtserialport,chardev=qga0,name=org.qemu.guest_agent.0');
    }
  }

  return { binary, args, warnings, controller, capabilities: caps, hasAhci0 };
}

function translateQemuError(stderrText = '', vmContext = {}) {
  const txt = String(stderrText || '');
  const lower = txt.toLowerCase();

  if (lower.includes('smbd') || lower.includes('smb=')) {
    return {
      code: 'SMBD_MISSING',
      title: 'Shared Folders Samba Server Missing',
      message:
        'QEMU could not start SMB file sharing because Samba (smbd) is missing on this Mac.',
      fixAction: 'openDeps',
      fixLabel: 'Check System Components'
    };
  }
  if (lower.includes('failed to get "write" lock') || lower.includes('is another process using the image')) {
    return {
      code: 'QCOW2_LOCKED',
      title: 'Virtual Disk Write Lock Busy',
      message:
        'Another orphaned QEMU or qemu-img process is still holding the lock on this VM disk.',
      fixAction: 'cleanupLocks',
      fixLabel: 'Clean Locks & Retry Start'
    };
  }
  if (lower.includes('swtpm') || lower.includes('tpm') || lower.includes('chrtpm')) {
    return {
      code: 'TPM_ERROR',
      title: 'Virtual TPM 2.0 (swtpm) Error',
      message:
        'The TPM 2.0 emulator could not bind or start cleanly. Clear stale sockets or verify swtpm setup.',
      fixAction: 'cleanupLocks',
      fixLabel: 'Clean Sockets & Retry'
    };
  }
  if (lower.includes('pflash') || lower.includes('ovmf') || lower.includes('edk2') || lower.includes('security violation')) {
    return {
      code: 'UEFI_NVRAM_ERROR',
      title: 'UEFI Firmware / NVRAM Mismatch',
      message:
        'The VM UEFI variables file appears corrupted or mismatched with the installed EDK II firmware.',
      fixAction: 'resetNvram',
      fixLabel: 'Reset UEFI NVRAM'
    };
  }
  if (lower.includes('hvf') || lower.includes('hv_vm_create') || lower.includes('hypervisor')) {
    return {
      code: 'HVF_ERROR',
      title: 'Apple Hypervisor Initialization Failed',
      message:
        'Apple HVF could not initialize with current CPU/memory flags. Try Safe Install Mode.',
      fixAction: 'enableSafeInstall',
      fixLabel: 'Enable Safe Install Mode'
    };
  }
  if (lower.includes('cannot allocate memory') || lower.includes('enomem') || lower.includes('out of memory')) {
    return {
      code: 'LOW_MEMORY',
      title: 'Not Enough Free macOS RAM',
      message:
        'macOS could not allocate the VM memory right now. Switch to Balanced (Automatic) or close heavy apps.',
      fixAction: 'enableBalanced',
      fixLabel: 'Switch to Balanced RAM'
    };
  }
  if (lower.includes('no space left') || lower.includes('enospc')) {
    return {
      code: 'NO_DISK_SPACE',
      title: 'macOS Startup Disk Full',
      message:
        'Your Mac SSD ran out of space while writing VM data. Free space or compact unused disks first.',
      fixAction: 'openLogs',
      fixLabel: 'Open Logs'
    };
  }
  if (lower.includes('property') && lower.includes('not found')) {
    return {
      code: 'UNSUPPORTED_QEMU_FLAG',
      title: 'Unsupported QEMU Flag on Installed Version',
      message:
        'A QEMU device option was rejected by your installed QEMU build. Enable Safe Install Mode to use conservative defaults.',
      fixAction: 'enableSafeInstall',
      fixLabel: 'Use Safe Install Mode'
    };
  }

  return {
    code: 'QEMU_EXIT',
    title: `VM "${vmContext.name || 'Virtual Machine'}" Stopped`,
    message: txt.trim() || 'QEMU exited unexpectedly. Inspect the VM log file for details.',
    fixAction: 'openLogs',
    fixLabel: 'Open Logs'
  };
}

function checkSnapshotSafety({ isRunning = false, hvfEnabled = true } = {}) {
  if (isRunning && hvfEnabled) {
    return {
      safe: false,
      mode: 'live-hvf',
      warning:
        'Live VM snapshots (savevm/loadvm) under Apple HVF can freeze or fail. Shut down the VM first for a reliable offline .qcow2 snapshot.'
    };
  }
  return {
    safe: true,
    mode: isRunning ? 'live' : 'offline',
    warning: ''
  };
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

  const beforeBytes = fs.statSync(diskPath).size;
  const freeBytes = getFreeDiskBytes(path.dirname(diskPath));
  const minNeededBytes = beforeBytes + 1024 ** 3; // Need space for compacted temp copy + 1 GB buffer
  if (freeBytes > 0 && freeBytes < minNeededBytes) {
    throw new Error(
      `Not enough free Mac SSD space to safely compact this disk (${Math.round(freeBytes / 1024 ** 3)} GB free, need at least ${Math.ceil(minNeededBytes / 1024 ** 3)} GB).`
    );
  }

  const compactPath = `${diskPath}.compact.qcow2`;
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
  SMBD_CANDIDATES,
  RESOURCE_PROFILES,
  getAugmentedPath,
  getPhysicalCpuCount,
  findBinary,
  findSmbdBinary,
  isReadableRegularFile,
  findEdk2Firmware,
  resolveResourcePaths,
  getFreeDiskBytes,
  checkFreeDiskSpace,
  calculateAutoResources,
  checkHvfSupport,
  checkSystemRequirements,
  probeQemuCapabilities,
  checkSnapshotSafety,
  checkEngineDependencies,
  buildSwtpmArgs,
  shouldAttachTpmDevice,
  resolveStorageController,
  buildQemuArgs,
  translateQemuError,
  buildSnapshotCommands,
  buildCompactDiskCommands,
  compactQcow2Disk
};
