import React, { useEffect, useRef, useState } from 'react';
import VncCanvas from './VncCanvas';
import SharedFoldersModal from './SharedFoldersModal';
import { BrandLogo, CameraIcon, DiscIcon, FolderIcon, UsbIcon } from './Icons';

export default function WindowModeView({ vmId }) {
  const [vm, setVm] = useState(null);
  const [rt, setRt] = useState({ status: 'stopped', viewMode: 'window', toolsConnected: false, fallbackNotice: null });
  const [showShared, setShowShared] = useState(false);
  const [showOobeHelper, setShowOobeHelper] = useState(false);
  const [pointerLockMode, setPointerLockMode] = useState(false);
  const [thermalInfo, setThermalInfo] = useState(null);
  const [dragHover, setDragHover] = useState(false);
  const [toast, setToast] = useState('');
  const toastTimerRef = useRef(null);

  useEffect(() => {
    const load = async () => {
      const list = await window.mudassirAPI.listVms();
      const found = list.find((v) => v.id === vmId) || list[0];
      if (found) {
        setVm(found);
        setRt(found.runtime || { status: 'stopped', viewMode: 'window', toolsConnected: false, fallbackNotice: null });
      }
      window.mudassirAPI.getThermalState?.().then((t) => t && setThermalInfo(t)).catch(() => {});
    };
    load();
    const unsub = window.mudassirAPI.onVmStateChanged((next) => {
      if (next.vmId === vmId) {
        setRt(next);
        if (next.status !== 'running') setPointerLockMode(false);
      }
    });
    const unsubVms = window.mudassirAPI.onVmsUpdated ? window.mudassirAPI.onVmsUpdated(() => load()) : () => {};
    const unsubThermal = window.mudassirAPI.onThermalStateChanged
      ? window.mudassirAPI.onThermalStateChanged((t) => setThermalInfo(t))
      : () => {};
    return () => {
      unsub();
      unsubVms();
      unsubThermal();
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, [vmId]);

  const showToast = (msg) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast(msg);
    toastTimerRef.current = setTimeout(() => setToast(''), 2800);
  };

  const handleSnapshot = async () => {
    if (!vm) return;
    let forceLive = false;
    if (rt.status === 'running') {
      const ok = window.confirm(
        'Live snapshots under Apple HVF can freeze or fail. Shut down Windows first for a reliable offline .qcow2 snapshot, or click OK to attempt a live snapshot anyway.'
      );
      if (!ok) return;
      forceLive = true;
    }
    try {
      let thumb = '';
      try {
        const c = document.querySelector('canvas');
        if (c && c.width > 0 && c.height > 0) thumb = c.toDataURL('image/jpeg', 0.6);
      } catch {
        thumb = '';
      }
      await window.mudassirAPI.createSnapshot(vm.id, `Quick Snap ${new Date().toLocaleTimeString()}`, undefined, thumb, forceLive);
      showToast('Snapshot saved to .qcow2 timeline');
    } catch (e) {
      showToast(`Snapshot failed: ${e.message || 'error'}`);
    }
  };

  const handleEjectIso = async () => {
    if (!vm) return;
    try {
      await window.mudassirAPI.ejectIso(vm.id);
      showToast('Installer ISO ejected via QMP');
    } catch (e) {
      showToast(`Eject failed: ${e.message || 'error'}`);
    }
  };

  const handleEnterCoherence = async () => {
    if (!vm) return;
    const next = await window.mudassirAPI.setViewMode(vm.id, 'coherence');
    if (next?.fallbackNotice) {
      showToast(next.fallbackNotice);
    }
  };

  const handleSendBootKey = async () => {
    if (!vm) return;
    await window.mudassirAPI.sendBootKey(vm.id);
    showToast('Sent Spacebar/Enter key to Windows bootloader');
  };

  const handleSendEsc = async () => {
    if (!vm) return;
    await window.mudassirAPI.sendKeyName(vm.id, 'esc');
    showToast('Sent ESC to UEFI Firmware / Boot Manager');
  };

  const handleBootFromIso = async () => {
    if (!vm) return;
    try {
      await window.mudassirAPI.bootFromIso(vm.id);
      showToast('Rebooting VM with ISO boot priority (bootindex=1)');
    } catch (e) {
      showToast(`Boot from ISO: ${e.message || 'failed'}`);
    }
  };

  const handleResetNvram = async () => {
    if (!vm) return;
    try {
      await window.mudassirAPI.resetNvram(vm.id);
      showToast('Reset UEFI OVMF_VARS NVRAM cleanly');
    } catch (e) {
      showToast(`Reset UEFI failed: ${e.message || 'error'}`);
    }
  };

  const handleStartOrReset = async () => {
    if (!vm) return;
    try {
      if (rt.status === 'running') {
        await window.mudassirAPI.resetVm(vm.id);
        showToast('VM restarted — click Press Any Key when prompted');
      } else {
        await window.mudassirAPI.startVm(vm.id);
      }
    } catch (e) {
      showToast(`Power error: ${e.message || 'failed'}`);
    }
  };

  const handleDropFiles = async (e) => {
    e.preventDefault();
    setDragHover(false);
    if (!vm) return;
    const files = Array.from(e.dataTransfer?.files || []);
    const paths = files.map((f) => window.mudassirAPI.getPathForFile(f)).filter(Boolean);
    if (paths.length === 0) return;
    try {
      const res = await window.mudassirAPI.dropFiles(vm.id, paths);
      const first = res.copied[0];
      showToast(
        res.openedInGuest
          ? `Copied & opened ${first} in Windows`
          : `Copied ${first} to Shared/DroppedFiles (open \\\\10.0.2.4\\qemu\\DroppedFiles in Windows)`
      );
    } catch (err) {
      showToast(`Drop failed: ${err.message || 'error'}`);
    }
  };

  return (
    <div
      className="app-shell"
      onDragOver={(e) => {
        if (e.dataTransfer?.types?.includes('Files')) {
          e.preventDefault();
          setDragHover(true);
        }
      }}
      onDragLeave={() => setDragHover(false)}
      onDrop={handleDropFiles}
    >
      <header
        style={{
          height: 46,
          minHeight: 46,
          padding: '0 14px 0 84px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          borderBottom: '1px solid var(--border-subtle)',
          background: 'rgba(20, 22, 29, 0.78)',
          backdropFilter: 'blur(20px)',
          WebkitAppRegion: 'drag'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, whiteSpace: 'nowrap' }}>
          <BrandLogo size={20} />
          <span style={{ fontSize: 13, fontWeight: 600 }}>{vm?.name || 'Windows 11'}</span>
          <span className={`pill ${rt.status === 'running' ? 'pill-green' : 'pill-amber'}`}>
            {rt.status === 'running' ? 'Apple HVF Active' : rt.status.toUpperCase()}
          </span>
          {thermalInfo && (thermalInfo.suggestLowHeat || thermalInfo.ecoMode) && (
            <span
              className={`pill ${thermalInfo.thermalState === 'critical' || thermalInfo.thermalState === 'serious' ? 'pill-red' : 'pill-amber'}`}
              title={thermalInfo.throttleReason || thermalInfo.thermalLabel}
            >
              {thermalInfo.suggestLowHeat ? thermalInfo.thermalLabel : 'Eco Active'}
            </span>
          )}
        </div>

        <div className="no-drag" style={{ display: 'flex', alignItems: 'center', gap: 5, whiteSpace: 'nowrap', overflowX: 'auto' }}>
          <button className="btn btn-sm" style={{ padding: '4px 8px', fontSize: 11.5 }} onClick={handleStartOrReset}>
            {rt.status === 'running' ? '↻ Restart' : '▶ Start'}
          </button>
          <button className="btn btn-sm" style={{ padding: '4px 8px', fontSize: 11.5 }} onClick={handleSendBootKey} disabled={rt.status !== 'running'}>
            Press Any Key
          </button>
          <button className="btn btn-sm" style={{ padding: '4px 8px', fontSize: 11.5 }} onClick={handleSendEsc} disabled={rt.status !== 'running'} title="Open UEFI Firmware Settings / Boot Manager">
            ESC
          </button>
          <button className="btn btn-sm" style={{ padding: '4px 8px', fontSize: 11.5 }} onClick={handleBootFromIso} disabled={!vm?.isoPath} title="Prioritize installer ISO boot on next boot">
            Boot ISO
          </button>
          <button
            className={`btn btn-sm ${pointerLockMode ? 'btn-primary' : ''}`}
            style={{ padding: '4px 8px', fontSize: 11.5 }}
            disabled={rt.status !== 'running'}
            onClick={() => {
              const next = !pointerLockMode;
              setPointerLockMode(next);
              showToast(next ? 'Gaming Mouse locked — press Esc or Ctrl+Cmd to release pointer' : 'Standard single-pointer handoff restored');
            }}
            title="Lock cursor for relative 3D / FPS game movement (Esc or Ctrl+Cmd releases)"
          >
            {pointerLockMode ? 'Gaming Mouse (ON)' : 'Gaming Mouse'}
          </button>
          <button
            className={`btn btn-sm ${vm?.mapCmdToCtrl ? 'btn-primary' : ''}`}
            style={{ padding: '4px 8px', fontSize: 11.5 }}
            onClick={() => vm && window.mudassirAPI.updateVm(vm.id, { mapCmdToCtrl: !vm.mapCmdToCtrl }).then(setVm)}
            title="Map Mac Cmd+C/V/X/Z/A shortcuts to Windows Ctrl shortcuts"
          >
            Cmd→Ctrl
          </button>
          <button
            className="btn btn-sm"
            style={{ padding: '4px 8px', fontSize: 11.5 }}
            onClick={() => {
              if (!vm) return;
              const nextMuted = !vm.audioDisabled;
              window.mudassirAPI.updateVm(vm.id, { audioDisabled: nextMuted }).then((u) => {
                setVm(u);
                showToast(
                  rt.status === 'running'
                    ? `VM audio ${nextMuted ? 'muted' : 'enabled'} (takes effect on next VM restart)`
                    : `VM audio ${nextMuted ? 'disabled' : 'enabled'}`
                );
              });
            }}
            title="Toggle QEMU CoreAudio output (helps avoid audio crackling under load)"
          >
            {vm?.audioDisabled ? 'Audio: Muted' : 'Audio: On'}
          </button>
          <button
            className="btn btn-sm"
            style={{ padding: '4px 8px', fontSize: 11.5 }}
            onClick={() => setShowOobeHelper(!showOobeHelper)}
            disabled={rt.status !== 'running'}
            title="Skip Microsoft Account during Windows 11 OOBE"
          >
            Local Account
          </button>
          <button className="btn btn-sm" style={{ padding: '4px 8px', fontSize: 11.5 }} onClick={() => setShowShared(true)}>
            <FolderIcon size={12} /> Settings &amp; USB
          </button>
          <button className="btn btn-sm" style={{ padding: '4px 8px', fontSize: 11.5 }} onClick={handleSnapshot}>
            <CameraIcon size={12} /> Snapshot
          </button>
          <button className="btn btn-sm" style={{ padding: '4px 8px', fontSize: 11.5 }} onClick={handleEjectIso}>
            <DiscIcon size={12} /> Eject ISO
          </button>
          <button className="btn btn-sm btn-primary" style={{ borderRadius: 999, padding: '4px 11px', fontSize: 11.5 }} onClick={handleEnterCoherence}>
            Coherence (⌃⌘C)
          </button>
        </div>
      </header>

      {toast && (
        <div
          style={{
            position: 'fixed',
            top: 58,
            right: 16,
            zIndex: 50,
            background: 'rgba(18, 22, 32, 0.92)',
            border: '1px solid var(--status-green)',
            padding: '8px 14px',
            borderRadius: 9,
            fontSize: 12,
            color: 'var(--status-green)'
          }}
        >
          {toast}
        </div>
      )}

      {showOobeHelper && (
        <div
          className="glass-card"
          style={{
            position: 'fixed',
            top: 56,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 60,
            padding: '12px 16px',
            maxWidth: 480,
            background: 'rgba(20, 23, 33, 0.96)',
            borderColor: 'rgba(10, 132, 255, 0.5)'
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
            <strong style={{ fontSize: 13 }}>Windows 11 Local Account Helper (Skip MS Account)</strong>
            <button className="btn btn-sm" onClick={() => setShowOobeHelper(false)}>Close</button>
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', lineHeight: 1.45, marginBottom: 8 }}>
            At Windows 11 Network/Account setup: click <strong>1. Send Shift+F10</strong> to open Command Prompt, then click <strong>2. Run OOBE\BYPASSNRO</strong>. (Post-install VirtIO drivers on CD: <code>NetKVM\w11\amd64</code> &amp; <code>Balloon\w11\amd64</code>.)
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              className="btn btn-sm btn-primary"
              onClick={async () => {
                await window.mudassirAPI.sendOobeBypass(vm.id, 'shift-f10');
                showToast('Sent Shift+F10 to open Windows Setup terminal');
              }}
            >
              1. Send Shift+F10
            </button>
            <button
              className="btn btn-sm"
              onClick={async () => {
                await window.mudassirAPI.sendOobeBypass(vm.id, 'bypassnro');
                showToast('Sent OOBE\\BYPASSNRO + Enter');
              }}
            >
              2. Type OOBE\BYPASSNRO + Enter
            </button>
          </div>
        </div>
      )}

      {dragHover && (
        <div
          style={{
            position: 'fixed',
            inset: 14,
            top: 56,
            zIndex: 70,
            borderRadius: 14,
            border: '2px dashed #409cff',
            background: 'rgba(10, 132, 255, 0.16)',
            backdropFilter: 'blur(6px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            pointerEvents: 'none',
            fontSize: 16,
            fontWeight: 700
          }}
        >
          Drop files to copy to Shared/DroppedFiles &amp; open in Windows
        </div>
      )}

      <main style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <VncCanvas
          vmId={vmId}
          status={rt.status}
          fallbackNotice={rt.fallbackNotice}
          pointerLockMode={pointerLockMode}
          onPointerLockChange={setPointerLockMode}
          mapCmdToCtrl={Boolean(vm?.mapCmdToCtrl)}
          toolsConnected={Boolean(rt.toolsConnected)}
          interactive
        />
      </main>

      {showShared && vm && (
        <SharedFoldersModal
          vm={vm}
          vmStatus={rt.status}
          onSave={async (patch) => {
            const updated = await window.mudassirAPI.updateVm(vm.id, patch);
            setVm(updated);
          }}
          onClose={() => setShowShared(false)}
        />
      )}
    </div>
  );
}
