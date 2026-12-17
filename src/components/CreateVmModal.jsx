import React, { useState } from 'react';
import { UbuntuIcon, WindowsIcon } from './Icons';

const PRESET_MAP = {
  productivity: { label: 'Productivity', ramMB: 4096, cpuCores: 2, diskGB: 64 },
  coding: { label: 'Coding & Apps', ramMB: 8192, cpuCores: 4, diskGB: 80 },
  gaming: { label: 'Light Gaming', ramMB: 12288, cpuCores: 6, diskGB: 128 }
};

export default function CreateVmModal({ onClose, onCreated, sysInfo }) {
  const autoDef = sysInfo?.autoBalanced || { ramMB: 8192, cpuCores: 4 };
  const [osType, setOsType] = useState('windows11');
  const [preset, setPreset] = useState('coding');
  const [autoBalance, setAutoBalance] = useState(true);
  const [ramMB, setRamMB] = useState(autoDef.ramMB);
  const [cpuCores, setCpuCores] = useState(autoDef.cpuCores);
  const [diskGB, setDiskGB] = useState(80);
  const [expressSetup, setExpressSetup] = useState(true);
  const [mountVirtio, setMountVirtio] = useState(true);
  const [isoInfo, setIsoInfo] = useState(null);
  const [hashingIso, setHashingIso] = useState(false);
  const [creating, setCreating] = useState(false);
  const [err, setErr] = useState('');

  const applyPreset = (key) => {
    setPreset(key);
    const p = PRESET_MAP[key];
    setAutoBalance(false);
    setRamMB(p.ramMB);
    setCpuCores(Math.min(p.cpuCores, sysInfo?.cpuCount || 8));
    setDiskGB(p.diskGB);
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
        preset,
        autoBalance,
        ramMB,
        cpuCores,
        diskGB,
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
      <div className="modal-panel" style={{ maxWidth: 660, padding: '22px 26px' }}>
        <h2 style={{ margin: '0 0 3px', fontSize: 18, fontWeight: 700 }}>Create New Virtual Machine</h2>
        <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginBottom: 18 }}>
          Choose an operating system and customize your hardware resources
        </div>

        {/* OPERATING SYSTEM (Figure 6) */}
        <div style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '0.06em', color: 'var(--text-muted)', marginBottom: 8 }}>
          OPERATING SYSTEM
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10, marginBottom: 16 }}>
          {[
            {
              id: 'windows11',
              title: 'Windows 11',
              badge: 'UEFI + TPM 2.0 Auto',
              tag: '(Recommended)',
              desc: 'Optimal for modern Windows apps, security & gaming',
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
                onClick={() => setOsType(card.id)}
                className="glass-card"
                style={{
                  padding: 12,
                  cursor: 'pointer',
                  position: 'relative',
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

        {/* PRESET OPTIMIZATIONS (Figure 6) */}
        <div style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '0.06em', color: 'var(--text-muted)', marginBottom: 8 }}>
          PRESET OPTIMIZATIONS
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10, marginBottom: 16 }}>
          {Object.entries(PRESET_MAP).map(([id, p]) => {
            const active = preset === id;
            return (
              <button
                key={id}
                className="btn"
                onClick={() => applyPreset(id)}
                style={{
                  justifyContent: 'flex-start',
                  borderColor: active ? '#0A84FF' : 'var(--border-subtle)',
                  background: active ? 'rgba(10, 132, 255, 0.18)' : 'var(--bg-card)'
                }}
              >
                {p.label}
              </button>
            );
          })}
        </div>

        {/* HARDWARE ALLOCATION (Figure 6) */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
          <div style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '0.06em', color: 'var(--text-muted)' }}>
            HARDWARE ALLOCATION
          </div>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: 'var(--text-secondary)', cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={autoBalance}
              onChange={(e) => {
                const next = e.target.checked;
                setAutoBalance(next);
                if (next && sysInfo?.autoBalanced) {
                  setRamMB(sysInfo.autoBalanced.ramMB);
                  setCpuCores(sysInfo.autoBalanced.cpuCores);
                }
              }}
            />
            Automatic (Recommended)
          </label>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 14, marginBottom: 16 }}>
          <div>
            <div className="tabular" style={{ fontSize: 12.5, fontWeight: 600 }}>RAM: {Math.round(ramMB / 1024)} GB</div>
            <input
              type="range"
              className="apple-slider"
              min={4096}
              max={16384}
              step={2048}
              disabled={autoBalance}
              value={ramMB}
              onChange={(e) => { setAutoBalance(false); setRamMB(Number(e.target.value)); }}
            />
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, color: 'var(--text-muted)' }}>
              <span>4 GB</span>
              <span>16 GB</span>
            </div>
          </div>

          <div>
            <div className="tabular" style={{ fontSize: 12.5, fontWeight: 600 }}>CPU: {cpuCores} Cores</div>
            <input
              type="range"
              className="apple-slider"
              min={1}
              max={Math.max(8, sysInfo?.cpuCount || 8)}
              step={1}
              disabled={autoBalance}
              value={cpuCores}
              onChange={(e) => { setAutoBalance(false); setCpuCores(Number(e.target.value)); }}
            />
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, color: 'var(--text-muted)' }}>
              <span>1</span>
              <span>{Math.max(8, sysInfo?.cpuCount || 8)} Cores</span>
            </div>
          </div>

          <div>
            <div className="tabular" style={{ fontSize: 12.5, fontWeight: 600 }}>Disk: {diskGB} GB</div>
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
          CONFIGURATION OPTIONS
        </div>
        <div className="glass-card" style={{ padding: '11px 14px', display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
            <div>
              <div style={{ fontSize: 13, fontWeight: 600 }}>Express Setup &amp; Auto-Mount VirtIO Drivers</div>
              <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                Attaches VirtIO ISO (load <code>vioscsi\w11\amd64</code>, <code>NetKVM\w11\amd64</code>, <code>Balloon\w11\amd64</code>) and HyperDesk Tools.
              </div>
            </div>
            <div className={`mac-switch ${mountVirtio ? 'on' : ''}`} onClick={() => { setMountVirtio(!mountVirtio); setExpressSetup(!mountVirtio); }}>
              <div className="mac-switch-knob" />
            </div>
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
                      Architecture mismatch: this Mac is {sysInfo.arch === 'arm64' ? 'Apple Silicon (arm64)' : 'Intel (x64)'}, while the ISO appears to be {isoInfo.detectedArch}. Select the matching ISO for full speed.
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
