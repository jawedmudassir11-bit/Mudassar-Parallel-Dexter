import React, { useEffect, useState } from 'react';
import { CameraIcon } from './Icons';

export default function SnapshotsView({ vm, vmStatus = 'stopped', onBackToDashboard }) {
  const [snapshots, setSnapshots] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [busy, setBusy] = useState(false);
  const [newName, setNewName] = useState('');
  const [err, setErr] = useState('');

  const load = async () => {
    if (!vm) return;
    const list = await window.mudassirAPI.listSnapshots(vm.id);
    setSnapshots(list);
    if (list.length > 0 && !selectedId) {
      setSelectedId(list[list.length - 1].id);
    }
  };

  useEffect(() => {
    load();
  }, [vm?.id]);

  const handleTakeSnapshot = async () => {
    let forceLive = false;
    if (vmStatus === 'running') {
      const ok = window.confirm(
        'Live snapshots under Apple HVF can freeze or fail. Shut down the VM first for an offline .qcow2 snapshot, or click OK to attempt a live snapshot anyway.'
      );
      if (!ok) return;
      forceLive = true;
    }
    setBusy(true);
    setErr('');
    try {
      const label = newName.trim() || `Snapshot ${snapshots.length + 1}`;
      const next = await window.mudassirAPI.createSnapshot(vm.id, label, 'Saved .qcow2 checkpoint', '', forceLive);
      setSnapshots(next);
      setNewName('');
      if (next.length > 0) setSelectedId(next[next.length - 1].id);
    } catch (e) {
      setErr(e.message || 'Could not create snapshot');
    } finally {
      setBusy(false);
    }
  };

  const handleRestore = async () => {
    if (!selectedId) return;
    let forceLive = false;
    if (vmStatus === 'running') {
      const ok = window.confirm(
        'Restoring a live snapshot under Apple HVF can fail. Shut down the VM first for an offline restore, or click OK to force live restore.'
      );
      if (!ok) return;
      forceLive = true;
    }
    setBusy(true);
    setErr('');
    try {
      const next = await window.mudassirAPI.restoreSnapshot(vm.id, selectedId, forceLive);
      setSnapshots(next);
    } catch (e) {
      setErr(e.message || 'Failed to restore snapshot');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!selectedId) return;
    setBusy(true);
    try {
      const next = await window.mudassirAPI.deleteSnapshot(vm.id, selectedId);
      setSnapshots(next);
      setSelectedId(next[next.length - 1]?.id || null);
    } finally {
      setBusy(false);
    }
  };

  const totalGB = snapshots.reduce((sum, s) => sum + (Number(s.sizeGB) || 0), 0).toFixed(1);

  return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', padding: '18px 24px', overflow: 'hidden' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <button className="btn btn-sm" onClick={onBackToDashboard}>
              ← Back
            </button>
            <h2 style={{ margin: 0, fontSize: 19, fontWeight: 700 }}>Snapshots — {vm?.name}</h2>
          </div>
          <div className="tabular" style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
            {snapshots.length} Snapshots • Total space: {totalGB} GB
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <input
            type="text"
            placeholder="Snapshot name..."
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            style={{
              background: 'rgba(18, 20, 28, 0.75)',
              border: '1px solid var(--border-subtle)',
              color: '#fff',
              borderRadius: 7,
              padding: '6px 10px',
              fontSize: 12,
              outline: 'none',
              width: 150
            }}
          />
          <button className="btn btn-sm btn-primary" onClick={handleTakeSnapshot} disabled={busy}>
            + Take Snapshot
          </button>
          <button className="btn btn-sm" onClick={handleRestore} disabled={busy || !selectedId}>
            Restore Selected
          </button>
          <button className="btn btn-sm btn-danger" onClick={handleDelete} disabled={busy || !selectedId}>
            Delete
          </button>
        </div>
      </div>

      {err && <div style={{ color: 'var(--status-red)', fontSize: 12, marginBottom: 10 }}>{err}</div>}
      {vmStatus === 'running' && (
        <div
          className="glass-card"
          style={{
            padding: '8px 12px',
            marginBottom: 10,
            borderColor: 'rgba(255, 159, 10, 0.45)',
            background: 'rgba(255, 159, 10, 0.1)',
            color: '#ffd180',
            fontSize: 11.5
          }}
        >
          Tip: Under Apple HVF, offline snapshots taken while the VM is Powered Off are fast and reliable; live snapshots can pause/fail on Windows.
        </div>
      )}

      {/* Vertical Snapshot Timeline (Figure 11) */}
      <div className="scroll-y" style={{ flex: 1, padding: '8px 6px 16px' }}>
        {snapshots.length === 0 ? (
          <div className="glass-card" style={{ padding: 36, textAlign: 'center', color: 'var(--text-secondary)' }}>
            <CameraIcon size={28} />
            <div style={{ marginTop: 10, fontSize: 14, fontWeight: 600, color: '#fff' }}>No .qcow2 snapshots captured yet</div>
            <div style={{ fontSize: 12, marginTop: 4 }}>
              Click "+ Take Snapshot" before major Windows updates or software installs for instant rollback.
            </div>
          </div>
        ) : (
          <div style={{ position: 'relative', paddingLeft: 28, display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div
              style={{
                position: 'absolute',
                left: 11,
                top: 24,
                bottom: 24,
                width: 2,
                background: 'rgba(10, 132, 255, 0.35)'
              }}
            />
            {snapshots.map((snap, idx) => {
              const isSelected = snap.id === selectedId;
              return (
                <div
                  key={snap.id}
                  onClick={() => setSelectedId(snap.id)}
                  className="glass-card"
                  style={{
                    position: 'relative',
                    padding: 14,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 16,
                    cursor: 'pointer',
                    border: isSelected ? '1.5px solid #0A84FF' : '1px solid var(--border-subtle)',
                    background: isSelected ? 'rgba(10, 132, 255, 0.14)' : 'var(--bg-card)'
                  }}
                >
                  {/* Timeline node */}
                  <div
                    style={{
                      position: 'absolute',
                      left: -23,
                      width: 12,
                      height: 12,
                      borderRadius: '50%',
                      background: snap.active ? '#0A84FF' : '#2b3040',
                      border: '2px solid #0A84FF',
                      boxShadow: snap.active ? '0 0 10px rgba(10,132,255,0.8)' : 'none'
                    }}
                  />

                  {/* Desktop Thumbnail */}
                  <div
                    style={{
                      width: 130,
                      height: 76,
                      borderRadius: 8,
                      background: 'linear-gradient(135deg, #102a5c, #0b1836)',
                      border: '1px solid var(--border-subtle)',
                      flexShrink: 0,
                      overflow: 'hidden',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center'
                    }}
                  >
                    {snap.thumbnailDataUrl ? (
                      <img src={snap.thumbnailDataUrl} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                    ) : (
                      <span style={{ fontSize: 11, color: 'rgba(255,255,255,0.55)' }}>QCOW2 #{idx + 1}</span>
                    )}
                  </div>

                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 14.5, fontWeight: 700 }}>
                      {idx + 1}. {snap.name} ({snap.deltaMB !== undefined ? `${snap.deltaMB} MB delta` : `${snap.sizeGB} GB`})
                    </div>
                    <div className="tabular" style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 3 }}>
                      Created: {new Date(snap.createdAt).toLocaleString()} • {snap.note}
                    </div>
                    <div style={{ marginTop: 8 }}>
                      {snap.active ? (
                        <span className="pill pill-blue">You are currently running from this snapshot</span>
                      ) : (
                        <span className="pill pill-gray">Saved Checkpoint</span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div
        style={{
          marginTop: 8,
          padding: '8px 12px',
          borderRadius: 8,
          background: 'rgba(255,255,255,0.04)',
          fontSize: 11.5,
          color: 'var(--text-muted)'
        }}
      >
        Snapshots capture the exact virtual machine disk & state inside <code>disk.qcow2</code>. Select any snapshot above to restore or delete.
      </div>
    </div>
  );
}
