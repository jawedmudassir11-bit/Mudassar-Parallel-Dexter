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
  assert.equal(
    status.allReady,
    Boolean(status.qemu && status.qemuImg && status.swtpm && status.uefiFirmware && status.virtioIso)
  );
});
