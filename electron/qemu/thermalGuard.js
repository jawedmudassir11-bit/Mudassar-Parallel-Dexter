const fs = require('fs');
const { execFile } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);

const TASKPOLICY_BIN = '/usr/sbin/taskpolicy';

const THERMAL_LABELS = {
  nominal: 'Cool / Nominal',
  fair: 'Warm / Fair',
  serious: 'Hot / Serious',
  critical: 'Critical'
};

function computeThermalPolicy({
  thermalState = 'nominal',
  speedLimitPct = 100,
  onBattery = false,
  windowFocused = true,
  windowHiddenOrMinimized = false,
  ecoMode = false,
  profile = 'balanced'
}) {
  const normState = THERMAL_LABELS[thermalState] ? thermalState : 'nominal';
  const speed = Number.isFinite(Number(speedLimitPct)) ? Number(speedLimitPct) : 100;
  const hot = normState === 'serious' || normState === 'critical' || speed < 100;
  const isPerfOverride = profile === 'performance' && !hot;

  let viewerRefreshMs = 50; // 20 fps active foreground crisp default
  let telemetryIntervalMs = 1500;
  let throttleReason = '';

  if (windowHiddenOrMinimized) {
    viewerRefreshMs = 900;
    telemetryIntervalMs = 8000;
    throttleReason = 'VM window hidden/minimized — background power save';
  } else if (!windowFocused) {
    viewerRefreshMs = onBattery || ecoMode || hot ? 600 : 350;
    telemetryIntervalMs = onBattery || hot ? 7000 : 5000;
    throttleReason = 'Unfocused — reduced viewer/polling overhead';
  } else if (normState === 'critical') {
    viewerRefreshMs = 400;
    telemetryIntervalMs = 5000;
    throttleReason = 'Critical macOS thermal state — aggressive throttling active';
  } else if (normState === 'serious' || speed < 100) {
    viewerRefreshMs = 220;
    telemetryIntervalMs = 3500;
    throttleReason = speed < 100
      ? `macOS CPU speed limit at ${speed}% — reducing viewer FPS`
      : 'Serious macOS thermal state — reducing viewer FPS';
  } else if (ecoMode || (onBattery && !isPerfOverride) || profile === 'battery') {
    viewerRefreshMs = ecoMode ? 120 : 140;
    telemetryIntervalMs = 3000;
    throttleReason = ecoMode
      ? 'Eco / Low Heat Mode active'
      : 'Battery Saver pacing active';
  }

  const shouldBackgroundQoS = Boolean(
    !windowFocused && (ecoMode || onBattery || hot)
  );

  return {
    thermalState: normState,
    thermalLabel: THERMAL_LABELS[normState],
    speedLimitPct: speed,
    onBattery: Boolean(onBattery),
    windowFocused: Boolean(windowFocused),
    windowHiddenOrMinimized: Boolean(windowHiddenOrMinimized),
    ecoMode: Boolean(ecoMode),
    profile,
    viewerRefreshMs,
    telemetryIntervalMs,
    shouldBackgroundQoS,
    suggestLowHeat: hot,
    throttleReason
  };
}

function checkTaskPolicyAvailable(fsMod = fs, binPath = TASKPOLICY_BIN) {
  try {
    fsMod.accessSync(binPath, fsMod.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function applyTaskPolicyToPid(pid, background = false, opts = {}) {
  const numPid = Number(pid);
  if (!Number.isInteger(numPid) || numPid <= 1) {
    return { ok: false, applied: false, reason: 'invalid-pid' };
  }
  const fsMod = opts.fsMod || fs;
  const binPath = opts.taskpolicyBin || TASKPOLICY_BIN;
  const runner = opts.execFileAsync || execFileAsync;

  if (!checkTaskPolicyAvailable(fsMod, binPath)) {
    return { ok: false, applied: false, reason: 'taskpolicy-unavailable', fallback: true };
  }

  const flag = background ? '-b' : '-B';
  try {
    await runner(binPath, [flag, '-p', String(numPid)], { timeout: 2500 });
    return { ok: true, applied: true, mode: background ? 'background' : 'normal', pid: numPid };
  } catch (err) {
    return { ok: false, applied: false, reason: err.message || 'taskpolicy-failed', fallback: true };
  }
}

class ThermalGuard {
  constructor({ powerMonitor, onPolicyChange, execFileAsync: customExec, fsMod } = {}) {
    this.powerMonitor = powerMonitor || null;
    this.onPolicyChange = typeof onPolicyChange === 'function' ? onPolicyChange : () => {};
    this.execFileAsync = customExec || execFileAsync;
    this.fsMod = fsMod || fs;

    this.state = {
      thermalState: 'nominal',
      speedLimitPct: 100,
      onBattery: false,
      windowFocused: true,
      windowHiddenOrMinimized: false,
      ecoMode: false,
      profile: 'balanced'
    };
    this._listeners = [];
    this._pidQosState = new Map();
  }

  start() {
    const pm = this.powerMonitor;
    if (!pm) return this.getSnapshot();

    try {
      if (typeof pm.getCurrentThermalState === 'function') {
        const cur = pm.getCurrentThermalState();
        if (cur && THERMAL_LABELS[cur]) this.state.thermalState = cur;
      }
    } catch {
      // Safe non-macOS fallback
    }
    try {
      if (typeof pm.isOnBatteryPower === 'function') {
        this.state.onBattery = Boolean(pm.isOnBatteryPower());
      }
    } catch {
      // Safe fallback
    }

    const bind = (evt, fn) => {
      if (typeof pm.on === 'function') {
        pm.on(evt, fn);
        this._listeners.push([evt, fn]);
      }
    };

    bind('thermal-state-change', (_evOrState, maybeState) => {
      const next = typeof _evOrState === 'string' ? _evOrState : maybeState?.state || _evOrState?.state;
      if (next && THERMAL_LABELS[next]) {
        this.update({ thermalState: next });
      } else if (typeof pm.getCurrentThermalState === 'function') {
        try {
          this.update({ thermalState: pm.getCurrentThermalState() });
        } catch {
          // ignore
        }
      }
    });

    bind('speed-limit-change', (_evOrObj, maybeObj) => {
      const limit =
        typeof _evOrObj === 'number'
          ? _evOrObj
          : typeof _evOrObj?.limit === 'number'
          ? _evOrObj.limit
          : typeof maybeObj?.limit === 'number'
          ? maybeObj.limit
          : 100;
      this.update({ speedLimitPct: limit });
    });

    bind('on-battery', () => this.update({ onBattery: true }));
    bind('on-ac', () => this.update({ onBattery: false }));

    return this.getSnapshot();
  }

  stop() {
    const pm = this.powerMonitor;
    if (pm && typeof pm.removeListener === 'function') {
      for (const [evt, fn] of this._listeners) {
        pm.removeListener(evt, fn);
      }
    }
    this._listeners = [];
    this._pidQosState.clear();
  }

  update(patch = {}) {
    Object.assign(this.state, patch);
    const snap = this.getSnapshot();
    this.onPolicyChange(snap);
    return snap;
  }

  getSnapshot() {
    return {
      ...computeThermalPolicy(this.state),
      taskpolicyAvailable: checkTaskPolicyAvailable(this.fsMod)
    };
  }

  async syncProcessQoS(pids = []) {
    const policy = this.getSnapshot();
    const targetBg = policy.shouldBackgroundQoS;
    const results = [];
    for (const pid of pids) {
      if (!pid || pid <= 1) continue;
      if (this._pidQosState.get(pid) === targetBg) continue;
      const res = await applyTaskPolicyToPid(pid, targetBg, {
        execFileAsync: this.execFileAsync,
        fsMod: this.fsMod
      });
      if (res.ok) {
        this._pidQosState.set(pid, targetBg);
      }
      results.push(res);
    }
    return results;
  }

  forgetPid(pid) {
    this._pidQosState.delete(pid);
  }
}

module.exports = {
  THERMAL_LABELS,
  TASKPOLICY_BIN,
  computeThermalPolicy,
  checkTaskPolicyAvailable,
  applyTaskPolicyToPid,
  ThermalGuard
};
