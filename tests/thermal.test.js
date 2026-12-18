const fs = require('fs');
const { EventEmitter } = require('events');
const test = require('node:test');
const assert = require('node:assert/strict');
const thermalGuard = require('../electron/qemu/thermalGuard');

test('computeThermalPolicy escalates viewer FPS and telemetry cadence across nominal -> fair -> serious -> critical and battery', () => {
  const nom = thermalGuard.computeThermalPolicy({ thermalState: 'nominal', windowFocused: true });
  assert.equal(nom.viewerRefreshMs, 50);
  assert.equal(nom.telemetryIntervalMs, 1500);
  assert.equal(nom.suggestLowHeat, false);

  const fairBattery = thermalGuard.computeThermalPolicy({
    thermalState: 'fair',
    onBattery: true,
    windowFocused: true,
    profile: 'balanced'
  });
  assert.ok(fairBattery.viewerRefreshMs > 100);
  assert.equal(fairBattery.telemetryIntervalMs, 3000);

  const serious = thermalGuard.computeThermalPolicy({ thermalState: 'serious', windowFocused: true });
  assert.equal(serious.suggestLowHeat, true);
  assert.ok(serious.viewerRefreshMs >= 200);

  const critical = thermalGuard.computeThermalPolicy({ thermalState: 'critical', windowFocused: true });
  assert.equal(critical.suggestLowHeat, true);
  assert.ok(critical.viewerRefreshMs >= 400);
  assert.ok(critical.telemetryIntervalMs >= 5000);

  const hidden = thermalGuard.computeThermalPolicy({
    thermalState: 'nominal',
    windowHiddenOrMinimized: true,
    windowFocused: false
  });
  assert.ok(hidden.viewerRefreshMs >= 800);
  assert.ok(hidden.telemetryIntervalMs >= 7000);
});

test('ThermalGuard reacts to powerMonitor events and syncs taskpolicy safely with unavailable fallback', async () => {
  const fakePm = new EventEmitter();
  fakePm.getCurrentThermalState = () => 'nominal';
  fakePm.isOnBatteryPower = () => false;

  const updates = [];
  const execCalls = [];
  const guard = new thermalGuard.ThermalGuard({
    powerMonitor: fakePm,
    onPolicyChange: (snap) => updates.push(snap),
    execFileAsync: async (bin, args) => {
      execCalls.push({ bin, args });
      return { stdout: '', stderr: '' };
    },
    fsMod: {
      constants: fs.constants,
      accessSync: () => {}
    }
  });

  const initial = guard.start();
  assert.equal(initial.thermalState, 'nominal');

  fakePm.emit('thermal-state-change', 'serious');
  assert.equal(guard.getSnapshot().thermalState, 'serious');
  assert.equal(guard.getSnapshot().suggestLowHeat, true);

  fakePm.emit('on-battery');
  guard.update({ windowFocused: false, ecoMode: true });
  await guard.syncProcessQoS([4242]);
  assert.equal(execCalls.length, 1);
  assert.deepEqual(execCalls[0].args, ['-b', '-p', '4242']);

  // Fallback check when taskpolicy is missing
  const missingRes = await thermalGuard.applyTaskPolicyToPid(4242, true, {
    fsMod: {
      constants: fs.constants,
      accessSync: () => {
        throw new Error('ENOENT');
      }
    }
  });
  assert.equal(missingRes.ok, false);
  assert.equal(missingRes.fallback, true);
  guard.stop();
});
