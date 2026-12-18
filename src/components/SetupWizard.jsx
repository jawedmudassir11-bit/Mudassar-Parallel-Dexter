import React, { useEffect, useState } from 'react';
import { BrandLogo, CheckCircleIcon, ChipIcon, DiscIcon, WindowsIcon } from './Icons';

export default function SetupWizard({ onComplete }) {
  const [step, setStep] = useState(2);
  const [sysInfo, setSysInfo] = useState(null);
  const [engineInfo, setEngineInfo] = useState(null);
  const [checking, setChecking] = useState(false);
  const [downloadingVirtio, setDownloadingVirtio] = useState(false);
  const [virtioProgress, setVirtioProgress] = useState(null);
  const [selectedIso, setSelectedIso] = useState(null);
  const [showX64Guide, setShowX64Guide] = useState(false);
  const [mountVirtio, setMountVirtio] = useState(true);
  const [creating, setCreating] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [statusLog, setStatusLog] = useState('');

  const refreshChecks = async () => {
    setChecking(true);
    setErrorMsg('');
    try {
      const [sys, eng] = await Promise.all([
        window.mudassirAPI.checkSystem(),
        window.mudassirAPI.checkEngine()
      ]);
      setSysInfo(sys);
      setEngineInfo(eng);
    } catch (e) {
      setErrorMsg(e.message || 'Environment inspection failed');
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    refreshChecks();
    const unsubProg = window.mudassirAPI.onDownloadProgress?.((p) => {
      if (p && typeof p.percent === 'number') setVirtioProgress(p);
    });
    return () => unsubProg?.();
  }, []);

  const handleDownloadVirtio = async () => {
    setDownloadingVirtio(true);
    setVirtioProgress({ percent: 0, downloadedMB: 0, totalMB: 0 });
    setErrorMsg('');
    setStatusLog('Downloading virtio-win.iso from Fedora stable feed...');
    try {
      await window.mudassirAPI.downloadVirtioIso();
      setStatusLog('virtio-win.iso cached successfully.');
      await refreshChecks();
    } catch (e) {
      setErrorMsg(`VirtIO download error: ${e.message}`);
    } finally {
      setDownloadingVirtio(false);
      setVirtioProgress(null);
    }
  };

  const handleLocateVirtio = async () => {
    setErrorMsg('');
    try {
      const res = await window.mudassirAPI.pickVirtioIso?.();
      if (res?.path) {
        setStatusLog('virtio-win.iso imported successfully.');
        await refreshChecks();
      }
    } catch (e) {
      setErrorMsg(`VirtIO import error: ${e.message}`);
    }
  };

  const handlePickIso = async () => {
    setErrorMsg('');
    setStatusLog('Opening Finder & verifying SHA-256 digest (this can take ~10s for 6 GB ISOs)...');
    try {
      const res = await window.mudassirAPI.pickIsoFile();
      if (res) {
        setSelectedIso(res);
      }
      setStatusLog('');
    } catch (e) {
      setStatusLog('');
      setErrorMsg(e.message || 'Could not inspect selected ISO');
    }
  };

  const handleDropIso = async (e) => {
    e.preventDefault();
    const f = e.dataTransfer?.files?.[0];
    const resolvedPath = f ? window.mudassirAPI.getPathForFile(f) : '';
    if (!resolvedPath) {
      setErrorMsg('Could not read dropped file path — click "Browse Mac..." to select your ISO.');
      return;
    }
    setErrorMsg('');
    setStatusLog('Verifying ISO SHA-256 digest (please wait a few seconds for large ISOs)...');
    try {
      const res = await window.mudassirAPI.inspectIsoFile(resolvedPath);
      setSelectedIso(res);
      setStatusLog('');
    } catch (err) {
      setStatusLog('');
      setErrorMsg(err.message || 'Could not read dropped ISO');
    }
  };

  const handleCreateFirstVm = async () => {
    setCreating(true);
    setErrorMsg('');
    setStep(4);
    try {
      setStatusLog('Provisioning qcow2 disk, OVMF_VARS.qcow2, and swtpm TPM 2.0 state...');
      await window.mudassirAPI.createVm({
        name:
          selectedIso?.detectedOs === 'windows10'
            ? 'Windows 10'
            : selectedIso?.detectedOs === 'ubuntu'
            ? 'Ubuntu Linux'
            : 'Windows 11',
        osType: selectedIso?.detectedOs || 'windows11',
        arch: selectedIso?.detectedArch || (sysInfo?.isAppleSilicon ? 'arm64' : 'x64'),
        preset: 'coding',
        autoBalance: true,
        ramMB: sysInfo?.autoBalanced?.ramMB || 8192,
        cpuCores: sysInfo?.autoBalanced?.cpuCores || Math.min(4, sysInfo?.cpuCount || 4),
        diskGB: 80,
        isoPath: selectedIso?.path || '',
        isoSha256: selectedIso?.sha256 || '',
        uefiEnabled: true,
        tpmEnabled: (selectedIso?.detectedOs || 'windows11') === 'windows11',
        storageController: (selectedIso?.detectedOs || 'windows11') === 'ubuntu' ? 'virtio-scsi' : 'sata',
        expressSetup: mountVirtio,
        mountVirtio
      });
      await window.mudassirAPI.completeWizard();
      onComplete();
    } catch (e) {
      setErrorMsg(e.message || 'Could not provision initial VM');
      setStep(3);
    } finally {
      setCreating(false);
    }
  };

  const handleSkipToDashboard = async () => {
    await window.mudassirAPI.completeWizard();
    onComplete();
  };

  const stepLabels = ['System Check', 'Free Engine', 'Windows ISO', 'Ready'];
  const allChecks = engineInfo?.checks || {};

  return (
    <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 28, overflowY: 'auto' }}>
      <div
        className="glass-card"
        style={{
          width: '100%',
          maxWidth: 760,
          padding: '26px 32px',
          background: 'rgba(30, 33, 44, 0.85)',
          boxShadow: '0 24px 60px rgba(0,0,0,0.55)'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ fontSize: 18, fontWeight: 700, letterSpacing: '-0.02em' }}>First-Time Setup Wizard</div>
          <span className="pill pill-blue">100% Free & Open Source</span>
        </div>

        {/* 4-Step Progress Bar (Figure 2 & Figure 3) */}
        <div className="wizard-steps">
          {stepLabels.map((label, idx) => {
            const num = idx + 1;
            const isDone = num < step;
            const isActive = num === step;
            return (
              <div key={label} className="wizard-step-item" onClick={() => !creating && setStep(num)} style={{ cursor: 'pointer' }}>
                <div className={`wizard-step-circle ${isDone ? 'done' : isActive ? 'active' : ''}`}>
                  {isDone ? '✓' : ''}
                </div>
                <div style={{ fontSize: 11.5, color: isActive ? '#fff' : 'var(--text-secondary)', fontWeight: isActive ? 600 : 400 }}>
                  {num}. {label}
                </div>
              </div>
            );
          })}
        </div>

        {/* STEP 1: System Check */}
        {step === 1 && (
          <div>
            <h2 style={{ margin: '0 0 4px', fontSize: 20, fontWeight: 700 }}>Mac Hardware & Hypervisor Check</h2>
            <p style={{ margin: '0 0 16px', fontSize: 13, color: 'var(--text-secondary)' }}>
              Confirming CPU architecture, available memory, storage headroom, and Apple HVF acceleration
            </p>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="glass-card" style={{ padding: '12px 16px', display: 'flex', alignItems: 'center', gap: 12 }}>
                <CheckCircleIcon ok={Boolean(sysInfo?.hvfSupported)} />
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 13.5, fontWeight: 600 }}>Apple Hypervisor Framework (HVF)</div>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    kern.hv_support = {sysInfo?.hvfSupported ? '1 (Near-native CPU virtualization active)' : 'Unavailable'}
                  </div>
                </div>
                <span className={`pill ${sysInfo?.hvfSupported ? 'pill-green' : 'pill-amber'}`}>
                  {sysInfo?.hvfSupported ? 'VERIFIED' : 'CHECK'}
                </span>
              </div>

              <div className="glass-card" style={{ padding: '12px 16px', display: 'flex', alignItems: 'center', gap: 12 }}>
                <CheckCircleIcon ok />
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 13.5, fontWeight: 600 }}>
                    Host Architecture: {sysInfo?.isAppleSilicon ? 'Apple Silicon (arm64)' : 'Intel Mac (x86_64)'} • macOS {sysInfo?.macOsVersion || '...'}
                  </div>
                  <div className="tabular" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    {sysInfo?.cpuCount || 0} Logical CPU Cores • {sysInfo?.totalMemGB || 0} GB RAM • {sysInfo?.freeDiskGB || 0} GB Free Disk
                  </div>
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 22 }}>
              <button className="btn" onClick={refreshChecks} disabled={checking}>
                {checking ? 'Checking...' : 'Re-check Hardware'}
              </button>
              <button className="btn btn-primary" onClick={() => setStep(2)}>
                Continue Setup →
              </button>
            </div>
          </div>
        )}

        {/* STEP 2: Free Engine (Exact Figure 2 Layout) */}
        {step === 2 && (
          <div>
            <h2 style={{ margin: '0 0 4px', fontSize: 20, fontWeight: 700 }}>Setting up Virtualization Engine</h2>
            <p style={{ margin: '0 0 16px', fontSize: 13, color: 'var(--text-secondary)' }}>
              Configuring the 100% free, high-performance foundation on macOS
            </p>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="glass-card" style={{ padding: '12px 16px', display: 'flex', alignItems: 'center', gap: 14 }}>
                <CheckCircleIcon ok={Boolean(allChecks.appleHvf)} />
                <ChipIcon size={20} />
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 13.5, fontWeight: 600 }}>Apple Hypervisor Ready</div>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    Hardware acceleration enabled via Apple HVF (-accel hvf -cpu host)
                  </div>
                </div>
              </div>

              <div className="glass-card" style={{ padding: '12px 16px', display: 'flex', alignItems: 'center', gap: 14 }}>
                <CheckCircleIcon ok={Boolean(allChecks.qemuAndTpm)} />
                <DiscIcon size={20} />
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 13.5, fontWeight: 600 }}>QEMU & TPM 2.0 Free Engine</div>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    {allChecks.qemuAndTpm
                      ? 'QEMU, edk2 UEFI firmware, and secure swtpm TPM 2.0 installed'
                      : `Install via ${sysInfo?.packageManager || 'MacPorts'}: ${sysInfo?.recommendedInstallCmd || 'sudo port install qemu swtpm go'}`}
                  </div>
                </div>
                {!allChecks.qemuAndTpm && (
                  <button className="btn btn-sm" onClick={refreshChecks} disabled={checking}>
                    Re-check
                  </button>
                )}
              </div>

              <div className="glass-card" style={{ padding: '12px 16px', display: 'flex', alignItems: 'center', gap: 14 }}>
                <CheckCircleIcon ok={Boolean(allChecks.virtioDrivers)} />
                <WindowsIcon size={18} />
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 13.5, fontWeight: 600 }}>VirtIO Drivers</div>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    {allChecks.virtioDrivers
                      ? 'Optimized guest storage, network, and virtio-serial drivers cached'
                      : 'virtio-win.iso not found locally — click to download free official drivers'}
                  </div>
                </div>
                {!allChecks.virtioDrivers && (
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button className="btn btn-sm" onClick={handleLocateVirtio} disabled={downloadingVirtio}>
                      Locate ISO
                    </button>
                    <button className="btn btn-sm btn-primary" onClick={handleDownloadVirtio} disabled={downloadingVirtio}>
                      {downloadingVirtio
                        ? virtioProgress?.percent > 0
                          ? `Downloading ${virtioProgress.percent}%`
                          : 'Connecting...'
                        : 'Download ISO'}
                    </button>
                  </div>
                )}
              </div>

              {/* 100% Free & Open Engine guarantee card (Figure 2) */}
              <div
                className="glass-card"
                style={{
                  marginTop: 6,
                  padding: '13px 16px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  background: 'rgba(20, 24, 34, 0.72)'
                }}
              >
                <div>
                  <div style={{ fontSize: 13.5, fontWeight: 600 }}>100% Free & Open Engine</div>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
                    Powered entirely by open-source QEMU with native Apple hardware acceleration.
                    <br />
                    No subscriptions, no trials, no expiration.
                  </div>
                </div>
                <div
                  style={{
                    width: 40,
                    height: 40,
                    borderRadius: 10,
                    background: 'rgba(255,255,255,0.06)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center'
                  }}
                >
                  <ChipIcon size={22} />
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 22 }}>
              <button className="btn" onClick={() => setStep(1)}>
                Back
              </button>
              <button className="btn btn-primary" onClick={() => setStep(3)}>
                Continue Setup →
              </button>
            </div>
          </div>
        )}

        {/* STEP 3: Get or Select Windows 11 ISO (Part 3 Gap 1 Spec + Figure 4 Guide) */}
        {step === 3 && (
          <div>
            <h2 style={{ margin: '0 0 4px', fontSize: 20, fontWeight: 700 }}>Get or Select Windows 11 ISO</h2>
            <p style={{ margin: '0 0 14px', fontSize: 13, color: 'var(--text-secondary)' }}>
              Download a free official ISO from Microsoft or drop your saved installer image below
            </p>

            {/* Two side-by-side architecture download cards (Intel x64 & Apple Silicon Arm64) */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 12 }}>
              <div className="glass-card" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span style={{ fontSize: 13.5, fontWeight: 700 }}>Intel Mac (x64)</span>
                  {sysInfo?.isIntel && <span className="pill pill-green">This Mac</span>}
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                  Official Windows 11 multi-edition ISO for x64 Intel Macs
                </div>
                <button
                  className="btn btn-primary btn-sm"
                  onClick={() =>
                    window.mudassirAPI
                      .openExternal('https://www.microsoft.com/software-download/windows11')
                      .catch((e) => setErrorMsg(e.message || 'Could not open Microsoft download page'))
                  }
                >
                  Download Windows 11 x64 ↗
                </button>
              </div>

              <div className="glass-card" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span style={{ fontSize: 13.5, fontWeight: 700 }}>Apple Silicon Mac (Arm64)</span>
                  {sysInfo?.isAppleSilicon && <span className="pill pill-green">This Mac</span>}
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                  Official Windows 11 Arm64 ISO for M-series Apple Silicon Macs
                </div>
                <button
                  className="btn btn-primary btn-sm"
                  onClick={() =>
                    window.mudassirAPI
                      .openExternal('https://www.microsoft.com/software-download/windows11arm64')
                      .catch((e) => setErrorMsg(e.message || 'Could not open Microsoft download page'))
                  }
                >
                  Download Windows 11 Arm64 ↗
                </button>
              </div>
            </div>

            {/* Figure 4 Quick Selector Guide */}
            <div className="glass-card" style={{ padding: '9px 14px', marginBottom: 12 }}>
              <div
                style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: 12, fontWeight: 600 }}
                onClick={() => setShowX64Guide(!showX64Guide)}
              >
                <span>Microsoft Download Guide (Figure 4 Reference): Select "Windows 11 (multi-edition ISO for x64 devices)"</span>
                <span style={{ color: 'var(--accent-blue-hover)' }}>{showX64Guide ? 'Hide' : 'Show Guide'}</span>
              </div>
              {showX64Guide && (
                <div style={{ marginTop: 8, padding: 10, borderRadius: 8, background: 'rgba(255,255,255,0.94)', color: '#111827', fontSize: 11.5 }}>
                  <strong>Download Windows 11 Disk Image (ISO) for x64 devices</strong>
                  <div style={{ margin: '6px 0', color: '#991b1b', fontSize: 11 }}>
                    Select <code>Windows 11 (multi-edition ISO for x64 devices)</code> → Click <strong>Download Now</strong> → Choose English → 64-bit Download. During setup: load storage driver <code>vioscsi\w11\amd64</code>, network <code>NetKVM\w11\amd64</code>, memory <code>Balloon\w11\amd64</code>, and press <code>Shift+F10</code> → <code>OOBE\BYPASSNRO</code> for an offline local account.
                  </div>
                </div>
              )}
            </div>

            <div className="glass-card" style={{ padding: '8px 14px', marginBottom: 12, display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12 }}>
              <div>
                <strong>Auto-Mount VirtIO Drivers</strong>{' '}
                <span style={{ color: 'var(--text-secondary)' }}>
                  (storage <code>vioscsi\w11\amd64</code>, net <code>NetKVM\w11\amd64</code>, memory <code>Balloon\w11\amd64</code>)
                </span>
              </div>
              <div className={`mac-switch ${mountVirtio ? 'on' : ''}`} onClick={() => setMountVirtio(!mountVirtio)}>
                <div className="mac-switch-knob" />
              </div>
            </div>

            {/* Dashed Drag-and-Drop / Browse Mac ISO Dropzone */}
            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={handleDropIso}
              style={{
                border: `1.5px dashed ${selectedIso ? '#30D158' : 'rgba(64,156,255,0.55)'}`,
                borderRadius: 12,
                padding: '18px 20px',
                textAlign: 'center',
                background: 'rgba(20, 23, 33, 0.55)'
              }}
            >
              {selectedIso ? (
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <CheckCircleIcon ok={!selectedIso.warningMessage} />
                    <strong style={{ fontSize: 13.5 }}>{selectedIso.name}</strong>
                    <span className={`pill ${selectedIso.warningMessage ? 'pill-amber' : 'pill-green'}`}>
                      {selectedIso.warningMessage ? 'Check ISO' : 'SHA-256 Verified'}
                    </span>
                  </div>
                  <div className="tabular" style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                    {selectedIso.sizeGB} GB • Architecture: {selectedIso.detectedArch.toUpperCase()} • Digest: {selectedIso.sha256.slice(0, 18)}...
                  </div>
                  {sysInfo?.arch && selectedIso.detectedArch && selectedIso.detectedArch !== sysInfo.arch && (
                    <div style={{ fontSize: 11.5, color: '#ff9f0a' }}>
                      Architecture mismatch: your Mac is {sysInfo.arch.toUpperCase()}, but this ISO appears to be {selectedIso.detectedArch.toUpperCase()}. Matching architectures is recommended.
                    </div>
                  )}
                  {selectedIso.warningMessage && (
                    <div style={{ fontSize: 11.5, color: '#ff8a80' }}>{selectedIso.warningMessage}</div>
                  )}
                  <button className="btn btn-sm" onClick={handlePickIso} style={{ marginTop: 4 }}>
                    Choose Different ISO
                  </button>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
                  <div style={{ fontSize: 13.5, fontWeight: 600 }}>Drag & Drop your Windows 10 / 11 .iso file here</div>
                  <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                    Automatic architecture check & SHA-256 integrity verification (you can also attach an ISO later)
                  </div>
                  <button className="btn btn-sm" onClick={handlePickIso}>
                    Browse Mac...
                  </button>
                </div>
              )}
            </div>

            {statusLog && <div style={{ marginTop: 10, fontSize: 12, color: 'var(--accent-blue-hover)' }}>{statusLog}</div>}
            {errorMsg && <div style={{ marginTop: 10, fontSize: 12, color: 'var(--status-red)' }}>{errorMsg}</div>}

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 18 }}>
              <button className="btn" onClick={() => setStep(2)}>
                Back
              </button>
              <div style={{ display: 'flex', gap: 10 }}>
                <button className="btn" onClick={handleSkipToDashboard}>
                  Skip to Dashboard
                </button>
                <button className="btn btn-primary" onClick={handleCreateFirstVm} disabled={creating}>
                  {creating ? 'Creating...' : 'Create Virtual Machine'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* STEP 4: Provisioning */}
        {step === 4 && (
          <div style={{ textAlign: 'center', padding: '24px 0' }}>
            <BrandLogo size={54} />
            <h2 style={{ margin: '14px 0 6px', fontSize: 20 }}>Preparing Your Virtual Machine...</h2>
            <p style={{ color: 'var(--text-secondary)', fontSize: 13 }}>{statusLog || 'Creating qcow2 disk, UEFI NVRAM, and TPM 2.0 state...'}</p>
          </div>
        )}
      </div>
    </div>
  );
}
