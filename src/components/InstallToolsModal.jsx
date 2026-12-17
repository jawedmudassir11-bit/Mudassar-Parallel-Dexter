import React, { useState } from 'react';
import { BrandLogo, CheckCircleIcon } from './Icons';

export default function InstallToolsModal({ vm, toolsConnected, onClose }) {
  const [mounting, setMounting] = useState(false);
  const [mountedNotice, setMountedNotice] = useState('');

  const handleMount = async () => {
    setMounting(true);
    try {
      const res = await window.mudassirAPI.mountToolsIso(vm.id);
      if (!res.toolsIsoPath) {
        setMountedNotice('MudassirTools.iso not built yet — run Build Tools ISO or check resources.');
      } else if (res.liveMounted) {
        setMountedNotice('MudassirTools.iso hot-inserted into the running VM! Open DVD Drive in Windows and run Install-Mudassir-Tools.bat.');
      } else if (res.needsRestart) {
        setMountedNotice('MudassirTools.iso configured — Shut Down and Start the VM once for Windows to see the new CD drive.');
      } else {
        setMountedNotice('MudassirTools.iso and virtio-win.iso configured! Open DVD Drive inside Windows and run Install-Mudassir-Tools.bat.');
      }
    } catch (e) {
      setMountedNotice(`Could not mount Tools ISO: ${e.message || 'error'}`);
    } finally {
      setMounting(false);
    }
  };

  return (
    <div className="modal-backdrop">
      <div className="modal-panel" style={{ maxWidth: 540, padding: '22px 26px' }}>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', marginBottom: 16 }}>
          <BrandLogo size={54} />
          <h2 style={{ margin: '10px 0 3px', fontSize: 18, fontWeight: 700 }}>Install HyperDesk Tools in Windows</h2>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
            Install companion tools and VirtIO drivers (<code>vioscsi\w11\amd64</code>, <code>NetKVM\w11\amd64</code>, <code>Balloon\w11\amd64</code>)
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="glass-card" style={{ padding: '12px 14px' }}>
            <div style={{ fontSize: 13, fontWeight: 700 }}>1. Virtual Discs Mounted</div>
            <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginBottom: 8 }}>
              The required guest drivers are ready to mount:
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <CheckCircleIcon size={15} ok />
                <span>MudassirTools.iso (Guest Agent & Coherence)</span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <CheckCircleIcon size={15} ok />
                <span>virtio-win.iso (Windows guest drivers)</span>
              </div>
            </div>
          </div>

          <div className="glass-card" style={{ padding: '12px 14px', display: 'flex', gap: 12, alignItems: 'center' }}>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 13, fontWeight: 700 }}>2. Run One-Click Installer</div>
              <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', margin: '4px 0 8px' }}>
                In Windows File Explorer, open the mounted DVD drive and run:
              </div>
              <div
                style={{
                  background: 'rgba(18, 20, 28, 0.8)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: 6,
                  padding: '6px 10px',
                  fontFamily: 'ui-monospace, Menlo, monospace',
                  fontSize: 12
                }}
              >
                Install-Mudassir-Tools.bat
              </div>
            </div>
            {/* Mini Explorer visual illustration matching Figure 9 */}
            <div
              style={{
                width: 146,
                height: 78,
                borderRadius: 8,
                background: '#161a24',
                border: '1px solid var(--border-subtle)',
                padding: 8,
                fontSize: 9.5,
                color: 'var(--text-secondary)'
              }}
            >
              <div style={{ fontWeight: 700, color: '#fff', marginBottom: 6 }}>File Explorer • DVD (D:)</div>
              <div style={{ padding: '4px 6px', borderRadius: 4, background: 'rgba(10,132,255,0.28)', color: '#fff' }}>
                Install-Mudassir-Tools.bat
              </div>
              <div style={{ marginTop: 4, opacity: 0.7 }}>mudassir-guest-agent.exe</div>
            </div>
          </div>

          <div className="glass-card" style={{ padding: '12px 14px' }}>
            <div style={{ fontSize: 13, fontWeight: 700 }}>3. Unlock Seamless Features</div>
            <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginBottom: 8 }}>
              Installs guest tools to unlock seamless performance:
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6, fontSize: 10.5, textAlign: 'center' }}>
              {['Coherence Mode', 'Shared Clipboard', 'Auto-Resize', 'Shared Folders'].map((feat) => (
                <div
                  key={feat}
                  style={{
                    padding: '6px 4px',
                    borderRadius: 6,
                    background: 'rgba(255,255,255,0.05)',
                    border: '1px solid var(--border-subtle)'
                  }}
                >
                  {feat}
                </div>
              ))}
            </div>
          </div>
        </div>

        {mountedNotice && (
          <div style={{ marginTop: 10, fontSize: 12, color: 'var(--status-green)' }}>{mountedNotice}</div>
        )}

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 16 }}>
          <div
            className="glass-card"
            style={{
              padding: '6px 12px',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 7,
              fontSize: 11.5,
              borderRadius: 999
            }}
          >
            <span className={`status-dot ${toolsConnected ? 'dot-green' : 'dot-amber'}`} />
            <span>{toolsConnected ? 'virtio-serial Connected' : 'Waiting for virtio-serial connection...'}</span>
          </div>

          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn btn-sm" onClick={onClose}>
              Cancel
            </button>
            <button className="btn btn-sm btn-primary" onClick={handleMount} disabled={mounting}>
              {mounting ? 'Mounting...' : 'Mount Tools ISO Now'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
