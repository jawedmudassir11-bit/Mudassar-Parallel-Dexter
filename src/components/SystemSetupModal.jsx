import React, { useEffect, useRef, useState } from 'react';
import { BrandLogo, CheckCircleIcon } from './Icons';

export default function SystemSetupModal({ deps, onDepsUpdated, onClose, allowDismiss = false }) {
  const [installing, setInstalling] = useState(false);
  const [launchedTerminal, setLaunchedTerminal] = useState(false);
  const [checking, setChecking] = useState(false);
  const [importingIso, setImportingIso] = useState(false);
  const [showLogs, setShowLogs] = useState(true);
  const [logs, setLogs] = useState('');
  const [progress, setProgress] = useState(null);
  const [lockNotice, setLockNotice] = useState(null);
  const [errMsg, setErrMsg] = useState('');
  const [copied, setCopied] = useState(false);
  const [copiedLockCmd, setCopiedLockCmd] = useState(false);
  const logBoxRef = useRef(null);

  useEffect(() => {
    const unsubLog = window.mudassirAPI.onDepsInstallLog?.((line) => {
      const normalized = String(line).endsWith('\n') ? String(line) : `${line}\n`;
      if (/Waiting for lock on[^\n]*\.registry\.lock/i.test(normalized)) {
        setLockNotice({
          message:
            'MacPorts is waiting for its registry lock (background sync/install is running). Wait 1–2 minutes; if stuck, copy the lock recovery command.',
          recoveryCommand: deps?.macPortsLockRecoveryCmd
        });
      }
      setLogs((prev) => (prev + normalized).slice(-12000));
    });
    const unsubProg = window.mudassirAPI.onDownloadProgress?.((p) => {
      if (p && typeof p.percent === 'number') setProgress(p);
    });
    const unsubLock = window.mudassirAPI.onDepsLockNotice?.((notice) => {
      if (notice) setLockNotice(notice);
    });
    return () => {
      unsubLog?.();
      unsubProg?.();
      unsubLock?.();
    };
  }, [deps?.macPortsLockRecoveryCmd]);

  useEffect(() => {
    if (logBoxRef.current) {
      logBoxRef.current.scrollTop = logBoxRef.current.scrollHeight;
    }
  }, [logs]);

  useEffect(() => {
    if (deps?.allReady) {
      setProgress(null);
    }
  }, [deps?.allReady]);

  // Poll deps:check every 3 seconds when Terminal install was launched
  useEffect(() => {
    if (!launchedTerminal || deps?.allReady) return undefined;
    const timer = setInterval(async () => {
      try {
        const next = await window.mudassirAPI.checkDeps();
        onDepsUpdated?.(next);
      } catch {
        // ignore transient errors while Terminal installs
      }
    }, 3000);
    return () => clearInterval(timer);
  }, [launchedTerminal, deps?.allReady]);

  const handleRecheck = async () => {
    setChecking(true);
    setErrMsg('');
    try {
      const next = await window.mudassirAPI.checkDeps();
      onDepsUpdated?.(next);
    } catch (e) {
      setErrMsg(e.message || 'Check failed');
    } finally {
      setChecking(false);
    }
  };

  const handleInstall = async () => {
    setInstalling(true);
    setErrMsg('');
    setProgress(null);
    setShowLogs(true);
    setLogs((prev) => (prev ? `${prev}\n` : '') + 'Starting HyperDesk component installer...\n');
    try {
      const res = await window.mudassirAPI.installDeps();
      if (res?.launchedTerminal) {
        setLaunchedTerminal(true);
        setLogs(
          (prev) =>
            `${prev}Opened macOS Terminal — complete setup there. HyperDesk is polling every 3s...\n`
        );
      }
      if (res?.deps) {
        onDepsUpdated?.(res.deps);
      }
    } catch (e) {
      const msg = e.message || 'Installation failed';
      setErrMsg(msg);
      setLogs((prev) => `${prev}ERROR: ${msg}\n`);
    } finally {
      setInstalling(false);
    }
  };

  const handleCancel = async () => {
    try {
      await window.mudassirAPI.cancelDepsInstall?.();
    } catch {
      // ignore
    }
  };

  const handlePickLocalIso = async () => {
    setImportingIso(true);
    setErrMsg('');
    try {
      const res = await window.mudassirAPI.pickVirtioIso?.();
      if (res?.deps) {
        onDepsUpdated?.(res.deps);
      }
    } catch (e) {
      const msg = e.message || 'Could not import selected ISO';
      setErrMsg(msg);
      setLogs((prev) => `${prev}ERROR: ${msg}\n`);
    } finally {
      setImportingIso(false);
    }
  };

  const fallbackVirtioCmd =
    'mkdir -p "$HOME/Library/Application Support/HyperDesk/drivers" && ' +
    'curl -fSL --http1.1 --retry 3 "https://fedorapeople.org/groups/virt/virtio-win/direct-downloads/stable-virtio/virtio-win.iso" ' +
    '-o "$HOME/Library/Application Support/HyperDesk/drivers/virtio-win.iso.part" && ' +
    'mv "$HOME/Library/Application Support/HyperDesk/drivers/virtio-win.iso.part" "$HOME/Library/Application Support/HyperDesk/drivers/virtio-win.iso"';

  const manualCommand =
    deps?.manualCommand ||
    (!deps?.virtioIso
      ? fallbackVirtioCmd
      : deps?.arch === 'x64' || deps?.packageManager === 'port'
      ? 'sudo /opt/local/bin/port install qemu swtpm'
      : deps?.brew
      ? 'brew install qemu swtpm'
      : '/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)" && brew install qemu swtpm');

  const handleCopyManual = async () => {
    await window.mudassirAPI.copyText(manualCommand);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const items = [
    {
      label: 'QEMU Virtualization Engine',
      detail: deps?.qemu && deps?.qemuImg ? deps.qemu : 'qemu-system & qemu-img missing',
      ok: Boolean(deps?.qemu && deps?.qemuImg)
    },
    {
      label: 'Virtual TPM 2.0 (swtpm)',
      detail: deps?.swtpm || 'swtpm binary missing (required for Windows 11)',
      ok: Boolean(deps?.swtpm)
    },
    {
      label: 'EDK II UEFI Firmware',
      detail: deps?.uefiFirmware || 'edk2 OVMF code/vars firmware files missing',
      ok: Boolean(deps?.uefiFirmware)
    },
    {
      label: 'VirtIO Windows Drivers Pack',
      detail: deps?.virtioIso || 'virtio-win.iso (~700-840 MB) — auto-download or browse local ISO',
      ok: Boolean(deps?.virtioIso)
    }
  ];

  const ready = Boolean(deps?.allReady);

  return (
    <div className="modal-backdrop">
      <div className="modal-panel" style={{ maxWidth: 660, padding: '22px 26px', maxHeight: '90vh', overflowY: 'auto' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 14 }}>
          <BrandLogo size={42} />
          <div style={{ flex: 1 }}>
            <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>
              {ready ? 'System Components Ready' : 'System Setup Required'}
            </h2>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
              {ready
                ? 'All HyperDesk virtualization dependencies are verified and ready.'
                : `HyperDesk needs free open-source dependencies (${deps?.arch === 'arm64' ? 'Apple Silicon arm64' : 'Intel x64'}) before creating or running VMs.`}
            </div>
          </div>
          <span className={`pill ${ready ? 'pill-green' : 'pill-amber'}`}>
            {ready ? 'ALL READY' : 'SETUP NEEDED'}
          </span>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 12 }}>
          {items.map((it) => (
            <div
              key={it.label}
              className="glass-card"
              style={{ padding: '10px 14px', display: 'flex', alignItems: 'center', gap: 12 }}
            >
              <CheckCircleIcon ok={it.ok} size={18} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 600 }}>{it.label}</div>
                <div
                  style={{
                    fontSize: 11,
                    color: 'var(--text-secondary)',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis'
                  }}
                >
                  {it.detail}
                </div>
              </div>
              <span
                className={`pill ${it.ok ? 'pill-green' : 'pill-amber'}`}
                style={{
                  background: it.ok ? undefined : 'rgba(255, 69, 58, 0.16)',
                  color: it.ok ? undefined : '#ff6961',
                  borderColor: it.ok ? undefined : 'rgba(255, 69, 58, 0.38)'
                }}
              >
                {it.ok ? 'READY' : 'MISSING'}
              </span>
            </div>
          ))}
        </div>

        {deps?.needsMacPortsInstall && (
          <div
            className="glass-card"
            style={{
              padding: '10px 14px',
              marginBottom: 12,
              borderColor: 'rgba(10, 132, 255, 0.45)',
              background: 'rgba(10, 132, 255, 0.1)'
            }}
          >
            <div style={{ fontSize: 12.5, fontWeight: 700, marginBottom: 4 }}>
              Intel Mac Setup via MacPorts (Recommended)
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
              Homebrew 7.0 moved Intel Macs to Tier 3 without prebuilt bottles. Install MacPorts instead:
              <br />
              1. Run <code>xcode-select --install</code> in Terminal
              <br />
              2. Install the MacPorts <code>.pkg</code> matching your macOS version
              <br />
              3. Run <code>sudo /opt/local/bin/port install qemu swtpm</code>
            </div>
            <div style={{ marginTop: 8, display: 'flex', gap: 8 }}>
              <button
                className="btn btn-sm btn-primary"
                onClick={() => window.mudassirAPI.openExternal(deps?.macPortsUrl || 'https://www.macports.org/install.php')}
              >
                Open MacPorts Downloads ↗
              </button>
            </div>
          </div>
        )}

        {lockNotice && (
          <div
            className="glass-card"
            style={{
              padding: '9px 12px',
              marginBottom: 12,
              borderColor: 'rgba(255, 159, 10, 0.45)',
              background: 'rgba(255, 159, 10, 0.12)',
              fontSize: 11.5,
              color: '#ffd180'
            }}
          >
            <div style={{ marginBottom: 6 }}>{lockNotice.message}</div>
            {lockNotice.recoveryCommand && (
              <button
                className="btn btn-sm"
                onClick={async () => {
                  await window.mudassirAPI.copyText(lockNotice.recoveryCommand);
                  setCopiedLockCmd(true);
                  setTimeout(() => setCopiedLockCmd(false), 2000);
                }}
              >
                {copiedLockCmd ? '✓ Copied Lock Recovery Command' : 'Copy Stale Lock Recovery Command'}
              </button>
            )}
          </div>
        )}

        {deps?.smbdNotice && (
          <div
            className="glass-card"
            style={{
              padding: '8px 12px',
              marginBottom: 12,
              borderColor: 'rgba(255, 255, 255, 0.12)',
              fontSize: 11.5,
              color: 'var(--text-secondary)'
            }}
          >
            {deps.smbdNotice}
          </div>
        )}

        {progress && !ready && (
          <div style={{ marginBottom: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, marginBottom: 4 }}>
              <span>Downloading VirtIO Drivers...</span>
              <span className="tabular">
                {progress.percent}%
                {progress.totalMB > 0 ? ` (${progress.downloadedMB} / ${progress.totalMB} MB)` : ''}
                {progress.speedMBps > 0 ? ` • ${progress.speedMBps} MB/s` : ''}
              </span>
            </div>
            <div style={{ height: 6, borderRadius: 999, background: 'rgba(255,255,255,0.12)', overflow: 'hidden' }}>
              <div
                style={{
                  width: `${Math.max(2, progress.percent)}%`,
                  height: '100%',
                  background: 'var(--accent-blue)',
                  transition: 'width 200ms ease'
                }}
              />
            </div>
          </div>
        )}

        <div style={{ marginBottom: 12 }}>
          <button
            className="btn btn-sm"
            style={{ background: 'transparent', padding: '4px 8px', fontSize: 11.5 }}
            onClick={() => setShowLogs(!showLogs)}
          >
            {showLogs ? '▼ Hide Live Installer Logs' : '▶ Show Live Installer Logs'}
          </button>
          {showLogs && (
            <pre
              ref={logBoxRef}
              style={{
                margin: '6px 0 0',
                padding: 10,
                height: 100,
                overflowY: 'auto',
                borderRadius: 8,
                background: 'rgba(10, 12, 18, 0.85)',
                border: '1px solid var(--border-subtle)',
                fontSize: 11,
                fontFamily: 'ui-monospace, Menlo, monospace',
                color: '#cbd5e1',
                whiteSpace: 'pre-wrap'
              }}
            >
              {logs || 'Click "Install Missing Components" to download & install missing dependencies.'}
            </pre>
          )}
        </div>

        {errMsg && (
          <div style={{ marginBottom: 10, fontSize: 12, color: '#ff8a80' }}>
            {errMsg}
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button className="btn btn-sm" onClick={handleCopyManual} title={manualCommand}>
              {copied ? '✓ Copied Command' : 'Copy Manual Command'}
            </button>
            {!deps?.virtioIso && (
              <button className="btn btn-sm" onClick={handlePickLocalIso} disabled={importingIso || installing}>
                {importingIso ? 'Importing...' : 'Locate ISO...'}
              </button>
            )}
            <button className="btn btn-sm" onClick={handleRecheck} disabled={checking}>
              {checking ? 'Checking...' : 'Retry / Re-check'}
            </button>
          </div>

          <div style={{ display: 'flex', gap: 8 }}>
            {installing && (
              <button className="btn btn-sm" onClick={handleCancel}>
                Cancel
              </button>
            )}
            {(ready || allowDismiss) && (
              <button className="btn btn-sm" onClick={onClose}>
                {ready ? 'Continue to HyperDesk' : 'Later'}
              </button>
            )}
            {!ready && (
              <button className="btn btn-sm btn-primary" onClick={handleInstall} disabled={installing}>
                {installing
                  ? 'Installing Components...'
                  : launchedTerminal
                  ? 'Waiting for Terminal...'
                  : 'Install Missing Components'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
