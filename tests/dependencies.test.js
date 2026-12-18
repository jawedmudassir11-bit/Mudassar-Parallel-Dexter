const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const test = require('node:test');
const assert = require('node:assert/strict');
const deps = require('../electron/qemu/dependencies');

test('dependencies.getEnrichedPath prepends Homebrew, MacPorts, and system dirs', () => {
  const enriched = deps.getEnrichedPath('/custom/bin');
  assert.ok(enriched.includes('/opt/homebrew/bin'));
  assert.ok(enriched.includes('/opt/local/bin'));
  assert.ok(enriched.includes('/usr/local/bin'));
  assert.ok(enriched.includes('/custom/bin'));
});

test('dependencies.checkDependencies detects installed QEMU, swtpm, UEFI firmware, and VirtIO target path', () => {
  const status = deps.checkDependencies();
  assert.ok(status.arch === 'x64' || status.arch === 'arm64');
  assert.ok(status.qemu, 'QEMU binary should resolve on build host');
  assert.ok(status.qemuImg, 'qemu-img binary should resolve on build host');
  assert.ok(status.swtpm, 'swtpm binary should resolve on build host');
  assert.ok(status.uefiFirmware, 'EDK II UEFI firmware should resolve');
  assert.ok(
    typeof status.virtioTargetPath === 'string' && status.virtioTargetPath.endsWith('virtio-win.iso'),
    'virtio-win.iso on-demand download target should resolve'
  );
  assert.equal(typeof status.manualCommand, 'string');
  assert.equal(
    status.allReady,
    Boolean(status.qemu && status.qemuImg && status.swtpm && status.uefiFirmware && status.virtioIso)
  );
});

test('resolveDependenciesWithOverrides resolves MacPorts /opt/local/bin, Homebrew /opt/homebrew/bin, /usr/local/bin, and missing smbd', () => {
  const intelMacPorts = deps.resolveDependenciesWithOverrides({
    arch: 'x64',
    resolveBinary: (name) => {
      if (name === 'port') return '/opt/local/bin/port';
      if (name === 'qemu-system-x86_64') return '/opt/local/bin/qemu-system-x86_64';
      if (name === 'qemu-img') return '/opt/local/bin/qemu-img';
      if (name === 'swtpm') return '/opt/local/bin/swtpm';
      return null;
    },
    resolveSmbd: () => null,
    findEdk2FirmwarePaths: () => ({
      x64Code: '/opt/local/share/qemu/edk2-x86_64-code.fd',
      x64Vars: '/opt/local/share/qemu/edk2-i386-vars.fd',
      x64Ready: true,
      arm64Ready: false
    }),
    resolveVirtioIsoPath: () => '/tmp/virtio-win.iso'
  });

  assert.equal(intelMacPorts.packageManager, 'port');
  assert.equal(intelMacPorts.smbd, null);
  assert.match(intelMacPorts.smbdNotice, /sudo \/opt\/local\/bin\/port install samba4/);
  assert.equal(intelMacPorts.allReady, true);

  const armBrew = deps.resolveDependenciesWithOverrides({
    arch: 'arm64',
    resolveBinary: (name) => {
      if (name === 'brew') return '/opt/homebrew/bin/brew';
      if (name === 'qemu-system-aarch64') return '/opt/homebrew/bin/qemu-system-aarch64';
      if (name === 'qemu-img') return '/usr/local/bin/qemu-img';
      if (name === 'swtpm') return '/opt/homebrew/bin/swtpm';
      return null;
    },
    resolveSmbd: () => null,
    findEdk2FirmwarePaths: () => ({
      arm64Code: '/opt/homebrew/share/qemu/edk2-aarch64-code.fd',
      arm64Vars: '/opt/homebrew/share/qemu/edk2-arm-vars.fd',
      x64Ready: false,
      arm64Ready: true
    }),
    resolveVirtioIsoPath: () => '/tmp/virtio-win.iso'
  });

  assert.equal(armBrew.packageManager, 'brew');
  assert.equal(armBrew.qemu, '/opt/homebrew/bin/qemu-system-aarch64');
  assert.equal(armBrew.qemuImg, '/usr/local/bin/qemu-img');
  assert.equal(armBrew.allReady, true);
});

test('detectMacPortsLockNotice detects registry.lock and provides recovery hint', () => {
  const lock = deps.detectMacPortsLockNotice(
    'Waiting for lock on /opt/local/var/macports/registry/.registry.lock'
  );
  assert.ok(lock && lock.locked);
  assert.match(lock.message, /Waiting|registry lock/i);
  assert.match(lock.recoveryCommand, /\.registry\.lock/);
  assert.equal(deps.detectMacPortsLockNotice('---> Cleaning qemu'), null);
});

test('buildManualInstallCommand recommends MacPorts on Intel Macs (never Homebrew) and includes VirtIO curl command', () => {
  const intelNoPort = deps.buildManualInstallCommand({
    arch: 'x64',
    qemu: null,
    qemuImg: null,
    swtpm: null,
    uefiFirmware: null,
    port: null,
    brew: null,
    virtioIso: null
  });
  assert.ok(intelNoPort.includes('macports.org/install.php'));
  assert.ok(intelNoPort.includes('sudo /opt/local/bin/port install qemu swtpm'));
  assert.ok(!intelNoPort.includes('Homebrew/install'));
  assert.ok(intelNoPort.includes('curl -fSL'));

  const virtioOnlyCmd = deps.buildManualInstallCommand({
    arch: 'x64',
    qemu: '/opt/local/bin/qemu-system-x86_64',
    qemuImg: '/opt/local/bin/qemu-img',
    swtpm: '/opt/local/bin/swtpm',
    uefiFirmware: '/opt/local/share/qemu/edk2-x86_64-code.fd',
    port: '/opt/local/bin/port',
    brew: null,
    virtioIso: null
  });
  assert.ok(virtioOnlyCmd.includes('curl -fSL'));
  assert.ok(!virtioOnlyCmd.includes('port install'));
});

test('downloadFileWithProgress handles HTTP redirects, reports progress, and validates size', async () => {
  const payload = Buffer.alloc(65536, 0x41);
  const server = http.createServer((req, res) => {
    if (req.url === '/redirect') {
      res.writeHead(301, { Location: `http://127.0.0.1:${server.address().port}/file.iso` });
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Length': String(payload.length) });
    res.end(payload);
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hd-dl-test-'));
  const dest = path.join(tmpDir, 'virtio-win.iso');
  try {
    const progressEvents = [];
    const logs = [];
    await deps.downloadFileWithProgress(
      `http://127.0.0.1:${server.address().port}/redirect`,
      dest,
      (p) => progressEvents.push(p),
      (l) => logs.push(l),
      { minBytes: 1024 }
    );
    assert.equal(fs.statSync(dest).size, payload.length);
    assert.ok(!fs.existsSync(`${dest}.part`), '.part temp file must be removed after rename');
    assert.ok(progressEvents.some((p) => p.percent === 100));
    assert.ok(logs.some((l) => l.includes('Connected')));
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('installVirtioFromLocalFile validates ISO bounds and copies atomically', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hd-local-iso-'));
  try {
    const tiny = path.join(tmpDir, 'tiny.iso');
    fs.writeFileSync(tiny, 'too small');
    assert.throws(() => deps.installVirtioFromLocalFile(tiny, { targetPath: path.join(tmpDir, 'out.iso') }), /too small/);

    const huge = path.join(tmpDir, 'win11.iso');
    fs.writeFileSync(huge, '');
    fs.truncateSync(huge, Math.floor(2.2 * 1024 ** 3));
    assert.throws(() => deps.installVirtioFromLocalFile(huge, { targetPath: path.join(tmpDir, 'out.iso') }), /Windows installer ISO/);

    const valid = path.join(tmpDir, 'virtio-win-local.iso');
    fs.writeFileSync(valid, '');
    fs.truncateSync(valid, 52 * 1024 * 1024);
    const out = path.join(tmpDir, 'drivers', 'virtio-win.iso');
    const logs = [];
    const res = deps.installVirtioFromLocalFile(valid, {
      targetPath: out,
      onLog: (l) => logs.push(l)
    });
    assert.equal(res.path, out);
    assert.equal(fs.statSync(out).size, 52 * 1024 * 1024);
    assert.ok(logs.some((l) => l.includes('Imported local VirtIO')));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
