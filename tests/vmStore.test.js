const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vmStore = require('../electron/qemu/vmStore');
const engine = require('../electron/qemu/engine');

test('ensureVmNvram converts raw template vars into qcow2 NVRAM and supports forceReset', async () => {
  const deps = engine.checkEngineDependencies([], 'x64');
  const id = `unit-nvram-${Date.now()}`;
  const vm = { id, arch: 'x64', osType: 'windows11' };
  try {
    const qcow2Vars = await vmStore.ensureVmNvram(vm, deps, deps.qemuImg, true);
    assert.ok(qcow2Vars.endsWith('.qcow2'));
    assert.ok(fs.existsSync(qcow2Vars));
    const resetVars = await vmStore.ensureVmNvram(vm, deps, deps.qemuImg, true);
    assert.equal(resetVars, qcow2Vars);
  } finally {
    vmStore.deleteVmStorage(id);
  }
});

test('inspectIsoQuick validates a real ISO-9660 image and detects truncation', () => {
  const realIso = path.resolve(__dirname, '..', 'resources', 'MudassirTools.iso');
  const ok = vmStore.inspectIsoQuick(realIso);
  assert.equal(ok.isIso9660Valid, true);
  assert.equal(ok.isTruncated, false);
  assert.ok(ok.expectedBytes > 0);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'iso-chk-'));
  try {
    const truncatedIso = path.join(tmpDir, 'Win11_partial.iso');
    fs.writeFileSync(truncatedIso, fs.readFileSync(realIso).subarray(0, 65536));
    const badTrunc = vmStore.inspectIsoQuick(truncatedIso);
    assert.equal(badTrunc.isIso9660Valid, true);
    assert.equal(badTrunc.isTruncated, true);
    assert.match(badTrunc.warningMessage, /Incomplete ISO/);

    const garbage = path.join(tmpDir, 'not_an_iso.iso');
    fs.writeFileSync(garbage, Buffer.alloc(65536, 0));
    const badHeader = vmStore.inspectIsoQuick(garbage);
    assert.equal(badHeader.isIso9660Valid, false);
    assert.match(badHeader.warningMessage, /not a valid ISO-9660/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('appendVmLogWithRotation caps VM log size cleanly and rolls to .1', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'log-rot-'));
  const logPath = path.join(tmpDir, 'test-vm.log');
  try {
    vmStore.appendVmLogWithRotation(logPath, 'A'.repeat(600), 1000);
    vmStore.appendVmLogWithRotation(logPath, 'B'.repeat(500), 1000);
    assert.ok(fs.existsSync(`${logPath}.1`));
    assert.equal(fs.readFileSync(`${logPath}.1`, 'utf8').length, 600);
    assert.equal(fs.readFileSync(logPath, 'utf8').length, 500);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
