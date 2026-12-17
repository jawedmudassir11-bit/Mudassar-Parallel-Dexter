import React, { useEffect, useState } from 'react';
import { BrandLogo, WindowsIcon } from './Icons';

export default function TrayPopover() {
  const [vms, setVms] = useState([]);
  const [showStartMenu, setShowStartMenu] = useState(false);

  const load = async () => {
    const list = await window.mudassirAPI.listVms();
    setVms(list);
  };

  useEffect(() => {
    load();
    const unsub = window.mudassirAPI.onVmStateChanged(() => load());
    const unsubVms = window.mudassirAPI.onVmsUpdated ? window.mudassirAPI.onVmsUpdated(() => load()) : () => {};
    const unsubApps = window.mudassirAPI.onStartMenuApps(() => load());
    return () => {
      unsub();
      unsubVms();
      unsubApps();
    };
  }, []);

  const activeVm = vms.find((v) => v.runtime?.status === 'running') || vms[0] || null;
  const rt = activeVm?.runtime || { status: 'stopped', viewMode: 'window', startMenuApps: [] };

  const defaultApps = [
    { name: 'File Explorer', path: 'explorer.exe' },
    { name: 'Notepad', path: 'notepad.exe' },
    { name: 'Command Prompt', path: 'cmd.exe' },
    { name: 'Microsoft Edge', path: 'msedge.exe' }
  ];
  const startApps = rt.startMenuApps?.length ? rt.startMenuApps : defaultApps;

  return (
    <div
      style={{
        width: '100%',
        height: '100%',
        padding: 12,
        background: 'rgba(26, 28, 36, 0.94)',
        borderRadius: 12,
        border: '1px solid rgba(255,255,255,0.14)',
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        overflow: 'hidden'
      }}
    >
      {/* Header matching Figure 8 Popover */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <BrandLogo size={32} />
        <div>
          <div style={{ fontSize: 13.5, fontWeight: 700 }}>HyperDesk</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11.5, color: rt.viewMode === 'coherence' ? 'var(--status-green)' : 'var(--text-secondary)' }}>
            <span className={`status-dot ${rt.status === 'running' ? 'dot-green' : 'dot-gray'}`} />
            {rt.viewMode === 'coherence' ? 'Coherence Mode Active' : rt.status === 'running' ? 'Virtual Machine Running' : 'Control Center Ready'}
          </div>
        </div>
      </div>

      {/* Mode Switcher */}
      <div className="segmented" style={{ width: '100%', justifyContent: 'space-between' }}>
        {['window', 'fullscreen', 'coherence'].map((m) => (
          <button
            key={m}
            style={{ flex: 1, textTransform: 'capitalize' }}
            disabled={!activeVm || rt.status !== 'running' || (m === 'coherence' && !rt.toolsConnected)}
            title={m === 'coherence' && !rt.toolsConnected ? 'Install Mudassir Tools in Windows first' : undefined}
            className={rt.viewMode === m ? 'active' : ''}
            onClick={() => activeVm && window.mudassirAPI.setViewMode(activeVm.id, m)}
          >
            {m === 'fullscreen' ? 'Full Screen' : m}
          </button>
        ))}
      </div>

      {/* Windows Start Menu Button */}
      <button
        className="btn"
        style={{ width: '100%', justifyContent: 'center', background: 'rgba(255,255,255,0.08)' }}
        onClick={() => setShowStartMenu(!showStartMenu)}
      >
        <WindowsIcon size={15} /> Windows Start Menu
      </button>

      {showStartMenu && (
        <div className="glass-card scroll-y" style={{ maxHeight: 96, flexShrink: 1, padding: 6, display: 'flex', flexDirection: 'column', gap: 3 }}>
          {!rt.toolsConnected && (
            <div style={{ fontSize: 10.5, color: 'var(--status-amber)', padding: '2px 6px' }}>
              {rt.status === 'running' ? 'Install Mudassir Tools for live app launch' : 'Start VM to launch Windows apps'}
            </div>
          )}
          {startApps.map((app) => (
            <button
              key={app.name}
              className="btn btn-sm"
              disabled={!activeVm || rt.status !== 'running' || !rt.toolsConnected}
              style={{ justifyContent: 'flex-start', background: 'transparent', borderColor: 'transparent' }}
              onClick={() => activeVm && window.mudassirAPI.launchGuestApp(activeVm.id, app.path)}
            >
              {app.name}
            </button>
          ))}
        </div>
      )}

      {/* Quick Actions */}
      <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 8, display: 'flex', flexDirection: 'column', gap: 3 }}>
        {activeVm && (
          <div style={{ fontSize: 12, padding: '4px 8px', color: 'var(--text-secondary)' }}>
            {activeVm.name} ({rt.status})
          </div>
        )}
        <button
          className="btn btn-sm"
          style={{ justifyContent: 'flex-start', background: 'transparent', borderColor: 'transparent' }}
          onClick={() => window.mudassirAPI.openMainView('/dashboard')}
        >
          Virtual Machines...
        </button>
        {rt.status === 'stopped' ? (
          <button
            className="btn btn-sm"
            style={{ justifyContent: 'flex-start', background: 'transparent', borderColor: 'transparent' }}
            disabled={!activeVm}
            onClick={() => activeVm && window.mudassirAPI.startVm(activeVm.id)}
          >
            Start VM
          </button>
        ) : (
          <button
            className="btn btn-sm"
            style={{ justifyContent: 'flex-start', background: 'transparent', borderColor: 'transparent' }}
            disabled={!activeVm || (rt.status !== 'running' && rt.status !== 'paused')}
            onClick={() =>
              activeVm &&
              (rt.status === 'paused'
                ? window.mudassirAPI.resumeVm(activeVm.id)
                : window.mudassirAPI.pauseVm(activeVm.id))
            }
          >
            {rt.status === 'paused' ? 'Resume' : 'Pause'}
          </button>
        )}
        <button
          className="btn btn-sm"
          style={{ justifyContent: 'flex-start', background: 'transparent', borderColor: 'transparent' }}
          disabled={!activeVm || rt.status === 'stopped'}
          onClick={() => activeVm && window.mudassirAPI.stopVm(activeVm.id, false)}
        >
          Shut Down
        </button>
        <button
          className="btn btn-sm"
          style={{ justifyContent: 'flex-start', background: 'transparent', borderColor: 'transparent' }}
          onClick={() => window.mudassirAPI.openMainView('/wizard')}
        >
          Preferences & Setup...
        </button>
      </div>

      <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 6, marginTop: 'auto' }}>
        <button
          className="btn btn-sm"
          style={{ width: '100%', justifyContent: 'flex-start', background: 'transparent', borderColor: 'transparent' }}
          onClick={() => window.mudassirAPI.quitApp()}
        >
          Quit HyperDesk
        </button>
      </div>
    </div>
  );
}
