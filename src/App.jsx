import React, { useEffect, useState } from 'react';
import SetupWizard from './components/SetupWizard';
import ControlCenter from './components/ControlCenter';
import WindowModeView from './components/WindowModeView';
import TrayPopover from './components/TrayPopover';
import CoherenceOverlay from './components/CoherenceOverlay';
import { BrandLogo } from './components/Icons';

export default function App() {
  const [route, setRoute] = useState(window.location.hash.slice(1) || '/dashboard');

  useEffect(() => {
    window.mudassirAPI.getInitialRoute().then((r) => {
      if (r) setRoute(r);
    });
    const unsub = window.mudassirAPI.onNavigate((ev) => {
      if (ev.route) setRoute(ev.route);
    });
    return () => unsub();
  }, []);

  if (route === '/tray') {
    return <TrayPopover />;
  }

  if (route.startsWith('/coherence-window/')) {
    const [, , vmId, hwnd] = route.split('/');
    return <CoherenceOverlay vmId={vmId} hwnd={hwnd} />;
  }

  if (route.startsWith('/vm-window/')) {
    const vmId = route.split('/')[2];
    return <WindowModeView vmId={vmId} />;
  }

  return (
    <div className="app-shell">
      <div className="titlebar">
        <div className="titlebar-content">
          <BrandLogo size={18} />
          <span>HyperDesk</span>
        </div>
      </div>

      {route === '/wizard' ? (
        <SetupWizard onComplete={() => setRoute('/dashboard')} />
      ) : (
        <ControlCenter
          initialView={route === '/snapshots' ? 'snapshots' : 'dashboard'}
          onOpenWizard={() => setRoute('/wizard')}
        />
      )}
    </div>
  );
}
