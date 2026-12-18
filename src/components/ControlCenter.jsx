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

function formatBytes(bytes = 0) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '0 MB';
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`;
  return `${Math.round((n / 1024 ** 2) * 10) / 10} MB`;
}

export default function ControlCenter({ initialView = 'dashboard', onOpenWizard }) {
  const [vms, setVms] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [sysInfo, setSysInfo] = useState(null);
  const [depsInfo, setDepsInfo] = useState(null);
  const [showDepsModal, setShowDepsModal] = useState(false);
  const [viewSection, setViewSection] = useState(initialView);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showToolsModal, setShowToolsModal] = useState(false);
  const [showSharedModal, setShowSharedModal] = useState(false);
  const [telemetryMap, setTelemetryMap] = useState({});
  const [storageInfo, setStorageInfo] = useState(null);
  const [actionErr, setActionErr] = useState('');
  const [compactNotice, setCompactNotice] = useState('');
  const [compacting, setCompacting] = useState(false);
  const [updateInfo, setUpdateInfo] = useState(null);
  const [updateDismissed, setUpdateDismissed] = useState(false);
  const [showUpdateModal, setShowUpdateModal] = useState(false);
  const [updateProgress, setUpdateProgress] = useState(null);
  const [updateStateMsg, setUpdateStateMsg] = useState('');
  const [updateCheckStatus, setUpdateCheckStatus] = useState('');
  const [updatingNow, setUpdatingNow] = useState(false);
  const [attachingIso, setAttachingIso] = useState(false);
  const [thermalInfo, setThermalInfo] = useState(null);
  const [thermalDismissed, setThermalDismissed] = useState(false);
  const selectedIdRef = useRef(null);
  selectedIdRef.current = selectedId;

  const refreshStorage = async (vmId) => {
    if (!vmId || !window.mudassirAPI.getStorageInfo) return;
    try {
      const info = await window.mudassirAPI.getStorageInfo(vmId);
      setStorageInfo(info);
    } catch {
      // ignore storage info errors
    }
  };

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
    const nextSelected = list.length > 0 && (!cur || !list.some((v) => v.id === cur)) ? list[0].id : cur;
    if (nextSelected && nextSelected !== cur) {
      setSelectedId(nextSelected);
    }
    if (nextSelected) {
      refreshStorage(nextSelected);
    }
  };

  useEffect(() => {
    refreshVms();
    window.mudassirAPI.getThermalState?.().then((t) => t && setThermalInfo(t)).catch(() => {});
    window.mudassirAPI.checkUpdate?.(false).then((info) => {
      if (info?.hasUpdate) setUpdateInfo(info);
    }).catch(() => {});

    const unsubState = window.mudassirAPI.onVmStateChanged((rt) => {
      setVms((prev) => prev.map((v) => (v.id === rt.vmId ? { ...v, runtime: rt } : v)));
    });
    const unsubThermal = window.mudassirAPI.onThermalStateChanged
      ? window.mudassirAPI.onThermalStateChanged((t) => {
          setThermalInfo(t);
          if (t?.suggestLowHeat) setThermalDismissed(false);
        })
      : () => {};
    const unsubVms = window.mudassirAPI.onVmsUpdated ? window.mudassirAPI.onVmsUpdated(() => refreshVms()) : () => {};
    const unsubUpdate = window.mudassirAPI.onUpdateAvailable
      ? window.mudassirAPI.onUpdateAvailable((info) => {
          if (info?.hasUpdate) {
            setUpdateInfo(info);
            setUpdateDismissed(false);
          }
        })
      : () => {};
    const unsubUpdateProg = window.mudassirAPI.onUpdateProgress
      ? window.mudassirAPI.onUpdateProgress((prog) => setUpdateProgress(prog))
      : () => {};
    const unsubUpdateState = window.mudassirAPI.onUpdateState
      ? window.mudassirAPI.onUpdateState((st) => {
          if (st?.message) setUpdateStateMsg(st.message);
        })
      : () => {};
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
      unsubThermal();
      unsubVms();
      unsubUpdate();
      unsubUpdateProg();
      unsubUpdateState();
      unsubTel();
      unsubNav();
    };
  }, []);

  useEffect(() => {
    if (selectedId) refreshStorage(selectedId);
  }, [selectedId]);

  const selectedVm = vms.find((v) => v.id === selectedId) || null;
  const rt = selectedVm?.runtime || { status: 'stopped', viewMode: 'window', toolsConnected: false };
  const tel = (selectedVm && telemetryMap[selectedVm.id]) || {
    cpuPct: 0,
    ramPct: 0,
    hostCpuPct: 0,
    hostRamPct: 0,
    hostFreeGB: sysInfo?.freeDiskGB || 0,
    balloonActive: false,
    cpuHistory: rt.cpuHistory || Array(18).fill(0),
    ramHistory: rt.ramHistory || Array(18).fill(0)
  };

  const physCores = sysInfo?.physicalCpuCount || sysInfo?.cpuCount || 8;
  const ramMaxMB = Math.max(8192, Math.min(24576, Math.floor(((sysInfo?.totalMemGB || 16) * 1024) / 2048) * 2048));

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
          bootFromDiskFirst: false,
          arch: info.detectedArch || selectedVm.arch
        });
        setVms((prev) => prev.map((v) => (v.id === updated.id ? { ...v, ...updated } : v)));
        refreshStorage(selectedVm.id);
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

  const handleManualUpdateCheck = async () => {
    setUpdateCheckStatus('Checking for updates...');
    try {
      const res = await window.mudassirAPI.checkUpdate?.(true);
      if (res?.offline) {
        setUpdateCheckStatus('Offline — skipped update check.');
      } else if (res?.hasUpdate || res?.rawHasUpdate) {
        setUpdateInfo({ ...res, hasUpdate: true });
        setUpdateDismissed(false);
        setShowUpdateModal(true);
        setUpdateCheckStatus('');
      } else {
        setUpdateCheckStatus(`HyperDesk v${res?.currentVersion || '1.0.0'} is up to date.`);
      }
    } catch (e) {
      setUpdateCheckStatus(`Check failed: ${e.message}`);
    }
    setTimeout(() => setUpdateCheckStatus(''), 4000);
  };

  const handleInstallUpdateNow = async () => {
    setUpdatingNow(true);
    setUpdateStateMsg('');
    try {
      await window.mudassirAPI.downloadAndInstallUpdate?.();
    } catch (e) {
      setUpdateStateMsg(`Update blocked/failed: ${e.message}`);
      setUpdatingNow(false);
    }
  };

  const handleDiagnosticFix = async (fixAction) => {
    if (!selectedVm || !fixAction) return;
    if (fixAction === 'openDeps') {
      setShowDepsModal(true);
      return;
    }
    try {
      setActionErr('');
      await window.mudassirAPI.executeFix?.(selectedVm.id, fixAction);
      refreshVms();
    } catch (e) {
      setActionErr(e.message || 'Fix action failed');
    }
  };

  const controller = selectedVm?.storageController || (selectedVm?.osType === 'ubuntu' ? 'virtio-scsi' : 'sata');
  const activeProfile = selectedVm?.resourceProfile || (selectedVm?.autoBalance !== false ? 'balanced' : 'manual');

  return (
    <div style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>
      {/* Left VM Sidebar */}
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
          <button className="btn btn-sm" style={{ width: '100%', background: 'transparent' }} onClick={handleManualUpdateCheck}>
            Check for Updates
          </button>
          <button className="btn btn-sm" style={{ width: '100%', background: 'transparent' }} onClick={onOpenWizard}>
            Setup Wizard
          </button>
          {updateCheckStatus && (
            <div style={{ fontSize: 10.5, color: 'var(--text-secondary)', textAlign: 'center', paddingTop: 2 }}>
              {updateCheckStatus}
            </div>
          )}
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
        <SnapshotsView vm={selectedVm} vmStatus={rt.status} onBackToDashboard={() => setViewSection('dashboard')} />
      ) : (
        <main className="scroll-y" style={{ flex: 1, padding: '18px 24px', display: 'flex', flexDirection: 'column', gap: 14 }}>
          {/* In-App Automatic Update Banner */}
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
                <button className="btn btn-sm btn-primary" onClick={() => setShowUpdateModal(true)}>
                  Download &amp; Install Now
                </button>
                <button className="btn btn-sm" onClick={() => setUpdateDismissed(true)}>
                  Later
                </button>
              </div>
            </div>
          )}

          {/* Thermal Guard Warning Toast / Banner */}
          {thermalInfo?.suggestLowHeat && !thermalDismissed && (
            <div
              className="glass-card"
              style={{
                padding: '9px 14px',
                borderColor: 'rgba(255, 69, 58, 0.5)',
                background: 'rgba(255, 69, 58, 0.14)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                fontSize: 12,
                color: '#ffb4aa'
              }}
            >
              <div>
                <strong>Thermal Guard ({thermalInfo.thermalLabel}):</strong>{' '}
                {thermalInfo.throttleReason || 'High Mac temperature detected.'} Consider switching to Eco / Battery Saver or pausing idle VMs.
              </div>
              <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                <button
                  className="btn btn-sm btn-primary"
                  onClick={() => {
                    window.mudassirAPI.setEcoMode?.(true);
                    handleUpdateSelected({ ecoMode: true });
                    setThermalDismissed(true);
                  }}
                >
                  Enable Eco Mode
                </button>
                {rt.status === 'running' && (
                  <button
                    className="btn btn-sm"
                    onClick={() => window.mudassirAPI.pauseVm(selectedVm.id)}
                  >
                    Pause VM
                  </button>
                )}
                <button className="btn btn-sm" onClick={() => setThermalDismissed(true)}>
                  Dismiss
                </button>
              </div>
            </div>
          )}

          {/* Optional smbd notice banner (non-blocking) */}
          {(rt.smbdNotice || (depsInfo && depsInfo.smbdNotice && !depsInfo.smbd)) && (
            <div
              className="glass-card"
              style={{
                padding: '8px 14px',
                borderColor: 'rgba(255, 255, 255, 0.14)',
                fontSize: 11.5,
                color: 'var(--text-secondary)'
              }}
            >
              {rt.smbdNotice || depsInfo.smbdNotice}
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

          {/* Existing unbooted Windows 11 VirtIO-SCSI upgrade prompt */}
          {selectedVm.osType === 'windows11' && controller === 'virtio-scsi' && rt.status === 'stopped' && (
            <div
              className="glass-card"
              style={{
                padding: '9px 14px',
                borderColor: 'rgba(255, 159, 10, 0.5)',
                background: 'rgba(255, 159, 10, 0.12)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                fontSize: 12,
                color: '#ffd180'
              }}
            >
              <span>
                This Windows 11 VM is set to VirtIO-SCSI (`vioscsi`), which can crash Setup at disk selection. Switch to native SATA/AHCI for driver-free installation.
              </span>
              <button
                className="btn btn-sm btn-primary"
                style={{ flexShrink: 0 }}
                onClick={() => handleUpdateSelected({ storageController: 'sata' })}
              >
                Switch Controller to SATA/AHCI
              </button>
            </div>
          )}

          {/* Top Header Row */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <h1 style={{ margin: 0, fontSize: 22, fontWeight: 700, letterSpacing: '-0.02em' }}>{selectedVm.name}</h1>
              <span className={`pill ${rt.status === 'running' ? 'pill-green' : rt.status === 'paused' ? 'pill-amber' : 'pill-gray'}`}>
                {rt.status.toUpperCase()}
              </span>
              {thermalInfo && (
                <span
                  className={`pill ${
                    thermalInfo.thermalState === 'critical' || thermalInfo.thermalState === 'serious'
                      ? 'pill-red'
                      : thermalInfo.thermalState === 'fair' || thermalInfo.onBattery
                      ? 'pill-amber'
                      : 'pill-green'
                  }`}
                  title={thermalInfo.throttleReason || `Viewer ${thermalInfo.viewerRefreshMs}ms / Telemetry ${thermalInfo.telemetryIntervalMs}ms`}
                >
                  {thermalInfo.thermalLabel}{thermalInfo.onBattery ? ' • Battery' : ''}{selectedVm.ecoMode ? ' • Eco' : ''}
                </span>
              )}
              {selectedVm.safeInstallMode && <span className="pill pill-blue">Safe Install Mode</span>}
              {selectedVm.safeGraphicsMode && <span className="pill pill-blue">Safe Graphics</span>}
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

          {/* Human-Readable Diagnostic / Error Card with 1-Click Fix */}
          {(actionErr || rt.diagnostic || rt.fallbackNotice) && (
            <div
              className="glass-card"
              style={{
                padding: '10px 14px',
                borderColor: 'rgba(255,69,58,0.45)',
                color: '#ff8a80',
                fontSize: 12.5,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10
              }}
            >
              <div>
                {rt.diagnostic?.title && <div style={{ fontWeight: 700, marginBottom: 2 }}>{rt.diagnostic.title}</div>}
                <div>{actionErr || rt.diagnostic?.message || rt.fallbackNotice}</div>
              </div>
              <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
                {rt.diagnostic?.fixAction && rt.diagnostic.fixAction !== 'openLogs' && (
                  <button
                    className="btn btn-sm btn-primary"
                    onClick={() => handleDiagnosticFix(rt.diagnostic.fixAction)}
                  >
                    {rt.diagnostic.fixLabel}
                  </button>
                )}
                <button
                  className="btn btn-sm"
                  onClick={() => window.mudassirAPI.openLogs?.(selectedVm?.name)}
                >
                  Open Logs
                </button>
              </div>
            </div>
          )}

          {/* Installer ISO Drop / UEFI Controls Strip */}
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
                    ? `ISO: ${selectedVm.isoPath.split('/').pop()}${selectedVm.bootFromDiskFirst ? ' (Disk First)' : ' (Boot First)'}`
                    : 'No Windows ISO attached — Drag & drop .iso here or click Attach ISO'}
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
              {selectedVm.isoPath && (
                <button
                  className="btn btn-sm"
                  onClick={() => window.mudassirAPI.bootFromIso?.(selectedVm.id)}
                  title="Prioritize installer ISO ahead of virtual disk on boot"
                >
                  Boot from ISO
                </button>
              )}
              <button
                className="btn btn-sm"
                disabled={rt.status !== 'stopped'}
                onClick={() => window.mudassirAPI.resetNvram(selectedVm.id)}
                title="Restore clean UEFI OVMF_VARS"
              >
                Reset UEFI
              </button>
              <button className="btn btn-sm" onClick={() => handleAttachIso(null)} disabled={attachingIso || rt.status !== 'stopped'}>
                {selectedVm.isoPath && !selectedVm.isoEjected ? 'Change ISO' : 'Attach ISO...'}
              </button>
            </div>
          </div>

          {/* Live Desktop Preview Frame */}
          <div
            onClick={() => rt.status === 'running' && handleViewMode('window')}
            className="glass-card"
            style={{
              height: 295,
              minHeight: 255,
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

          {/* Quick Action Toolbar */}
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
                <FolderIcon size={14} /> Settings &amp; Folders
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

          {/* Usage Profiles, Storage Management & Live Host/VM Meters */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.15fr', gap: 14 }}>
            <div className="glass-card" style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingBottom: 6, borderBottom: '1px solid var(--border-subtle)' }}>
                <div>
                  <div style={{ fontSize: 12.5, fontWeight: 600 }}>Computer Usage Profile</div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    {physCores} physical CPU cores • Balloon:{' '}
                    {tel.balloonDriverReported
                      ? `Active (${tel.balloonActualMB} MB)`
                      : 'Standby (VirtIO may not report freed pages)'}
                  </div>
                </div>
                <select
                  value={activeProfile}
                  disabled={rt.status !== 'stopped'}
                  onChange={(e) => {
                    const p = e.target.value;
                    if (p === 'manual') {
                      handleUpdateSelected({ autoBalance: false, resourceProfile: 'manual' });
                    } else {
                      const spec = sysInfo?.profilePresets?.[p] || sysInfo?.autoBalanced;
                      handleUpdateSelected({
                        autoBalance: true,
                        resourceProfile: p,
                        ramMB: spec?.ramMB || selectedVm.ramMB,
                        cpuCores: spec?.cpuCores || selectedVm.cpuCores
                      });
                    }
                  }}
                  style={{
                    background: 'rgba(15, 18, 25, 0.85)',
                    color: '#fff',
                    border: '1px solid var(--border-subtle)',
                    borderRadius: 8,
                    padding: '4px 8px',
                    fontSize: 11.5
                  }}
                >
                  <option value="balanced">Balanced (Automatic)</option>
                  <option value="battery">Productivity / Battery Saver</option>
                  <option value="performance">High Performance (Games &amp; 3D)</option>
                  <option value="manual">Manual Sliders</option>
                </select>
              </div>

              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                  <span style={{ fontWeight: 600 }}>RAM Allocation</span>
                  <span className="tabular" style={{ color: 'var(--text-secondary)' }}>{Math.round((selectedVm.ramMB || 8192) / 1024)} GB RAM</span>
                </div>
                <input
                  type="range"
                  className="apple-slider"
                  min={4096}
                  max={ramMaxMB}
                  step={2048}
                  value={selectedVm.ramMB || 8192}
                  disabled={rt.status !== 'stopped' || activeProfile !== 'manual'}
                  onChange={(e) => handleSliderPreview({ ramMB: Number(e.target.value), autoBalance: false, resourceProfile: 'manual' })}
                  onMouseUp={(e) => handleUpdateSelected({ ramMB: Number(e.target.value), autoBalance: false, resourceProfile: 'manual' })}
                />
              </div>

              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                  <span style={{ fontWeight: 600 }}>CPU Cores (Physical Cap)</span>
                  <span className="tabular" style={{ color: 'var(--text-secondary)' }}>{selectedVm.cpuCores || 4} / {physCores} Cores</span>
                </div>
                <input
                  type="range"
                  className="apple-slider"
                  min={2}
                  max={Math.max(2, physCores)}
                  step={1}
                  value={Math.min(selectedVm.cpuCores || 4, Math.max(2, physCores))}
                  disabled={rt.status !== 'stopped' || activeProfile !== 'manual'}
                  onChange={(e) => handleSliderPreview({ cpuCores: Number(e.target.value), autoBalance: false, resourceProfile: 'manual' })}
                  onMouseUp={(e) => handleUpdateSelected({ cpuCores: Number(e.target.value), autoBalance: false, resourceProfile: 'manual' })}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12, paddingTop: 2, flexWrap: 'wrap', gap: 8 }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={Boolean(selectedVm.ecoMode)}
                    onChange={(e) => {
                      const val = e.target.checked;
                      window.mudassirAPI.setEcoMode?.(val);
                      handleUpdateSelected({ ecoMode: val });
                    }}
                  />
                  Eco / Low Heat
                </label>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={Boolean(selectedVm.autoPauseIdle)}
                    onChange={(e) => handleUpdateSelected({ autoPauseIdle: e.target.checked })}
                  />
                  Auto-Pause Hidden
                </label>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: rt.status === 'stopped' ? 'pointer' : 'not-allowed', color: 'var(--text-secondary)' }}>
                  <input
                    type="checkbox"
                    disabled={rt.status !== 'stopped'}
                    checked={Boolean(selectedVm.safeGraphicsMode)}
                    onChange={(e) => handleUpdateSelected({ safeGraphicsMode: e.target.checked })}
                  />
                  Safe Graphics
                </label>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: rt.status === 'stopped' ? 'pointer' : 'not-allowed', color: 'var(--text-secondary)' }}>
                  <input
                    type="checkbox"
                    disabled={rt.status !== 'stopped'}
                    checked={Boolean(selectedVm.safeInstallMode)}
                    onChange={(e) => handleUpdateSelected({ safeInstallMode: e.target.checked })}
                  />
                  Safe Install
                </label>
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {/* Live Mac Host vs VM Meters */}
              <div className="glass-card" style={{ padding: '11px 15px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                  <span style={{ fontSize: 12.5, fontWeight: 600 }}>CPU Usage (VM vs Mac Host)</span>
                  <span className="tabular" style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                    VM {tel.cpuPct}% • Mac {tel.hostCpuPct ?? 0}%
                  </span>
                </div>
                <Sparkline values={tel.cpuHistory} stroke="#0A84FF" />
              </div>

              <div className="glass-card" style={{ padding: '11px 15px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                  <span style={{ fontSize: 12.5, fontWeight: 600 }}>Memory &amp; SSD Space</span>
                  <span className="tabular" style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                    Mac RAM {tel.hostRamPct ?? 0}% • Free {tel.hostFreeGB ?? sysInfo?.freeDiskGB ?? 0} GB
                  </span>
                </div>
                <Sparkline values={tel.ramHistory} stroke="#30D158" />
              </div>
            </div>
          </div>

          {/* Parallels-Style Smart Storage Reclamation Card */}
          <div className="glass-card" style={{ padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <div>
                <div style={{ fontSize: 13, fontWeight: 700 }}>
                  Smart Thin Storage ({controller.toUpperCase()} + TRIM/UNMAP)
                </div>
                <div className="tabular" style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 2 }}>
                  Actual on Mac: <strong>{formatBytes(storageInfo?.actualBytes)}</strong> • Virtual Max:{' '}
                  <strong>{formatBytes(storageInfo?.virtualBytes || (selectedVm.diskGB || 80) * 1024 ** 3)}</strong> •{' '}
                  Reclaimable: <strong>{formatBytes(storageInfo?.estimatedReclaimableBytes)}</strong>
                  {storageInfo?.snapshotCount > 0 && ` • Snapshots: ${storageInfo.snapshotCount} (${formatBytes(storageInfo.snapshotsBytes)})`}
                  {storageInfo?.isoSizeBytes > 0 && ` • ISO: ${formatBytes(storageInfo.isoSizeBytes)}`}
                </div>
              </div>

              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  className="btn btn-sm btn-primary"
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
                      refreshStorage(selectedVm.id);
                    } catch (e) {
                      setActionErr(e.message || 'Compact disk failed');
                    } finally {
                      setCompacting(false);
                    }
                  }}
                >
                  {compacting ? 'Compacting...' : 'Reclaim / Compact Disk'}
                </button>
                {selectedVm.isoPath && (
                  <button
                    className="btn btn-sm"
                    disabled={rt.status !== 'stopped'}
                    onClick={async () => {
                      const res = await window.mudassirAPI.removeIsoFile?.(selectedVm.id, true);
                      if (res) {
                        setCompactNotice(res.deletedFile ? 'Moved leftover installer ISO to Trash & detached.' : 'Detached installer ISO from VM.');
                        refreshStorage(selectedVm.id);
                      }
                    }}
                  >
                    Remove Installer ISO
                  </button>
                )}
                {storageInfo?.snapshotCount > 1 && (
                  <button
                    className="btn btn-sm"
                    disabled={rt.status !== 'stopped'}
                    onClick={async () => {
                      const res = await window.mudassirAPI.pruneSnapshots?.(selectedVm.id);
                      if (res) {
                        setCompactNotice(`Pruned ${res.removedCount} unused snapshot(s).`);
                        refreshStorage(selectedVm.id);
                      }
                    }}
                  >
                    Prune Unused Snapshots
                  </button>
                )}
              </div>
            </div>
          </div>
        </main>
      )}

      {/* Detailed Update Dialog (Progress + Checksum + Release Notes + Running VM Guard) */}
      {showUpdateModal && updateInfo && (
        <div className="modal-backdrop">
          <div className="modal-panel" style={{ maxWidth: 520, padding: '20px 24px' }}>
            <h2 style={{ margin: '0 0 4px', fontSize: 18 }}>HyperDesk v{updateInfo.latestVersion} Available</h2>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 12 }}>
              Current version: v{updateInfo.currentVersion} •{' '}
              {updateInfo.assetName ? `Package: ${updateInfo.assetName}` : 'GitHub Release'}
            </div>

            {updateInfo.releaseNotes && (
              <pre
                style={{
                  maxHeight: 150,
                  overflowY: 'auto',
                  padding: 10,
                  borderRadius: 8,
                  background: 'rgba(10,12,18,0.85)',
                  border: '1px solid var(--border-subtle)',
                  fontSize: 11.5,
                  whiteSpace: 'pre-wrap',
                  marginBottom: 12
                }}
              >
                {updateInfo.releaseNotes}
              </pre>
            )}

            {updateProgress && (
              <div style={{ marginBottom: 10 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, marginBottom: 4 }}>
                  <span>{updateStateMsg || 'Downloading update...'}</span>
                  <span className="tabular">{updateProgress.percent}%</span>
                </div>
                <div style={{ height: 6, borderRadius: 999, background: 'rgba(255,255,255,0.12)', overflow: 'hidden' }}>
                  <div style={{ width: `${Math.max(2, updateProgress.percent)}%`, height: '100%', background: 'var(--accent-blue)' }} />
                </div>
              </div>
            )}

            {updateStateMsg && !updateProgress && (
              <div style={{ fontSize: 12, color: '#ffd180', marginBottom: 10 }}>{updateStateMsg}</div>
            )}

            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <button
                className="btn btn-sm"
                disabled={updatingNow}
                onClick={async () => {
                  await window.mudassirAPI.skipUpdateVersion?.(updateInfo.latestVersion);
                  setUpdateInfo((prev) => (prev ? { ...prev, hasUpdate: false } : null));
                  setShowUpdateModal(false);
                }}
              >
                Skip This Version
              </button>
              <div style={{ display: 'flex', gap: 8 }}>
                <button className="btn btn-sm" disabled={updatingNow} onClick={() => setShowUpdateModal(false)}>
                  Later
                </button>
                <button className="btn btn-sm btn-primary" disabled={updatingNow} onClick={handleInstallUpdateNow}>
                  {updatingNow ? 'Installing...' : 'Download & Install Now'}
                </button>
              </div>
            </div>
          </div>
        </div>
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
