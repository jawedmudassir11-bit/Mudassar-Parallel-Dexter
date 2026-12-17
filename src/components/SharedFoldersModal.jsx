import React, { useEffect, useState } from 'react';
import { FolderIcon, UsbIcon } from './Icons';

export default function SharedFoldersModal({ vm, vmStatus = 'stopped', onOpenDeps, onSave, onClose }) {
  const [activeSection, setActiveSection] = useState('shared');
  const [folders, setFolders] = useState(vm.sharedFolders || []);
  const [usbDevices, setUsbDevices] = useState([]);
  const [selectedUsb, setSelectedUsb] = useState(vm.usbDevices || []);
  const [clipboardSync, setClipboardSync] = useState(vm.bidirectionalClipboard !== false);
  const [ramMB, setRamMB] = useState(vm.ramMB || 8192);
  const [cpuCores, setCpuCores] = useState(vm.cpuCores || 4);
  const [autoResize, setAutoResize] = useState(vm.autoResize !== false);
  const [tpmEnabled, setTpmEnabled] = useState(vm.tpmEnabled !== false);
  const [nvramMsg, setNvramMsg] = useState('');
  const hwLocked = vmStatus !== 'stopped';

  useEffect(() => {
    window.mudassirAPI.listUsbDevices().then((devs) => {
      const merged = devs.map((d) => {
        const prev = (vm.usbDevices || []).find((x) => x.vendorId === d.vendorId && x.productId === d.productId);
        return { ...d, enabled: prev ? prev.enabled : false };
      });
      setUsbDevices(merged);
    });
  }, [vm.id]);

  const toggleFolder = (id) => {
    setFolders((prev) => prev.map((f) => (f.id === id ? { ...f, enabled: !f.enabled } : f)));
  };

  const handleAddCustomFolder = async () => {
    const added = await window.mudassirAPI.pickSharedFolder();
    if (added && !folders.some((f) => f.hostPath === added.hostPath)) {
      setFolders((prev) => [...prev, added]);
    }
  };

  const toggleUsb = (idx) => {
    const next = usbDevices.map((d, i) => (i === idx ? { ...d, enabled: !d.enabled } : d));
    setUsbDevices(next);
    setSelectedUsb(next.filter((d) => d.enabled));
  };

  const handleDone = async () => {
    await onSave({
      sharedFolders: folders,
      usbDevices: selectedUsb,
      bidirectionalClipboard: clipboardSync,
      ramMB,
      cpuCores,
      autoResize,
      tpmEnabled
    });
    onClose();
  };

  return (
    <div className="modal-backdrop">
      <div className="modal-panel" style={{ maxWidth: 680, height: 500, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <div style={{ padding: '12px 18px', borderBottom: '1px solid var(--border-subtle)', fontSize: 13.5, fontWeight: 600 }}>
          HyperDesk — Shared Folders &amp; USB
        </div>

        <div style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>
          {/* Left Settings Nav (Figure 10) */}
          <div style={{ width: 195, borderRight: '1px solid var(--border-subtle)', background: 'var(--bg-sidebar)', padding: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
            {[
              { id: 'hardware', label: 'Hardware' },
              { id: 'shared', label: 'Shared Folders & USB' },
              { id: 'display', label: 'Display & Coherence' },
              { id: 'network', label: 'Network & Audio' }
            ].map((item) => (
              <button
                key={item.id}
                onClick={() => setActiveSection(item.id)}
                className="btn"
                style={{
                  justifyContent: 'flex-start',
                  background: activeSection === item.id ? 'rgba(10,132,255,0.22)' : 'transparent',
                  borderColor: activeSection === item.id ? 'rgba(10,132,255,0.4)' : 'transparent'
                }}
              >
                {item.label}
              </button>
            ))}
          </div>

          {/* Right Panel */}
          <div style={{ flex: 1, padding: '18px 22px', overflowY: 'auto' }}>
            {activeSection === 'shared' && (
              <>
                <h3 style={{ margin: '0 0 2px', fontSize: 17 }}>Shared Folders & USB</h3>
                <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 14 }}>
                  Manage file sharing and external device access between macOS and Windows
                </div>

                <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 8 }}>Mac Folders Shared with Windows</div>
                <div className="glass-card" style={{ padding: '4px 14px', marginBottom: 16 }}>
                  {folders.map((f, idx) => (
                    <div
                      key={f.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        padding: '10px 0',
                        borderBottom: idx < folders.length - 1 ? '1px solid var(--border-subtle)' : 'none'
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <FolderIcon size={17} />
                        <div>
                          <div style={{ fontSize: 13, fontWeight: 600 }}>{f.name}</div>
                          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{f.displayPath}</div>
                        </div>
                      </div>
                      <div className={`mac-switch ${f.enabled ? 'on' : ''}`} onClick={() => toggleFolder(f.id)}>
                        <div className="mac-switch-knob" />
                      </div>
                    </div>
                  ))}
                  <div style={{ padding: '8px 0 10px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                    <button className="btn btn-sm" onClick={handleAddCustomFolder}>
                      + Add Custom Folder
                    </button>
                    <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      Windows network share: <code>\\10.0.2.4\qemu</code>
                    </span>
                  </div>
                </div>

                <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 8 }}>USB & Integration</div>
                <div className="glass-card" style={{ padding: '4px 14px' }}>
                  {usbDevices.length === 0 ? (
                    <div style={{ padding: '10px 0', fontSize: 12, color: 'var(--text-secondary)', borderBottom: '1px solid var(--border-subtle)' }}>
                      No external USB storage/devices detected right now — plug in a USB drive to toggle passthrough.
                    </div>
                  ) : (
                    usbDevices.map((dev, i) => (
                      <div
                        key={`${dev.vendorId}-${dev.productId}-${i}`}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          padding: '10px 0',
                          borderBottom: '1px solid var(--border-subtle)'
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                          <UsbIcon size={16} />
                          <span style={{ fontSize: 13, fontWeight: 500 }}>{dev.name}</span>
                          {dev.enabled && <span style={{ fontSize: 11.5, color: 'var(--status-green)', fontWeight: 600 }}>Connected</span>}
                        </div>
                        <div className={`mac-switch ${dev.enabled ? 'on' : ''}`} onClick={() => toggleUsb(i)}>
                          <div className="mac-switch-knob" />
                        </div>
                      </div>
                    ))
                  )}

                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 0' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <span style={{ fontSize: 13, fontWeight: 500 }}>Bidirectional Clipboard</span>
                      {clipboardSync && <span style={{ fontSize: 11.5, color: 'var(--status-green)', fontWeight: 600 }}>Connected</span>}
                    </div>
                    <div className={`mac-switch ${clipboardSync ? 'on' : ''}`} onClick={() => setClipboardSync(!clipboardSync)}>
                      <div className="mac-switch-knob" />
                    </div>
                  </div>
                </div>
              </>
            )}

            {activeSection === 'hardware' && (
              <div>
                <h3 style={{ margin: '0 0 12px', fontSize: 17 }}>Hardware Configuration</h3>
                {hwLocked && (
                  <div style={{ fontSize: 11.5, color: 'var(--status-amber)', marginBottom: 10 }}>
                    Shut down the VM to modify RAM, CPU cores, or TPM settings.
                  </div>
                )}
                <div className="glass-card" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 14 }}>
                  <div>
                    <div className="tabular" style={{ fontSize: 13, fontWeight: 600 }}>Memory: {Math.round(ramMB / 1024)} GB RAM</div>
                    <input type="range" className="apple-slider" min={2048} max={16384} step={1024} value={ramMB} disabled={hwLocked} onChange={(e) => setRamMB(Number(e.target.value))} />
                  </div>
                  <div>
                    <div className="tabular" style={{ fontSize: 13, fontWeight: 600 }}>Processors: {cpuCores} CPU Cores</div>
                    <input type="range" className="apple-slider" min={1} max={16} step={1} value={cpuCores} disabled={hwLocked} onChange={(e) => setCpuCores(Number(e.target.value))} />
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div>
                      <div style={{ fontSize: 13, fontWeight: 600 }}>UEFI + swtpm TPM 2.0 Security Chip</div>
                      <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>Required for Windows 11 installation</div>
                    </div>
                    <div
                      className={`mac-switch ${tpmEnabled ? 'on' : ''}`}
                      style={hwLocked ? { opacity: 0.45, pointerEvents: 'none' } : undefined}
                      onClick={() => !hwLocked && setTpmEnabled(!tpmEnabled)}
                    >
                      <div className="mac-switch-knob" />
                    </div>
                  </div>
                  <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 10, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <button
                      className="btn btn-sm"
                      disabled={hwLocked}
                      onClick={async () => {
                        await window.mudassirAPI.resetNvram(vm.id);
                        setNvramMsg('UEFI NVRAM reset cleanly to fresh OVMF_VARS.');
                      }}
                    >
                      Reset UEFI NVRAM
                    </button>
                    <button
                      className="btn btn-sm"
                      onClick={() => window.mudassirAPI.openLogs?.(vm.name)}
                    >
                      Open Logs
                    </button>
                    {onOpenDeps && (
                      <button className="btn btn-sm" onClick={onOpenDeps}>
                        Repair / Check Dependencies
                      </button>
                    )}
                  </div>
                  {nvramMsg && <div style={{ fontSize: 11.5, color: 'var(--status-green)' }}>{nvramMsg}</div>}
                </div>
              </div>
            )}

            {activeSection === 'display' && (
              <div>
                <h3 style={{ margin: '0 0 12px', fontSize: 17 }}>Display & Coherence</h3>
                <div className="glass-card" style={{ padding: 14, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 600 }}>Auto-Resize Guest Display Resolution</div>
                    <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>Automatically scales VM window when resizing macOS frame</div>
                  </div>
                  <div className={`mac-switch ${autoResize ? 'on' : ''}`} onClick={() => setAutoResize(!autoResize)}>
                    <div className="mac-switch-knob" />
                  </div>
                </div>
              </div>
            )}

            {activeSection === 'network' && (
              <div>
                <h3 style={{ margin: '0 0 12px', fontSize: 17 }}>Network & Audio</h3>
                <div className="glass-card" style={{ padding: 14, fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.6 }}>
                  <div><strong>Network Adapter:</strong> VirtIO Paravirtualized (`virtio-net-pci`, user-mode NAT)</div>
                  <div><strong>Audio Output:</strong> Native macOS CoreAudio (`ich9-intel-hda` + `hda-output`)</div>
                  <div><strong>Storage &amp; TRIM:</strong> VirtIO-SCSI + iothread + UNMAP/discard thin provisioning</div>
                  <div><strong>Virtualization Engine:</strong> Apple Hypervisor Framework (`-accel hvf` + Hyper-V enlightenments)</div>
                </div>
              </div>
            )}
          </div>
        </div>

        <div style={{ padding: '12px 18px', borderTop: '1px solid var(--border-subtle)', display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
          <button className="btn btn-sm" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-sm btn-primary" onClick={handleDone}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
