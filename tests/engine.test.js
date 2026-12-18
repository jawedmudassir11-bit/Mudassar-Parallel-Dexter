const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../electron/qemu/engine');
const { QmpClient } = require('../electron/qemu/qmpClient');

test('QmpClient rejects ENOENT cleanly without emitting an uncaught error exception', async () => {
  const client = new QmpClient('/tmp/nonexistent-qmp-socket-test.sock');
  await assert.rejects(() => client.connect(500), /ENOENT|timeout/);
});

test('buildQemuArgs defaults Windows 11 to SATA/AHCI (ich9-ahci + ide-hd), bootindex=1 ISO, bootindex=2 disk, TRIM, and free-page-reporting', () => {
  const vm = {
    name: 'Windows 11',
    osType: 'windows11',
    arch: 'x64',
    ramMB: 8192,
    cpuCores: 4,
    uefiEnabled: true,
    tpmEnabled: true,
    isoPath: '/tmp/Win11.iso',
    mountVirtio: true,
    mountTools: true,
    usbDevices: [{ name: 'Flash Drive', vendorId: '0x0781', productId: '0x5581', enabled: true }]
  };

  const spec = engine.buildQemuArgs(vm, {
    hostArch: 'x64',
    hvfSupported: true,
    physicalCpuCount: 8,
    totalMemBytes: 16 * 1024 ** 3,
    edk2CodePath: '/opt/local/share/qemu/edk2-x86_64-code.fd',
    ovmfVarsPath: '/tmp/vm/OVMF_VARS.qcow2',
    tpmSock: '/tmp/vm/tpm.sock',
    diskPath: '/tmp/vm/disk.qcow2',
    virtioIsoPath: '/tmp/virtio-win.iso',
    toolsIsoPath: '/tmp/MudassirTools.iso',
    unattendIsoPath: '/tmp/Win11Unattend.iso',
    smbShareDir: '/tmp/vm/shared',
    smbdBin: '/opt/local/sbin/smbd',
    qmpSock: '/tmp/vm/qmp.sock',
    toolsSock: '/tmp/vm/tools.sock',
    gaSock: '/tmp/vm/qga.sock',
    vncDisplay: 2,
    capabilities: {
      supportsFreePageReporting: true,
      supportsDiscardGranularity: true,
      supportsRotationRate: true,
      supportsInvtscAndHideHv: true,
      supportsHvEnlightenments: true,
      supportsCoreAudio48k: true,
      supportsCoreAudioBuffer: true,
      supportsCoreAudioTimerPeriod: true,
      supportsCocoaShowCursor: true,
      supportsSataAhci: true,
      supportsNvme: true
    }
  });

  assert.equal(spec.binary, 'qemu-system-x86_64');
  assert.equal(spec.controller, 'sata');
  const joined = spec.args.join(' ');
  assert.match(joined, /-accel hvf -cpu host,\+invtsc,-hypervisor\b/);
  assert.doesNotMatch(joined, /hv_relaxed/);
  assert.match(joined, /-device qemu-xhci,id=xhci -device usb-kbd,bus=xhci\.0 -device usb-tablet,bus=xhci\.0/);
  assert.doesNotMatch(joined, /-usbdevice/);
  assert.match(joined, /-audiodev coreaudio,id=snd0,out\.channels=2,out\.frequency=48000,out\.buffer-length=5000,out\.buffer-count=40,timer-period=5000/);
  assert.match(joined, /-machine q35 -m 8192 -smp 6/);
  assert.match(joined, /-device virtio-balloon-pci,free-page-reporting=on/);
  assert.match(joined, /if=pflash,format=raw,readonly=on,file=\/opt\/local\/share\/qemu\/edk2-x86_64-code\.fd/);
  assert.match(joined, /if=pflash,format=qcow2,file=\/tmp\/vm\/OVMF_VARS\.qcow2/);
  assert.match(joined, /-device ich9-ahci,id=ahci0/);
  assert.match(joined, /-drive id=hd0,if=none,format=qcow2,discard=unmap,detect-zeroes=unmap,file=\/tmp\/vm\/disk\.qcow2/);
  assert.match(joined, /-device ide-hd,id=hd0_dev,drive=hd0,bus=ahci0\.0,bootindex=2,rotation_rate=1/);
  assert.match(joined, /-device ide-cd,id=cd0_dev,drive=winiso,bus=ide\.1,bootindex=1/);
  assert.match(joined, /drive=cd1[^\s]*bus=ide\.2/);
  assert.doesNotMatch(joined, /drive=cd1[^\s]*bootindex/);
  assert.doesNotMatch(joined, /drive=cd2[^\s]*bootindex/);
  assert.match(joined, /virtio-net-pci,netdev=net0,romfile=/);
  assert.match(joined, /name=com\.mudassir\.tools\.0/);
  assert.match(joined, /name=org\.qemu\.guest_agent\.0/);
  assert.match(joined, /smb=\/tmp\/vm\/shared/);
});

test('buildQemuArgs swaps boot priority to disk (bootindex=1) after Eject ISO or bootFromDiskFirst', () => {
  const vm = {
    name: 'Windows 11',
    osType: 'windows11',
    arch: 'x64',
    isoPath: '/tmp/Win11.iso',
    isoEjected: true,
    bootFromDiskFirst: true
  };
  const spec = engine.buildQemuArgs(vm, {
    hostArch: 'x64',
    hvfSupported: true,
    diskPath: '/tmp/vm/disk.qcow2',
    skipProbe: true
  });
  const joined = spec.args.join(' ');
  assert.match(joined, /-device ide-hd,id=hd0_dev,drive=hd0,bus=ahci0\.0,bootindex=1/);
  assert.doesNotMatch(joined, /winiso/);
});

test('buildQemuArgs supports VirtIO-SCSI (with discard_granularity=32768) and NVMe controllers', () => {
  const scsiSpec = engine.buildQemuArgs(
    { name: 'Win11 SCSI', osType: 'windows11', arch: 'x64', storageController: 'virtio-scsi' },
    {
      hostArch: 'x64',
      hvfSupported: true,
      diskPath: '/tmp/vm/disk.qcow2',
      capabilities: {
        supportsDiscardGranularity: true,
        supportsRotationRate: true,
        supportsFreePageReporting: false,
        supportsInvtscAndHideHv: false,
        supportsHvEnlightenments: true
      }
    }
  );
  const scsiJoined = scsiSpec.args.join(' ');
  assert.match(scsiJoined, /-object iothread,id=io1 -device virtio-scsi-pci,id=scsi0,iothread=io1/);
  assert.match(scsiJoined, /scsi-hd,id=hd0_dev,drive=hd0,bus=scsi0\.0,bootindex=1,rotation_rate=1,discard_granularity=32768/);
  assert.match(scsiJoined, /-device virtio-balloon-pci(\s|$)/);
  assert.doesNotMatch(scsiJoined, /free-page-reporting=on/);
  assert.doesNotMatch(scsiJoined, /\+invtsc/);

  const nvmeSpec = engine.buildQemuArgs(
    { name: 'Win11 NVMe', osType: 'windows11', arch: 'x64', storageController: 'nvme' },
    { hostArch: 'x64', hvfSupported: true, diskPath: '/tmp/vm/disk.qcow2', skipProbe: true }
  );
  assert.match(nvmeSpec.args.join(' '), /-device nvme,id=nvme0,serial=HYPERDESK0,drive=hd0,bootindex=1/);
});

test('buildQemuArgs caps manual Intel vCPUs at physical core count and applies Safe Install Mode', () => {
  const capped = engine.buildQemuArgs(
    { name: 'Capped', osType: 'windows11', arch: 'x64', autoBalance: false, resourceProfile: 'manual', cpuCores: 16, ramMB: 8192 },
    { hostArch: 'x64', hvfSupported: true, physicalCpuCount: 8, diskPath: '/tmp/d.qcow2', skipProbe: true }
  );
  assert.match(capped.args.join(' '), /-m 8192 -smp 8/);

  const safeSpec = engine.buildQemuArgs(
    { name: 'Safe', osType: 'windows11', arch: 'x64', safeInstallMode: true, ramMB: 12288, cpuCores: 8, storageController: 'virtio-scsi' },
    { hostArch: 'x64', hvfSupported: true, physicalCpuCount: 8, diskPath: '/tmp/d.qcow2', skipProbe: true }
  );
  assert.equal(safeSpec.controller, 'sata');
  assert.match(safeSpec.args.join(' '), /-accel hvf -cpu host\b/);
  assert.match(safeSpec.args.join(' '), /-m 4096 -smp 4/);
});

test('buildQemuArgs omits ,smb= and logs a warning when smbd is missing', () => {
  const vm = {
    name: 'Windows 11',
    osType: 'windows11',
    arch: 'x64',
    ramMB: 4096,
    cpuCores: 2,
    uefiEnabled: true,
    tpmEnabled: true
  };

  const warned = [];
  const origWarn = console.warn;
  console.warn = (...args) => warned.push(args.join(' '));
  let spec;
  try {
    spec = engine.buildQemuArgs(vm, {
      hostArch: 'x64',
      hvfSupported: true,
      edk2CodePath: '/opt/local/share/qemu/edk2-x86_64-code.fd',
      ovmfVarsPath: '/tmp/vm/OVMF_VARS.fd',
      diskPath: '/tmp/vm/disk.qcow2',
      smbShareDir: '/tmp/vm/shared',
      smbdPaths: ['/nonexistent/sbin/smbd'],
      skipProbe: true
    });
  } finally {
    console.warn = origWarn;
  }

  const netdevIdx = spec.args.indexOf('-netdev');
  assert.ok(netdevIdx >= 0);
  assert.equal(spec.args[netdevIdx + 1], 'user,id=net0');
  assert.ok(Array.isArray(spec.warnings) && spec.warnings.length === 1);
  assert.match(spec.warnings[0], /smbd binary not found/);
  assert.ok(warned.some((w) => w.includes('smbd binary not found')));
});

test('calculateAutoResources supports balanced, battery, and performance profiles using physical cores', () => {
  const bal = engine.calculateAutoResources(16 * 1024 ** 3, 8, 'balanced');
  assert.deepEqual(bal, { ramMB: 8192, cpuCores: 6 });

  const bat = engine.calculateAutoResources(16 * 1024 ** 3, 8, 'battery');
  assert.deepEqual(bat, { ramMB: 5120, cpuCores: 4 });

  const perf = engine.calculateAutoResources(16 * 1024 ** 3, 8, 'performance');
  assert.deepEqual(perf, { ramMB: 10240, cpuCores: 7 });
});

test('findEdk2Firmware parses firmware JSON descriptors (excluding secure-boot) and rejects unreadable files', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hd-fw-json-'));
  try {
    const fwDir = path.join(tmpDir, 'firmware');
    fs.mkdirSync(fwDir);
    const codeFd = path.join(tmpDir, 'edk2-x86_64-code.fd');
    const varsFd = path.join(tmpDir, 'edk2-i386-vars.fd');
    fs.writeFileSync(codeFd, Buffer.alloc(8192, 0x90));
    fs.writeFileSync(varsFd, Buffer.alloc(8192, 0x00));

    fs.writeFileSync(
      path.join(fwDir, '50-edk2-x86_64-secure.json'),
      JSON.stringify({
        'interface-types': ['uefi'],
        features: ['secure-boot', 'requires-smm'],
        mapping: {
          executable: { filename: '/nonexistent/secure-code.fd' },
          'nvram-template': { filename: '/nonexistent/secure-vars.fd' }
        },
        targets: [{ architecture: 'x86_64' }]
      })
    );
    fs.writeFileSync(
      path.join(fwDir, '60-edk2-x86_64.json'),
      JSON.stringify({
        'interface-types': ['uefi'],
        features: ['acpi-s3'],
        mapping: {
          executable: { filename: codeFd },
          'nvram-template': { filename: varsFd }
        },
        targets: [{ architecture: 'x86_64' }]
      })
    );

    const found = engine.findEdk2Firmware('x64', [tmpDir]);
    assert.equal(found.codePath, codeFd);
    assert.equal(found.varsPath, varsFd);
    assert.equal(engine.isReadableRegularFile(codeFd).ok, true);

    const tiny = path.join(tmpDir, 'empty.fd');
    fs.writeFileSync(tiny, '');
    assert.equal(engine.isReadableRegularFile(tiny).ok, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('buildQemuArgs configures Apple Silicon arm64 VM with virt machine and tpm-tis-device', () => {
  const vm = {
    name: 'Windows 11 ARM',
    osType: 'windows11',
    arch: 'arm64',
    ramMB: 8192,
    cpuCores: 4,
    uefiEnabled: true,
    tpmEnabled: true,
    isoPath: '/tmp/Win11_Arm64.iso'
  };

  const spec = engine.buildQemuArgs(vm, {
    hostArch: 'arm64',
    hvfSupported: true,
    edk2CodePath: '/opt/homebrew/share/qemu/edk2-aarch64-code.fd',
    ovmfVarsPath: '/tmp/vm/OVMF_VARS.qcow2',
    tpmSock: '/tmp/vm/tpm.sock',
    diskPath: '/tmp/vm/disk.qcow2',
    skipProbe: true
  });

  assert.equal(spec.binary, 'qemu-system-aarch64');
  const joined = spec.args.join(' ');
  assert.match(joined, /-accel hvf -cpu host -machine virt,highmem=on/);
  assert.match(joined, /-device tpm-tis-device,tpmdev=tpm0/);
  assert.match(joined, /-device scsi-cd,id=cd0_dev,drive=winiso/);
});

test('translateQemuError converts raw QEMU stderr into actionable plain-English cards', () => {
  assert.equal(engine.translateQemuError('Failed to get "write" lock', { name: 'W11' }).fixAction, 'cleanupLocks');
  assert.equal(engine.translateQemuError('OVMF Security Violation', { name: 'W11' }).fixAction, 'resetNvram');
  assert.equal(engine.translateQemuError('hv_vm_create failed', { name: 'W11' }).fixAction, 'enableSafeInstall');
  assert.equal(engine.translateQemuError('Cannot allocate memory', { name: 'W11' }).fixAction, 'enableBalanced');
});

test('QEMU CLI dry-run probe accepts -machine q35 -accel hvf on host if installed', () => {
  const qemuX64 = engine.findBinary('qemu-system-x86_64');
  if (!qemuX64) return;
  const out = execFileSync(qemuX64, ['-machine', 'q35', '-accel', 'hvf', '-help'], { encoding: 'utf8' });
  assert.ok(out.includes('QEMU'));
});

test('buildQemuArgs handles CoreAudio mute toggle, Cocoa show-cursor=off, Safe Graphics, opt-in HvEnlightenments, and HVF snapshot guard', () => {
  const spec = engine.buildQemuArgs(
    {
      name: 'Muted Safe',
      osType: 'windows11',
      arch: 'x64',
      audioDisabled: true,
      safeGraphicsMode: true,
      enableRetinaHidpi: false,
      ecoMode: true
    },
    {
      hostArch: 'x64',
      hvfSupported: true,
      physicalCpuCount: 8,
      displayMode: 'cocoa',
      capabilities: {
        supportsCocoaShowCursor: true,
        supportsInvtscAndHideHv: true
      }
    }
  );
  const joined = spec.args.join(' ');
  assert.doesNotMatch(joined, /-audiodev/);
  assert.match(joined, /-accel hvf -cpu host\b/);
  assert.match(joined, /-device VGA,vgamem_mb=32/);
  assert.match(joined, /-display cocoa,show-cursor=off/);
  assert.match(joined, /-smp 6/);

  const hvSpec = engine.buildQemuArgs(
    { name: 'OptIn HV', osType: 'windows11', arch: 'x64', enableHvEnlightenments: true },
    {
      hostArch: 'x64',
      hvfSupported: true,
      capabilities: { supportsHvEnlightenments: true, supportsInvtscAndHideHv: true }
    }
  );
  assert.match(hvSpec.args.join(' '), /-cpu host,hv_relaxed,hv_spinlocks=0x1fff,hv_vapic,hv_time\b/);
  assert.doesNotMatch(hvSpec.args.join(' '), /-hypervisor/);

  const runningGuard = engine.checkSnapshotSafety({ isRunning: true, hvfEnabled: true });
  assert.equal(runningGuard.safe, false);
  assert.match(runningGuard.warning, /Apple HVF/i);
  const offlineGuard = engine.checkSnapshotSafety({ isRunning: false, hvfEnabled: true });
  assert.equal(offlineGuard.safe, true);
});
