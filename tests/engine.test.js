const test = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../electron/qemu/engine');
const { QmpClient } = require('../electron/qemu/qmpClient');

test('QmpClient rejects ENOENT cleanly without emitting an uncaught error exception', async () => {
  const client = new QmpClient('/tmp/nonexistent-qmp-socket-test.sock');
  await assert.rejects(() => client.connect(500), /ENOENT|timeout/);
});

test('buildQemuArgs builds Intel x64 Windows 11 command with HVF, UEFI, CoreAudio, QMP, VirtIO serial & Win11Unattend', () => {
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
    edk2CodePath: '/opt/local/share/qemu/edk2-x86_64-code.fd',
    ovmfVarsPath: '/tmp/vm/OVMF_VARS.fd',
    tpmSock: '/tmp/vm/tpm.sock',
    diskPath: '/tmp/vm/disk.qcow2',
    virtioIsoPath: '/tmp/virtio-win.iso',
    toolsIsoPath: '/tmp/MudassirTools.iso',
    unattendIsoPath: '/tmp/Win11Unattend.iso',
    smbShareDir: '/tmp/vm/shared',
    qmpSock: '/tmp/vm/qmp.sock',
    toolsSock: '/tmp/vm/tools.sock',
    vncDisplay: 2
  });

  assert.equal(spec.binary, 'qemu-system-x86_64');
  const joined = spec.args.join(' ');
  assert.match(joined, /-accel hvf -cpu host,hv_relaxed,hv_spinlocks=0x1fff,hv_vapic,hv_time/);
  assert.match(joined, /-machine q35 -m 8192 -smp 4/);
  assert.match(joined, /-device virtio-balloon/);
  assert.match(joined, /if=pflash,format=raw,readonly=on,file=\/opt\/local\/share\/qemu\/edk2-x86_64-code\.fd/);
  assert.match(joined, /if=pflash,format=raw,file=\/tmp\/vm\/OVMF_VARS\.fd/);
  assert.doesNotMatch(joined, /tpm-tis,tpmdev=tpm0/);
  assert.match(joined, /file=\/tmp\/Win11Unattend\.iso/);
  assert.match(joined, /-audiodev coreaudio,id=snd0 -device ich9-intel-hda -device hda-output,audiodev=snd0/);
  assert.match(joined, /-device qemu-xhci,id=xhci -device usb-kbd -device usb-tablet/);
  assert.match(joined, /-device VGA,vgamem_mb=64/);
  assert.match(joined, /-boot menu=on/);
  assert.match(joined, /-object iothread,id=io1 -device virtio-scsi-pci,id=scsi0,iothread=io1/);
  assert.match(joined, /-drive id=hd0,if=none,format=qcow2,discard=unmap,detect-zeroes=unmap,file=\/tmp\/vm\/disk\.qcow2/);
  assert.match(joined, /-device scsi-hd,id=hd0_dev,drive=hd0,bus=scsi0\.0,bootindex=2/);
  assert.match(joined, /-drive id=winiso,if=none,format=raw,media=cdrom,readonly=on,file=\/tmp\/Win11\.iso/);
  assert.match(joined, /-device ide-cd,id=cd0_dev,drive=winiso,bus=ide\.1,bootindex=1/);
  assert.doesNotMatch(joined, /drive=cd1[^\s]*bootindex/);
  assert.doesNotMatch(joined, /drive=cd2[^\s]*bootindex/);
  assert.match(joined, /usb-host,bus=xhci\.0,vendorid=0x0781,productid=0x5581/);
  assert.match(joined, /virtio-net-pci,netdev=net0,romfile=/);
  assert.match(joined, /-qmp unix:\/tmp\/vm\/qmp\.sock,server=on,wait=off/);
  assert.match(joined, /virtserialport,chardev=mtools0,name=com\.mudassir\.tools\.0/);
  assert.match(joined, /-vnc 127\.0\.0\.1:2/);
  assert.match(joined, /smb=\/tmp\/vm\/shared/);
});

test('calculateAutoResources balances 50% RAM clamped 4-16 GB and cores-2 min 2', () => {
  const b8 = engine.calculateAutoResources(8 * 1024 ** 3, 4);
  assert.deepEqual(b8, { ramMB: 4096, cpuCores: 2 });
  const b16 = engine.calculateAutoResources(16 * 1024 ** 3, 8);
  assert.deepEqual(b16, { ramMB: 8192, cpuCores: 6 });
  const b64 = engine.calculateAutoResources(64 * 1024 ** 3, 16);
  assert.deepEqual(b64, { ramMB: 16384, cpuCores: 14 });
});

test('buildQemuArgs uses qcow2 pflash format when OVMF_VARS.qcow2 is supplied', () => {
  const spec = engine.buildQemuArgs(
    { name: 'Snap', osType: 'windows11', arch: 'x64' },
    {
      hostArch: 'x64',
      hvfSupported: true,
      edk2CodePath: '/opt/local/share/qemu/edk2-x86_64-code.fd',
      ovmfVarsPath: '/tmp/vm/OVMF_VARS.qcow2',
      diskPath: '/tmp/vm/disk.qcow2'
    }
  );
  assert.match(spec.args.join(' '), /if=pflash,format=qcow2,file=\/tmp\/vm\/OVMF_VARS\.qcow2/);
});

test('checkEngineDependencies resolves per-architecture edk2 firmware paths', () => {
  const deps = engine.checkEngineDependencies();
  assert.ok(deps.edk2ByArch?.x64?.codePath, 'x64 code firmware must exist');
  assert.ok(deps.edk2ByArch?.x64?.varsPath, 'x64 vars firmware must exist');
  assert.ok(deps.edk2ByArch?.arm64?.codePath, 'arm64 code firmware must exist');
  assert.ok(deps.edk2ByArch?.arm64?.varsPath, 'arm64 vars firmware must exist');
});

test('buildQemuArgs attaches tpm-tis when forceIntelTpm is enabled on x64 HVF', () => {
  const vm = { name: 'Win11', osType: 'windows11', arch: 'x64', tpmEnabled: true };
  const spec = engine.buildQemuArgs(vm, {
    hostArch: 'x64',
    hvfSupported: true,
    forceIntelTpm: true,
    tpmSock: '/tmp/vm/tpm.sock',
    diskPath: '/tmp/vm/disk.qcow2'
  });
  assert.match(
    spec.args.join(' '),
    /-chardev socket,id=chrtpm,path=\/tmp\/vm\/tpm\.sock -tpmdev emulator,id=tpm0,chardev=chrtpm -device tpm-tis,tpmdev=tpm0/
  );
});

test('buildQemuArgs configures Apple Silicon arm64 VM with virt machine and tpm-tis-device', () => {
  const vm = { name: 'Win11 Arm', osType: 'windows11', arch: 'arm64', ramMB: 8192, cpuCores: 6 };
  const spec = engine.buildQemuArgs(vm, {
    hostArch: 'arm64',
    hvfSupported: true,
    edk2CodePath: '/opt/homebrew/share/qemu/edk2-aarch64-code.fd',
    ovmfVarsPath: '/tmp/vm/OVMF_VARS.fd',
    tpmSock: '/tmp/vm/tpm.sock',
    diskPath: '/tmp/vm/disk.qcow2'
  });

  assert.equal(spec.binary, 'qemu-system-aarch64');
  const joined = spec.args.join(' ');
  assert.match(joined, /-accel hvf -cpu host/);
  assert.match(joined, /-machine virt,highmem=on/);
  assert.match(joined, /-device tpm-tis-device,tpmdev=tpm0/);
  assert.match(joined, /-device virtio-gpu-pci/);
  assert.match(joined, /-device scsi-hd,id=hd0_dev,drive=hd0,bus=scsi0\.0,bootindex=2/);
});

test('buildQemuArgs falls back to tcg when guest arch differs from host arch', () => {
  const spec = engine.buildQemuArgs(
    { name: 'Cross VM', osType: 'ubuntu', arch: 'arm64' },
    { hostArch: 'x64', hvfSupported: true, diskPath: '/tmp/disk.qcow2' }
  );
  assert.match(spec.args.join(' '), /-accel tcg -cpu cortex-a72/);
});

test('buildSwtpmArgs constructs TPM 2.0 unixio emulator invocation', () => {
  const args = engine.buildSwtpmArgs('/tmp/vm/tpm', '/tmp/vm/tpm.sock');
  assert.deepEqual(args, [
    'socket',
    '--tpmstate',
    'dir=/tmp/vm/tpm',
    '--ctrl',
    'type=unixio,path=/tmp/vm/tpm.sock',
    '--tpm2'
  ]);
});
