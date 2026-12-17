const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const engine = require('../electron/qemu/engine');

test('qemu-img creates a real qcow2 disk and performs create/list/apply/delete snapshot lifecycle', () => {
  const qemuImg = engine.findBinary('qemu-img');
  assert.ok(qemuImg, 'qemu-img binary must be installed');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudassir-qcow2-test-'));
  const disk = path.join(tmpDir, 'test.qcow2');
  try {
    execFileSync(qemuImg, ['create', '-f', 'qcow2', disk, '64M']);
    assert.ok(fs.existsSync(disk));

    execFileSync(qemuImg, engine.buildSnapshotCommands(disk, 'create', 'clean_state'));
    const listOut = execFileSync(qemuImg, engine.buildSnapshotCommands(disk, 'list'), { encoding: 'utf8' });
    assert.match(listOut, /clean_state/);

    execFileSync(qemuImg, engine.buildSnapshotCommands(disk, 'restore', 'clean_state'));
    execFileSync(qemuImg, engine.buildSnapshotCommands(disk, 'delete', 'clean_state'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('compactQcow2Disk converts, checks, and replaces qcow2 disk cleanly', async () => {
  const qemuImg = engine.findBinary('qemu-img');
  assert.ok(qemuImg, 'qemu-img binary must be installed');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hyperdesk-compact-test-'));
  const disk = path.join(tmpDir, 'test.qcow2');
  try {
    execFileSync(qemuImg, ['create', '-f', 'qcow2', disk, '64M']);
    const res = await engine.compactQcow2Disk(disk, qemuImg);
    assert.ok(res.afterBytes > 0);
    assert.ok(fs.existsSync(disk));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Go cross-compiles mudassir-guest-agent.exe for Windows amd64 cleanly', () => {
  const goBin = engine.findBinary('go');
  assert.ok(goBin, 'go binary must be installed');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudassir-go-test-'));
  const outExe = path.join(tmpDir, 'mudassir-guest-agent.exe');
  try {
    execFileSync(
      goBin,
      ['build', '-ldflags=-H=windowsgui -s -w', '-o', outExe, '.'],
      {
        cwd: path.resolve(__dirname, '..', 'guest-agent'),
        env: { ...process.env, GOOS: 'windows', GOARCH: 'amd64' }
      }
    );
    const stat = fs.statSync(outExe);
    assert.ok(stat.size > 500000, 'compiled PE executable should be non-trivial');
    const hdr = fs.readFileSync(outExe).subarray(0, 2).toString('ascii');
    assert.equal(hdr, 'MZ', 'output binary must have Windows PE MZ header');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
