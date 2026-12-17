import React, { useEffect, useRef, useState } from 'react';
import VncCanvas from './VncCanvas';
import CreateVmModal from './CreateVmModal';
import InstallToolsModal from './InstallToolsModal';
import SharedFoldersModal from './SharedFoldersModal';
import SnapshotsView from './SnapshotsView';
import SystemSetupModal from './SystemSetupModal';
import { CameraIcon, DiscIcon, FolderIcon, UbuntuIcon, WindowsIcon } from './Icons';

function Sparkline({ values = [], stroke = '#0A84FF' }) {
  const safe = values.length > 1 ? values : [0, 0];
  const w = 220;
  const h = 44;
  const pts = safe
    .map((v, i) => {
      const x = (i / (safe.length - 1)) * w;
      const y = h - Math.max(4, Math.min(h - 3, (v / 100) * (h - 6)));
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  const fillPts = `0,${h} ${pts} ${w},${h}`;

  return (
    <svg width="100%" height={h} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none">
      <defs>
        <linearGradient id={`grad-${stroke.replace('#', '')}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={stroke} stopOpacity="0.35" />
          <stop offset="100%" stopColor={stroke} stopOpacity="0.02" />
        </linearGradient>
      </defs>
      <polygon points={fillPts} fill={`url(#grad-${stroke.replace('#', '')})`} />
      <polyline fill="none" stroke={stroke} strokeWidth="2" strokeLinejoin="round" points={pts} />
    </svg>
  );
}

export default function ControlCenter({ initialView = 'dashboard', onOpenWizard }) {
  const [vms, setVms] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [sysInfo, setSysInfo] = useState(null);
  const [depsInfo, setDepsInfo] = useState(null);
  const [showDepsModal, setShowDepsModal] = useState(false);
  const [viewSection, setViewSection] = useState(initialView); // dashboard | snapshots
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showToolsModal, setShowToolsModal] = useState(false);
  const [showSharedModal, setShowSharedModal] = useState(false);
  const [telemetryMap, setTelemetryMap] = useState({});
  const [actionErr, setActionErr] = useState('');
  const [compactNotice, setCompactNotice] = useState('');
  const [compacting, setCompacting] = useState(false);
  const [updateInfo, setUpdateInfo] = useState(null);
  const [updateDismissed, setUpdateDismissed] = useState(false);
  const [attachingIso, setAttachingIso] = useState(false);
  const selectedIdRef = useRef(null);
  selectedIdRef.current = selectedId;

  const refreshVms = async () => {
    const [list, sys, deps] = await Promise.all([
      window.mudassirAPI.listVms(),
      window.mudassirAPI.checkSystem(),
      window.mudassirAPI.checkDeps ? window.mudassirAPI.checkDeps() : Promise.resolve({ allReady: true })
    ]);
    setVms(list);
    setSysInfo(sys);
    setDepsInfo(deps);
    if (deps && deps.allReady === false) {
      setShowDepsModal(true);
    }
    const cur = selectedIdRef.current;
    if (list.length > 0 && (!cur || !list.some((v) => v.id === cur))) {
      setSelectedId(list[0].id);
    }
  };

  useEffect(() => {
    refreshVms();
    window.mudassirAPI.checkUpdate?.().then((info) => {
      if (info?.hasUpdate) setUpdateInfo(info);
    }).catch(() => {});
    const unsubState = window.mudassirAPI.onVmStateChanged((rt) => {
      setVms((prev) => prev.map((v) => (v.id === rt.vmId ? { ...v, runtime: rt } : v)));
    });
    const unsubVms = window.mudassirAPI.onVmsUpdated ? window.mudassirAPI.onVmsUpdated(() => refreshVms()) : () => {};
    const unsubUpdate = window.mudassirAPI.onUpdateAvailable ? window.mudassirAPI.onUpdateAvailable((info) => {
      if (info?.hasUpdate) setUpdateInfo(info);
    }) : () => {};
    const unsubTel = window.mudassirAPI.onTelemetry((tel) => {
      setTelemetryMap((prev) => ({ ...prev, [tel.vmId]: tel }));
    });
    const unsubNav = window.mudassirAPI.onNavigate((nav) => {
      if (nav.route === '/snapshots') setViewSection('snapshots');
      else if (nav.route === '/dashboard') setViewSection('dashboard');
      if (nav.vmId) setSelectedId(nav.vmId);
    });
    return () => {
      unsubState();
      unsubVms();
      unsubUpdate();
      unsubTel();
      unsubNav();
    };
  }, []);

  const selectedVm = vms.find((v) => v.id === selectedId) || null;
  const rt = selectedVm?.runtime || { status: 'stopped', viewMode: 'window', toolsConnected: false };
  const tel = (selectedVm && telemetryMap[selectedVm.id]) || {
    cpuPct: 0,
    ramPct: 0,
    cpuHistory: rt.cpuHistory || Array(18).fill(0),
    ramHistory: rt.ramHistory || Array(18).fill(0)
  };

  const handleStartOrStop = async () => {
    if (!selectedVm) return;
    setActionErr('');
    try {
      if (rt.status === 'running' || rt.status === 'paused') {
        await window.mudassirAPI.stopVm(selectedVm.id, false);
      } else {
        const latestDeps = window.mudassirAPI.checkDeps ? await window.mudassirAPI.checkDeps() : depsInfo;
        setDepsInfo(latestDeps);
        if (latestDeps && !latestDeps.allReady) {
          setShowDepsModal(true);
          return;
        }
        await window.mudassirAPI.startVm(selectedVm.id);
        await window.mudassirAPI.setViewMode(selectedVm.id, 'window');
      }
    } catch (e) {
      setActionErr(e.message || 'VM power operation failed');
    }
  };

  const handleOpenCreateModal = async () => {
    const latestDeps = window.mudassirAPI.checkDeps ? await window.mudassirAPI.checkDeps() : depsInfo;
    setDepsInfo(latestDeps);
    if (latestDeps && !latestDeps.allReady) {
      setShowDepsModal(true);
      return;
    }
    setShowCreateModal(true);
  };

  const handleAttachIso = async (filePath) => {
    if (!selectedVm) return;
    setActionErr('');
    setAttachingIso(true);
    try {
      const info = filePath
        ? await window.mudassirAPI.inspectIsoFile(filePath)
        : await window.mudassirAPI.pickIsoFile();
      if (info) {
        const updated = await window.mudassirAPI.updateVm(selectedVm.id, {
          isoPath: info.path,
          isoSha256: info.sha256,
          isoEjected: false,
          arch: info.detectedArch || selectedVm.arch
        });
        setVms((prev) => prev.map((v) => (v.id === updated.id ? { ...v, ...updated } : v)));
      }
    } catch (e) {
      setActionErr(e.message || 'Could not attach ISO file');
    } finally {
      setAttachingIso(false);
    }
  };

  const handleDropIsoOnVm = async (e) => {
    e.preventDefault();
    const f = e.dataTransfer?.files?.[0];
    const resolved = f ? window.mudassirAPI.getPathForFile(f) : '';
    if (!resolved) {
      setActionErr('Could not read dropped ISO path — click "Attach ISO" to select from Finder.');
      return;
    }
    await handleAttachIso(resolved);
  };

  const handleDeleteSelected = async () => {
    if (!selectedVm) return;
    if (!window.confirm(`Delete "${selectedVm.name}" and its virtual disk? This cannot be undone.`)) {
      return;
    }
    try {
      await window.mudassirAPI.deleteVm(selectedVm.id);
      const remaining = vms.filter((v) => v.id !== selectedVm.id);
      setVms(remaining);
      setSelectedId(remaining[0]?.id || null);
    } catch (e) {
      setActionErr(e.message || 'Could not delete VM');
    }
  };

  const handlePauseOrResume = async () => {
    if (!selectedVm) return;
    if (rt.status === 'paused') await window.mudassirAPI.resumeVm(selectedVm.id);
    else if (rt.status === 'running') await window.mudassirAPI.pauseVm(selectedVm.id);
  };

  const handleViewMode = async (mode) => {
    if (!selectedVm) return;
    setActionErr('');
    try {
      await window.mudassirAPI.setViewMode(selectedVm.id, mode);
    } catch (e) {
      setActionErr(e.message);
    }
  };

  const handleUpdateSelected = async (patch) => {
    if (!selectedVm) return;
    try {
      const updated = await window.mudassirAPI.updateVm(selectedVm.id, patch);
      setVms((prev) => prev.map((v) => (v.id === updated.id ? { ...v, ...updated } : v)));
    } catch (e) {
      setActionErr(e.message || 'Could not save VM settings');
    }
  };

  const handleSliderPreview = (patch) => {
    if (!selectedVm) return;
    setVms((prev) => prev.map((v) => (v.id === selectedVm.id ? { ...v, ...patch } : v)));
  };

  return (
    <div style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>
      {/* Left VM Sidebar (Figure 5 & Figure 11) */}
      <aside
        style={{
          width: 230,
          background: 'var(--bg-sidebar)',
          borderRight: '1px solid var(--border-subtle)',
          display: 'flex',
          flexDirection: 'column',
          padding: 12
        }}
      >
        <div style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '0.07em', color: 'var(--text-muted)', padding: '6px 8px 10px' }}>
          VIRTUAL MACHINES
        </div>

        <div className="scroll-y" style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
          {vms.length === 0 ? (
            <div style={{ padding: 12, fontSize: 12, color: 'var(--text-muted)', textAlign: 'center' }}>
              No VMs created yet
            </div>
          ) : (
            vms.map((vm) => {
              const active = vm.id === selectedId;
              const vStatus = vm.runtime?.status || 'stopped';
              return (
                <div
                  key={vm.id}
                  onClick={() => setSelectedId(vm.id)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    padding: '10px 10px',
                    borderRadius: 10,
                    cursor: 'pointer',
                    background: active ? 'rgba(255, 255, 255, 0.1)' : 'transparent',
                    border: active ? '1px solid rgba(255,255,255,0.12)' : '1px solid transparent'
                  }}
                >
                  {vm.osType === 'ubuntu' ? <UbuntuIcon size={20} /> : <WindowsIcon size={20} />}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {vm.name}
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)', textTransform: 'capitalize' }}>
                      {vStatus} • {Math.round((vm.ramMB || 8192) / 1024)} GB
                    </div>
                  </div>
                  <span className={`status-dot ${vStatus === 'running' ? 'dot-green' : vStatus === 'paused' ? 'dot-amber' : 'dot-gray'}`} />
                </div>
              );
            })
          )}
        </div>

        <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <button className="btn" style={{ width: '100%' }} onClick={handleOpenCreateModal}>
            + New VM
          </button>
          <button className="btn btn-sm" style={{ width: '100%', background: 'transparent' }} onClick={() => setShowDepsModal(true)}>
            System Dependencies
          </button>
          <button className="btn btn-sm" style={{ width: '100%', background: 'transparent' }} onClick={onOpenWizard}>
            Setup Wizard
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      {!selectedVm ? (
        <main style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: 36, textAlign: 'center' }}>
          <h2 style={{ margin: '0 0 8px' }}>Welcome to HyperDesk</h2>
          <p style={{ color: 'var(--text-secondary)', fontSize: 13, maxWidth: 420 }}>
            Create your first Windows 11, Windows 10, or Ubuntu Linux virtual machine using Apple Hypervisor acceleration.
          </p>
          <button className="btn btn-primary" onClick={handleOpenCreateModal} style={{ marginTop: 10 }}>
            + Create New Virtual Machine
          </button>
        </main>
      ) : viewSection === 'snapshots' ? (
        <SnapshotsView vm={selectedVm} onBackToDashboard={() => setViewSection('dashboard')} />
      ) : (
        <main className="scroll-y" style={{ flex: 1, padding: '18px 24px', display: 'flex', flexDirection: 'column', gap: 14 }}>
          {/* In-App Update Banner (Part 6) */}
          {updateInfo?.hasUpdate && !updateDismissed && (
            <div
              className="glass-card"
              style={{
                padding: '9px 14px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                borderColor: 'rgba(10, 132, 255, 0.5)',
                background: 'rgba(10, 132, 255, 0.14)'
              }}
            >
              <div style={{ fontSize: 12.5 }}>
                <strong>HyperDesk v{updateInfo.latestVersion} is available</strong>{' '}
                <span style={{ color: 'var(--text-secondary)' }}>(current v{updateInfo.currentVersion})</span>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  className="btn btn-sm btn-primary"
                  onClick={() => window.mudassirAPI.openExternal(updateInfo.downloadUrl || 'https://hyperdesk.is-a.dev')}
                >
                  Download Update
                </button>
                <button className="btn btn-sm" onClick={() => setUpdateDismissed(true)}>
                  Dismiss
                </button>
              </div>
            </div>
          )}

          {/* Low Disk Space Warning (< 10 GB free) */}
          {sysInfo?.lowDisk?.isLow && (
            <div
              className="glass-card"
              style={{
                padding: '9px 14px',
                borderColor: 'rgba(255, 159, 10, 0.5)',
                background: 'rgba(255, 159, 10, 0.12)',
                color: '#ffd180',
                fontSize: 12
              }}
            >
              {sysInfo.lowDisk.warningMessage}
            </div>
          )}

          {/* Top Header Row (Figure 5) */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <h1 style={{ margin: 0, fontSize: 22, fontWeight: 700, letterSpacing: '-0.02em' }}>{selectedVm.name}</h1>
              <span className={`pill ${rt.status === 'running' ? 'pill-green' : rt.status === 'paused' ? 'pill-amber' : 'pill-gray'}`}>
                {rt.status.toUpperCase()}
              </span>
              {rt.fallbackNotice && (
                <span className="pill pill-amber" title={rt.fallbackNotice}>
                  Notice
                </span>
              )}
            </div>

            {/* 3-Mode View Switcher */}
            <div className="segmented">
              {[
                { id: 'window', label: 'Window' },
                { id: 'fullscreen', label: 'Full Screen' },
                { id: 'coherence', label: 'Coherence' }
              ].map((m) => (
                <button
                  key={m.id}
                  className={rt.viewMode === m.id ? 'active' : ''}
                  onClick={() => handleViewMode(m.id)}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          {(actionErr || rt.fallbackNotice) && (
            <div className="glass-card" style={{ padding: '10px 14px', borderColor: 'rgba(255,69,58,0.45)', color: '#ff8a80', fontSize: 12.5, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <span>{actionErr || rt.fallbackNotice}</span>
              <button
                className="btn btn-sm"
                style={{ flexShrink: 0 }}
                onClick={() => window.mudassirAPI.openLogs?.(selectedVm?.name)}
              >
                Open Logs
              </button>
            </div>
          )}

          {/* Installer ISO Drop / Status Strip */}
          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={handleDropIsoOnVm}
            className="glass-card"
            style={{
              padding: '9px 14px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              borderStyle: selectedVm.isoPath && !selectedVm.isoEjected ? 'solid' : 'dashed',
              borderColor: selectedVm.isoCheck?.warningMessage
                ? 'rgba(255, 69, 58, 0.6)'
                : selectedVm.isoPath && !selectedVm.isoEjected
                ? 'rgba(48, 209, 88, 0.35)'
                : 'rgba(64, 156, 255, 0.5)'
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0, flex: 1 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 9, fontSize: 12, minWidth: 0 }}>
                <DiscIcon size={15} />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 600 }}>
                  {attachingIso
                    ? 'Inspecting & verifying ISO SHA-256...'
                    : selectedVm.isoPath && !selectedVm.isoEjected
                    ? `Boot ISO: ${selectedVm.isoPath.split('/').pop()}${selectedVm.isoCheck?.sizeGB ? ` (${selectedVm.isoCheck.sizeGB} GB)` : ''}`
                    : 'No Windows ISO attached — Drag & drop your .iso file here or click Attach ISO'}
                </span>
                {selectedVm.isoCheck && !selectedVm.isoCheck.warningMessage && (
                  <span className="pill pill-green">ISO-9660 Valid</span>
                )}
              </div>
              {selectedVm.isoCheck?.warningMessage && (
                <div style={{ fontSize: 11.5, color: '#ff8a80', paddingLeft: 24 }}>
                  {selectedVm.isoCheck.warningMessage}
                </div>
              )}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, color: 'var(--text-secondary)', cursor: 'pointer' }} title="Attach only Windows ISO & Unattend during OS installation">
                <input
                  type="checkbox"
                  checked={Boolean(selectedVm.cleanIsoBoot)}
                  disabled={rt.status !== 'stopped'}
                  onChange={(e) => handleUpdateSelected({ cleanIsoBoot: e.target.checked })}
                />
                ISO Only
              </label>
              <button
                className="btn btn-sm"
                disabled={rt.status !== 'stopped'}
                onClick={() => window.mudassirAPI.resetNvram(selectedVm.id)}
                title="Restore clean UEFI OVMF_VARS.fd"
              >
                Reset UEFI
              </button>
              <button className="btn btn-sm" onClick={() => handleAttachIso(null)} disabled={attachingIso || rt.status !== 'stopped'}>
                {selectedVm.isoPath && !selectedVm.isoEjected ? 'Change ISO' : 'Attach ISO...'}
              </button>
            </div>
          </div>

          {/* Live Desktop Preview Frame (Figure 5) */}
          <div
            onClick={() => rt.status === 'running' && handleViewMode('window')}
            className="glass-card"
            style={{
              height: 315,
              minHeight: 280,
              position: 'relative',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              cursor: rt.status === 'running' ? 'pointer' : 'default'
            }}
          >
            <div
              style={{
                position: 'absolute',
                top: 10,
                left: 12,
                zIndex: 4,
                background: 'rgba(15, 18, 25, 0.78)',
                border: '1px solid var(--border-subtle)',
                borderRadius: 999,
                padding: '3px 10px',
                fontSize: 11,
                fontWeight: 600
              }}
            >
              Live Preview {rt.status === 'running' ? '• Click to Open Window Mode' : ''}
            </div>
            <VncCanvas vmId={selectedVm.id} status={rt.status} fallbackNotice={rt.fallbackNotice} interactive={false} />
          </div>

          {/* Quick Action Toolbar (Figure 5) */}
          <div className="glass-card" style={{ padding: '8px 12px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <button className={`btn btn-sm ${rt.status === 'stopped' ? 'btn-primary' : 'btn-danger'}`} onClick={handleStartOrStop}>
                {rt.status === 'stopped' ? '▶ Start' : '■ Shut Down'}
              </button>
              <button className="btn btn-sm" onClick={handlePauseOrResume} disabled={rt.status === 'stopped'}>
                {rt.status === 'paused' ? '▶ Resume' : '⏸ Pause'}
              </button>
              <button className="btn btn-sm" onClick={() => setViewSection('snapshots')}>
                <CameraIcon size={14} /> Snapshots
              </button>
              <button className="btn btn-sm" onClick={() => setShowSharedModal(true)}>
                <FolderIcon size={14} /> Shared Folders
              </button>
            </div>

            <div style={{ display: 'flex', gap: 6 }}>
              <button className="btn btn-sm" onClick={() => setShowToolsModal(true)}>
                ⚙ Install HyperDesk Tools
              </button>
              <button className="btn btn-sm btn-danger" onClick={handleDeleteSelected} title="Remove VM from list">
                🗑
              </button>
            </div>
          </div>

          {compactNotice && (
            <div className="glass-card" style={{ padding: '9px 14px', borderColor: 'rgba(48,209,88,0.45)', color: 'var(--status-green)', fontSize: 12.5 }}>
              {compactNotice}
            </div>
          )}

          {/* Hardware Sliders & Telemetry Sparklines (Figure 5 Bottom Grid) */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.15fr', gap: 14 }}>
            <div className="glass-card" style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingBottom: 4, borderBottom: '1px solid var(--border-subtle)' }}>
                <div>
                  <div style={{ fontSize: 12.5, fontWeight: 600 }}>Automatic (Recommended)</div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>50% Host RAM • Host Cores − 2 + VirtIO Balloon</div>
                </div>
                <div
                  className={`mac-switch ${selectedVm.autoBalance ? 'on' : ''}`}
                  style={rt.status !== 'stopped' ? { opacity: 0.45, pointerEvents: 'none' } : undefined}
                  onClick={() => {
                    if (rt.status !== 'stopped') return;
                    const nextAuto = !selectedVm.autoBalance;
                    const patch = nextAuto && sysInfo?.autoBalanced
                      ? { autoBalance: true, ...sysInfo.autoBalanced }
                      : { autoBalance: false };
                    handleUpdateSelected(patch);
                  }}
                >
                  <div className="mac-switch-knob" />
                </div>
              </div>

              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5 }}>
                  <span style={{ fontWeight: 600 }}>RAM</span>
                  <span className="tabular" style={{ color: 'var(--text-secondary)' }}>{Math.round((selectedVm.ramMB || 8192) / 1024)} GB RAM</span>
                </div>
                <input
                  type="range"
                  className="apple-slider"
                  min={4096}
                  max={Math.max(8192, Math.min(32768, Math.floor(((sysInfo?.totalMemGB || 16) * 1024) / 2048) * 2048))}
                  step={2048}
                  value={selectedVm.ramMB || 8192}
                  disabled={rt.status !== 'stopped' || Boolean(selectedVm.autoBalance)}
                  onChange={(e) => handleSliderPreview({ ramMB: Number(e.target.value), autoBalance: false })}
                  onMouseUp={(e) => handleUpdateSelected({ ramMB: Number(e.target.value), autoBalance: false })}
                  onKeyUp={(e) => handleUpdateSelected({ ramMB: Number(e.target.value), autoBalance: false })}
                />
              </div>

              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5 }}>
                  <span style={{ fontWeight: 600 }}>CPU</span>
                  <span className="tabular" style={{ color: 'var(--text-secondary)' }}>{selectedVm.cpuCores || 4} CPU Cores</span>
                </div>
                <input
                  type="range"
                  className="apple-slider"
                  min={1}
                  max={Math.max(8, sysInfo?.cpuCount || 8)}
                  step={1}
                  value={selectedVm.cpuCores || 4}
                  disabled={rt.status !== 'stopped' || Boolean(selectedVm.autoBalance)}
                  onChange={(e) => handleSliderPreview({ cpuCores: Number(e.target.value), autoBalance: false })}
                  onMouseUp={(e) => handleUpdateSelected({ cpuCores: Number(e.target.value), autoBalance: false })}
                  onKeyUp={(e) => handleUpdateSelected({ cpuCores: Number(e.target.value), autoBalance: false })}
                />
              </div>

              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5, alignItems: 'center' }}>
                  <span style={{ fontWeight: 600 }}>Disk (Thin + TRIM)</span>
                  <span className="tabular" style={{ color: 'var(--text-secondary)' }}>{selectedVm.diskGB || 80} GB Cap</span>
                </div>
                <input
                  type="range"
                  className="apple-slider"
                  min={40}
                  max={256}
                  step={8}
                  value={selectedVm.diskGB || 80}
                  disabled
                />
                <button
                  className="btn btn-sm"
                  style={{ width: '100%', marginTop: 4 }}
                  disabled={rt.status !== 'stopped' || compacting}
                  onClick={async () => {
                    setCompacting(true);
                    setActionErr('');
                    setCompactNotice('');
                    try {
                      const res = await window.mudassirAPI.compactDisk(selectedVm.id);
                      setCompactNotice(
                        `Compacted .qcow2 safely & verified (${res.beforeMB} MB → ${res.afterMB} MB • Reclaimed ${res.reclaimedMB} MB)`
                      );
                    } catch (e) {
                      setActionErr(e.message || 'Compact disk failed');
                    } finally {
                      setCompacting(false);
                    }
                  }}
                >
                  {compacting ? 'Compacting & Verifying .qcow2...' : 'Compact Disk / Reclaim Space'}
                </button>
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="glass-card" style={{ padding: '12px 16px', flex: 1 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                  <span style={{ fontSize: 12.5, fontWeight: 600 }}>CPU Usage</span>
                  <span className="tabular" style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>{tel.cpuPct}%</span>
                </div>
                <Sparkline values={tel.cpuHistory} stroke="#0A84FF" />
              </div>

              <div className="glass-card" style={{ padding: '12px 16px', flex: 1 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                  <span style={{ fontSize: 12.5, fontWeight: 600 }}>Memory Usage</span>
                  <span className="tabular" style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                    {((tel.ramPct / 100) * ((selectedVm.ramMB || 8192) / 1024)).toFixed(1)} GB / {(selectedVm.ramMB || 8192) / 1024}.0 GB
                  </span>
                </div>
                <Sparkline values={tel.ramHistory} stroke="#30D158" />
              </div>
            </div>
          </div>
        </main>
      )}

      {showCreateModal && (
        <CreateVmModal
          sysInfo={sysInfo}
          onClose={() => setShowCreateModal(false)}
          onCreated={(vm) => {
            setShowCreateModal(false);
            setVms((prev) => [...prev, vm]);
            setSelectedId(vm.id);
          }}
        />
      )}

      {showToolsModal && selectedVm && (
        <InstallToolsModal
          vm={selectedVm}
          toolsConnected={rt.toolsConnected}
          onClose={() => setShowToolsModal(false)}
        />
      )}

      {showSharedModal && selectedVm && (
        <SharedFoldersModal
          vm={selectedVm}
          vmStatus={rt.status}
          smbdAvailable={Boolean(sysInfo)}
          onOpenDeps={() => {
            setShowSharedModal(false);
            setShowDepsModal(true);
          }}
          onSave={handleUpdateSelected}
          onClose={() => setShowSharedModal(false)}
        />
      )}

      {showDepsModal && (
        <SystemSetupModal
          deps={depsInfo}
          allowDismiss
          onDepsUpdated={(next) => {
            setDepsInfo(next);
            refreshVms();
          }}
          onClose={() => setShowDepsModal(false)}
        />
      )}
    </div>
  );
}
