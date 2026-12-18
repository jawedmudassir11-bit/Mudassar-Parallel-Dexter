import React, { useState } from 'react';
import { UbuntuIcon, WindowsIcon } from './Icons';

const PROFILE_OPTIONS = [
  { id: 'balanced', label: 'Balanced (Auto)' },
  { id: 'battery', label: 'Battery Saver' },
  { id: 'performance', label: 'High Performance' }
];

export default function CreateVmModal({ onClose, onCreated, sysInfo }) {
  const autoDef = sysInfo?.autoBalanced || { ramMB: 8192, cpuCores: 4 };
  const physMax = sysInfo?.physicalCpuCount || sysInfo?.cpuCount || 8;
  const presets = sysInfo?.profilePresets || {};

  const [osType, setOsType] = useState('windows11');
  const [resourceProfile, setResourceProfile] = useState('balanced');
  const [autoBalance, setAutoBalance] = useState(true);
  const [ramMB, setRamMB] = useState(autoDef.ramMB);
  const [cpuCores, setCpuCores] = useState(autoDef.cpuCores);
  const [diskGB, setDiskGB] = useState(80);
  const [storageController, setStorageController] = useState('sata');
  const [safeInstallMode, setSafeInstallMode] = useState(false);
  const [expressSetup, setExpressSetup] = useState(true);
  const [mountVirtio, setMountVirtio] = useState(true);
  const [isoInfo, setIsoInfo] = useState(null);
  const [hashingIso, setHashingIso] = useState(false);
  const [creating, setCreating] = useState(false);
  const [err, setErr] = useState('');

  const applyProfile = (profileId) => {
    setResourceProfile(profileId);
    setAutoBalance(true);
    const p = presets[profileId];
    if (p) {
      setRamMB(p.ramMB);
      setCpuCores(p.cpuCores);
    }
  };

  const handleOsSelect = (id) => {
    setOsType(id);
    setStorageController(id === 'ubuntu' ? 'virtio-scsi' : 'sata');
  };

  const handlePickIso = async () => {
    setErr('');
    setHashingIso(true);
    try {
      const picked = await window.mudassirAPI.pickIsoFile();
      if (picked) setIsoInfo(picked);
    } catch (e) {
      setErr(e.message || 'Failed to read ISO');
    } finally {
      setHashingIso(false);
    }
  };

  const handleDropIso = async (e) => {
    e.preventDefault();
    const f = e.dataTransfer?.files?.[0];
    const resolved = f ? window.mudassirAPI.getPathForFile(f) : '';
    if (!resolved) {
      setErr('Could not read dropped file path — click Select ISO... instead.');
      return;
    }
    setErr('');
    setHashingIso(true);
    try {
      const res = await window.mudassirAPI.inspectIsoFile(resolved);
      if (res) setIsoInfo(res);
    } catch (ex) {
      setErr(ex.message || 'Failed to read ISO');
    } finally {
      setHashingIso(false);
    }
  };

  const handleSubmit = async () => {
    setCreating(true);
    setErr('');
    try {
      const defaultName =
        osType === 'windows11' ? 'Windows 11' : osType === 'windows10' ? 'Windows 10' : 'Ubuntu Linux';
      const created = await window.mudassirAPI.createVm({
        name: defaultName,
        osType,
        arch: isoInfo?.detectedArch || (sysInfo?.isAppleSilicon ? 'arm64' : 'x64'),
        resourceProfile,
        autoBalance,
        ramMB,
        cpuCores,
        diskGB,
        storageController,
        safeInstallMode,
        isoPath: isoInfo?.path || '',
        isoSha256: isoInfo?.sha256 || '',
        uefiEnabled: true,
        tpmEnabled: osType === 'windows11',
        expressSetup,
        mountVirtio
      });
      onCreated(created);
    } catch (e) {
      setErr(e.message || 'Failed to create virtual machine');
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="modal-backdrop">
      <div className="modal-panel" style={{ maxWidth: 680, padding: '22px 26px', maxHeight: '92vh', overflowY: 'auto' }}>
        <h2 style={{ margin: '0 0 3px', fontSize: 18, fontWeight: 700 }}>Create New Virtual Machine</h2>
        <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginBottom: 16 }}>
          Thin-provisioned expanding SSD disk • Native SATA/AHCI setup • Dynamic macOS CPU/RAM balancing
        </div>

        {/* OPERATING SYSTEM */}
        <div style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '0.06em', color: 'var(--text-muted)', marginBottom: 8 }}>
          OPERATING SYSTEM
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10, marginBottom: 14 }}>
          {[
            {
              id: 'windows11',
              title: 'Windows 11',
              badge: 'SATA/AHCI Auto',
              tag: '(Recommended)',
              desc: 'Boots Setup cleanly without Load Driver errors',
              icon: <WindowsIcon size={20} />
            },
            {
              id: 'windows10',
              title: 'Windows 10',
              desc: 'Legacy compatibility & lightweight footprint',
              icon: <WindowsIcon size={20} />
            },
            {
              id: 'ubuntu',
              title: 'Ubuntu Linux',
              desc: 'Development, open-source & testing',
              icon: <UbuntuIcon size={20} />
            }
          ].map((card) => {
            const active = osType === card.id;
            return (
              <div
                key={card.id}
                onClick={() => handleOsSelect(card.id)}
                className="glass-card"
                style={{
                  padding: 12,
                  cursor: 'pointer',
                  border: active ? '1.5px solid #0A84FF' : '1px solid var(--border-subtle)',
                  background: active ? 'rgba(10, 132, 255, 0.14)' : 'var(--bg-card)'
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  {card.icon}
                  {card.badge && (
                    <span className="pill pill-blue" style={{ fontSize: 9.5, padding: '2px 7px' }}>
                      {card.badge}
                    </span>
                  )}
                </div>
                <div style={{ fontSize: 13.5, fontWeight: 600 }}>
                  {card.title}{' '}
                  {card.tag && <span style={{ fontSize: 11, color: '#409CFF', fontWeight: 500 }}>{card.tag}</span>}
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 4, lineHeight: 1.35 }}>
                  {card.desc}
                </div>
              </div>
            );
          })}
        </div>

        {/* USAGE PROFILES */}
        <div style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '0.06em', color: 'var(--text-muted)', marginBottom: 8 }}>
          COMPUTER USAGE PROFILE
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10, marginBottom: 14 }}>
          {PROFILE_OPTIONS.map((p) => {
            const active = autoBalance && resourceProfile === p.id;
            return (
              <button
                key={p.id}
                className="btn"
                onClick={() => applyProfile(p.id)}
                style={{
                  justifyContent: 'center',
                  borderColor: active ? '#0A84FF' : 'var(--border-subtle)',
                  background: active ? 'rgba(10, 132, 255, 0.18)' : 'var(--bg-card)'
                }}
              >
                {p.label}
              </button>
            );
          })}
        </div>

        {/* HARDWARE ALLOCATION */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
          <div style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '0.06em', color: 'var(--text-muted)' }}>
            HARDWARE ALLOCATION ({physMax} PHYSICAL CORES DETECTED)
          </div>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: 'var(--text-secondary)', cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={autoBalance}
              onChange={(e) => {
                const next = e.target.checked;
                setAutoBalance(next);
                if (next) applyProfile(resourceProfile === 'manual' ? 'balanced' : resourceProfile);
                else setResourceProfile('manual');
              }}
            />
            Automatic (Recommended)
          </label>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 14, marginBottom: 14 }}>
          <div>
            <div className="tabular" style={{ fontSize: 12.5, fontWeight: 600 }}>RAM: {Math.round(ramMB / 1024)} GB</div>
            <input
              type="range"
              className="apple-slider"
              min={4096}
              max={24576}
              step={2048}
              disabled={autoBalance}
              value={ramMB}
              onChange={(e) => { setAutoBalance(false); setResourceProfile('manual'); setRamMB(Number(e.target.value)); }}
            />
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, color: 'var(--text-muted)' }}>
              <span>4 GB</span>
              <span>24 GB</span>
            </div>
          </div>

          <div>
            <div className="tabular" style={{ fontSize: 12.5, fontWeight: 600 }}>CPU: {cpuCores} Physical Cores</div>
            <input
              type="range"
              className="apple-slider"
              min={2}
              max={Math.max(2, physMax)}
              step={1}
              disabled={autoBalance}
              value={cpuCores}
              onChange={(e) => { setAutoBalance(false); setResourceProfile('manual'); setCpuCores(Number(e.target.value)); }}
            />
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, color: 'var(--text-muted)' }}>
              <span>2</span>
              <span>{physMax} Cores</span>
            </div>
          </div>

          <div>
            <div className="tabular" style={{ fontSize: 12.5, fontWeight: 600 }}>Thin Disk: {diskGB} GB Max</div>
            <input
              type="range"
              className="apple-slider"
              min={40}
              max={256}
              step={8}
              value={diskGB}
              onChange={(e) => setDiskGB(Number(e.target.value))}
            />
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, color: 'var(--text-muted)' }}>
              <span>40 GB</span>
              <span>256 GB</span>
            </div>
          </div>
        </div>

        {/* CONFIGURATION OPTIONS */}
        <div style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '0.06em', color: 'var(--text-muted)', marginBottom: 8 }}>
          STORAGE, DRIVERS &amp; INSTALLER ISO
        </div>
        <div className="glass-card" style={{ padding: '11px 14px', display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
            <div>
              <div style={{ fontSize: 13, fontWeight: 600 }}>Storage Controller &amp; Auto-Mount VirtIO</div>
              <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                {osType === 'windows11'
                  ? 'SATA/AHCI detects Windows 11 disks with zero Load Driver prompts; VirtIO adds network & ballooning post-install.'
                  : 'VirtIO ISO attaches on a separate CD slot for guest drivers.'}
              </div>
            </div>
            <select
              value={storageController}
              onChange={(e) => setStorageController(e.target.value)}
              style={{
                background: 'rgba(15, 18, 25, 0.85)',
                color: '#fff',
                border: '1px solid var(--border-subtle)',
                borderRadius: 8,
                padding: '5px 8px',
                fontSize: 12
              }}
            >
              <option value="sata">SATA / AHCI (Recommended)</option>
              <option value="nvme">NVMe SSD</option>
              <option value="virtio-scsi">VirtIO-SCSI (Advanced)</option>
            </select>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, fontSize: 12 }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={mountVirtio}
                onChange={(e) => { setMountVirtio(e.target.checked); setExpressSetup(e.target.checked); }}
              />
              Attach VirtIO Drivers &amp; HyperDesk Tools CD
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer', color: 'var(--text-secondary)' }}>
              <input
                type="checkbox"
                checked={safeInstallMode}
                onChange={(e) => setSafeInstallMode(e.target.checked)}
              />
              Safe Install Mode
            </label>
          </div>

          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={handleDropIso}
            style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 10, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}
          >
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', minWidth: 0, flex: 1 }}>
              {hashingIso ? (
                'Verifying ISO SHA-256 digest...'
              ) : isoInfo ? (
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                    <span>ISO: {isoInfo.name} ({isoInfo.sizeGB} GB)</span>
                    <span className={`pill ${isoInfo.warningMessage ? 'pill-amber' : 'pill-green'}`}>
                      {isoInfo.warningMessage ? 'Check ISO' : 'ISO-9660 Valid'}
                    </span>
                  </div>
                  {sysInfo?.arch && isoInfo.detectedArch && isoInfo.detectedArch !== sysInfo.arch && (
                    <div style={{ fontSize: 11, color: '#ff9f0a', marginTop: 3 }}>
                      Architecture mismatch: this Mac is {sysInfo.arch === 'arm64' ? 'Apple Silicon (arm64)' : 'Intel (x64)'}, while the ISO appears to be {isoInfo.detectedArch}.
                    </div>
                  )}
                  {isoInfo.warningMessage && (
                    <div style={{ fontSize: 11, color: '#ff8a80', marginTop: 3 }}>{isoInfo.warningMessage}</div>
                  )}
                </div>
              ) : (
                'Optional: Drop .iso file here or click Select ISO'
              )}
            </div>
            <button className="btn btn-sm" onClick={handlePickIso} disabled={hashingIso}>
              {isoInfo ? 'Change ISO' : 'Select ISO...'}
            </button>
          </div>
        </div>

        {err && <div style={{ color: 'var(--status-red)', fontSize: 12, marginTop: 10 }}>{err}</div>}

        <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 18 }}>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={handleSubmit} disabled={creating}>
            {creating ? 'Provisioning VM...' : 'Create VM →'}
          </button>
        </div>
      </div>
    </div>
  );
}
