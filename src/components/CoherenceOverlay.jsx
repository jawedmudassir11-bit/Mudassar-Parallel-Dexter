import React, { useEffect, useRef, useState } from 'react';

function keyToWinVk(e) {
  const vkMap = {
    Backspace: 0x08,
    Tab: 0x09,
    Enter: 0x0d,
    Shift: 0x10,
    Control: 0x11,
    Alt: 0x12,
    Escape: 0x1b,
    ' ': 0x20,
    PageUp: 0x21,
    PageDown: 0x22,
    End: 0x23,
    Home: 0x24,
    ArrowLeft: 0x25,
    ArrowUp: 0x26,
    ArrowRight: 0x27,
    ArrowDown: 0x28,
    Delete: 0x2e
  };
  if (vkMap[e.key]) return vkMap[e.key];
  if (e.key.length === 1) {
    const ch = e.key.toUpperCase().charCodeAt(0);
    if ((ch >= 0x30 && ch <= 0x5a) || ch === 0x20) return ch;
  }
  return e.keyCode || 0;
}

export default function CoherenceOverlay({ vmId, hwnd }) {
  const [frame, setFrame] = useState(null);
  const rootRef = useRef(null);

  useEffect(() => {
    const target = Number(hwnd);
    if (window.mudassirAPI?.coherenceGetLatestFrame) {
      window.mudassirAPI.coherenceGetLatestFrame(vmId, target).then((cached) => {
        if (cached?.dataBase64) setFrame(cached);
      });
    }
    const unsub = window.mudassirAPI.onCoherenceFrame((ev) => {
      if (ev.vmId === vmId && ev.delta?.hwnd === target && ev.delta?.dataBase64) {
        setFrame(ev.delta);
      }
    });
    return () => unsub();
  }, [vmId, hwnd]);

  const forwardMouse = (kind, e) => {
    if (!frame?.bounds || !rootRef.current) return;
    const rect = rootRef.current.getBoundingClientRect();
    const rx = (e.clientX - rect.left) / Math.max(1, rect.width);
    const ry = (e.clientY - rect.top) / Math.max(1, rect.height);
    const x = frame.bounds.x + Math.round(rx * frame.bounds.width);
    const y = frame.bounds.y + Math.round(ry * frame.bounds.height);
    window.mudassirAPI.coherenceSendInput(vmId, {
      kind,
      x,
      y,
      button: e.button === 2 ? 'right' : e.button === 1 ? 'middle' : 'left'
    });
  };

  const forwardWheel = (e) => {
    if (!frame?.bounds || !rootRef.current) return;
    const rect = rootRef.current.getBoundingClientRect();
    const rx = (e.clientX - rect.left) / Math.max(1, rect.width);
    const ry = (e.clientY - rect.top) / Math.max(1, rect.height);
    window.mudassirAPI.coherenceSendInput(vmId, {
      kind: 'wheel',
      x: frame.bounds.x + Math.round(rx * frame.bounds.width),
      y: frame.bounds.y + Math.round(ry * frame.bounds.height),
      deltaY: Math.round(-e.deltaY)
    });
  };

  const forwardKey = (kind, e) => {
    if (e.metaKey && e.ctrlKey && e.key.toLowerCase() === 'c') return;
    const vkCode = keyToWinVk(e);
    if (!vkCode) return;
    e.preventDefault();
    window.mudassirAPI.coherenceSendInput(vmId, {
      kind,
      vkCode,
      scanCode: 0
    });
  };

  return (
    <div
      ref={rootRef}
      tabIndex={0}
      style={{
        width: '100vw',
        height: '100vh',
        overflow: 'hidden',
        borderRadius: 10,
        outline: 'none',
        boxShadow: '0 18px 40px rgba(0,0,0,0.48)',
        background: '#1c1e26'
      }}
      onClick={() => rootRef.current?.focus()}
      onContextMenu={(e) => e.preventDefault()}
      onMouseMove={(e) => forwardMouse('mousemove', e)}
      onMouseDown={(e) => {
        rootRef.current?.focus();
        forwardMouse('mousedown', e);
      }}
      onMouseUp={(e) => forwardMouse('mouseup', e)}
      onWheel={forwardWheel}
      onKeyDown={(e) => forwardKey('keydown', e)}
      onKeyUp={(e) => forwardKey('keyup', e)}
    >
      {frame?.dataBase64 && (
        <img
          src={`data:image/png;base64,${frame.dataBase64}`}
          alt=""
          draggable={false}
          style={{ width: '100%', height: '100%', display: 'block', objectFit: 'fill' }}
        />
      )}
    </div>
  );
}
