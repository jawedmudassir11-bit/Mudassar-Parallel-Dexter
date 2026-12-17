const test = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../electron/qemu/engine');

test('buildSnapshotCommands generates correct qemu-img snapshot arguments', () => {
  const disk = '/tmp/disk.qcow2';
  assert.deepEqual(engine.buildSnapshotCommands(disk, 'list'), ['snapshot', '-l', disk]);
  assert.deepEqual(engine.buildSnapshotCommands(disk, 'create', 'clean_install'), [
    'snapshot',
    '-c',
    'clean_install',
    disk
  ]);
  assert.deepEqual(engine.buildSnapshotCommands(disk, 'restore', 'clean_install'), [
    'snapshot',
    '-a',
    'clean_install',
    disk
  ]);
  assert.deepEqual(engine.buildSnapshotCommands(disk, 'delete', 'clean_install'), [
    'snapshot',
    '-d',
    'clean_install',
    disk
  ]);
});

test('buildSnapshotCommands throws on missing name or invalid action', () => {
  assert.throws(() => engine.buildSnapshotCommands('/tmp/d.qcow2', 'create', ''), /required/);
  assert.throws(() => engine.buildSnapshotCommands('/tmp/d.qcow2', 'bogus'), /Unsupported/);
});
