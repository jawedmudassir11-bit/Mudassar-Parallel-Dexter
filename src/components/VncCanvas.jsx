import React, { useEffect, useRef, useState } from 'react';

function keyEventToX11Keysym(e) {
  const map = {
    Backspace: 0xff08,
    Tab: 0xff09,
    Enter: 0xff0d,
    Pause: 0xff13,
    Escape: 0xff1b,
    PrintScreen: 0xff61,
    Insert: 0xff63,
    ContextMenu: 0xff67,
    NumLock: 0xff7f,
    Delete: 0xffff,
    Home: 0xff50,
    ArrowLeft: 0xff51,
    ArrowUp: 0xff52,
    ArrowRight: 0xff53,
    ArrowDown: 0xff54,
    PageUp: 0xff55,
    PageDown: 0xff56,
    End: 0xff57,
    Shift: 0xffe1,
    Control: 0xffe3,
    CapsLock: 0xffe5,
    Alt: 0xffe9,
    Meta: 0xffe7
  };
  if (map[e.key]) return map[e.key];
  if (e.key.length === 1) {
    const code = e.key.codePointAt(0);
    if (code <= 0xff) return code;
    return 0x01000000 | code;
  }
  if (/^F([1-9]|1[0-2])$/.test(e.key)) {
    return 0xffbd + parseInt(e.key.slice(1), 10);
  }
  return 0;
}

function browserButtonsToRfbMask(buttons) {
  let mask = 0;
  if (buttons & 1) mask |= 1; // Left
  if (buttons & 4) mask |= 2; // Middle
  if (buttons & 2) mask |= 4; // Right
  return mask;
}

export default function VncCanvas({ vmId, interactive = false, status, fallbackNotice, style = {} }) {
  const canvasRef = useRef(null);
  const resRef = useRef({ width: 640, height: 480 });
  const [hasFrames, setHasFrames] = useState(false);

  const ensureCanvasSize = (w, h) => {
    const canvas = canvasRef.current;
    if (!canvas || w <= 0 || h <= 0) return;
    if (canvas.width !== w || canvas.height !== h) {
      // Preserve existing content across resize if possible
      const tmp = document.createElement('canvas');
      tmp.width = canvas.width;
      tmp.height = canvas.height;
      const tctx = tmp.getContext('2d');
      if (tctx && canvas.width > 0 && canvas.height > 0) {
        tctx.drawImage(canvas, 0, 0);
      }
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (ctx && tmp.width > 0 && tmp.height > 0) {
        ctx.drawImage(tmp, 0, 0);
      }
      resRef.current = { width: w, height: h };
    }
  };

  useEffect(() => {
    if (!window.mudassirAPI) return undefined;

    const unsubSize = window.mudassirAPI.onVncSize((ev) => {
      if (ev.vmId === vmId) {
        ensureCanvasSize(ev.width, ev.height);
      }
    });

    const unsubFrame = window.mudassirAPI.onVncFrame((rect) => {
      if (rect.vmId !== vmId || !canvasRef.current) return;
      if (rect.fbWidth && rect.fbHeight) {
        ensureCanvasSize(rect.fbWidth, rect.fbHeight);
      } else if (rect.x + rect.w > resRef.current.width || rect.y + rect.h > resRef.current.height) {
        ensureCanvasSize(Math.max(resRef.current.width, rect.x + rect.w), Math.max(resRef.current.height, rect.y + rect.h));
      }
      const ctx = canvasRef.current.getContext('2d');
      if (!ctx || !rect.w || !rect.h) return;
      const raw = rect.data instanceof ArrayBuffer ? new Uint8ClampedArray(rect.data) : new Uint8ClampedArray(rect.data.buffer || rect.data);
      const expected = rect.w * rect.h * 4;
      if (raw.length < expected) return;
      const img = new ImageData(raw.subarray(0, expected), rect.w, rect.h);
      ctx.putImageData(img, rect.x, rect.y);
      setHasFrames(true);
    });

    return () => {
      unsubSize();
      unsubFrame();
    };
  }, [vmId]);

  useEffect(() => {
    if (status !== 'running') {
      setHasFrames(false);
      return;
    }
    if (interactive && canvasRef.current) {
      canvasRef.current.focus();
    }
    if (window.mudassirAPI?.vncRequestRefresh) {
      window.mudassirAPI.vncRequestRefresh(vmId);
      const t1 = setTimeout(() => window.mudassirAPI.vncRequestRefresh(vmId), 450);
      const t2 = setTimeout(() => window.mudassirAPI.vncRequestRefresh(vmId), 1400);
      return () => {
        clearTimeout(t1);
        clearTimeout(t2);
      };
    }
    return undefined;
  }, [vmId, status]);

  useEffect(() => {
    if (interactive && status === 'running' && hasFrames && canvasRef.current) {
      canvasRef.current.focus();
    }
  }, [interactive, status, hasFrames]);

  const mapPointer = (e) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const { width, height } = resRef.current;
    // Account for object-fit: contain letterboxing/pillarboxing
    const scale = Math.min(rect.width / Math.max(1, width), rect.height / Math.max(1, height));
    const drawW = width * scale;
    const drawH = height * scale;
    const offsetX = rect.left + (rect.width - drawW) / 2;
    const offsetY = rect.top + (rect.height - drawH) / 2;
    const x = Math.max(0, Math.min(width - 1, Math.round(((e.clientX - offsetX) / Math.max(1, drawW)) * width)));
    const y = Math.max(0, Math.min(height - 1, Math.round(((e.clientY - offsetY) / Math.max(1, drawH)) * height)));
    return { x, y };
  };

  const handleMouse = (e, overrideButtons) => {
    if (!interactive || !window.mudassirAPI || status !== 'running') return;
    const { x, y } = mapPointer(e);
    const mask = overrideButtons !== undefined ? browserButtonsToRfbMask(overrideButtons) : browserButtonsToRfbMask(e.buttons);
    window.mudassirAPI.vncSendPointer(vmId, x, y, mask);
  };

  const handleWheel = (e) => {
    if (!interactive || !window.mudassirAPI?.vncSendWheel || status !== 'running' || !e.deltaY) return;
    e.preventDefault();
    const { x, y } = mapPointer(e);
    window.mudassirAPI.vncSendWheel(vmId, x, y, e.deltaY);
  };

  const handleKey = (e, down) => {
    if (!interactive || !window.mudassirAPI || status !== 'running') return;
    // Allow macOS app window shortcuts (Cmd+Q, Cmd+W, Cmd+M, Cmd+H, Ctrl+Cmd+C)
    if (e.metaKey && ['q', 'w', 'm', 'h'].includes(e.key.toLowerCase())) return;
    if (e.metaKey && e.ctrlKey && e.key.toLowerCase() === 'c') return;
    const sym = keyEventToX11Keysym(e);
    if (sym) {
      e.preventDefault();
      e.stopPropagation();
      window.mudassirAPI.vncSendKey(vmId, sym, down);
    }
  };

  return (
    <div
      tabIndex={interactive ? 0 : -1}
      onClick={() => interactive && canvasRef.current?.focus()}
      onKeyDown={(e) => handleKey(e, true)}
      onKeyUp={(e) => handleKey(e, false)}
      style={{
        position: 'relative',
        flex: 1,
        width: '100%',
        height: '100%',
        minHeight: 0,
        outline: 'none',
        background: 'linear-gradient(135deg, #0b1936 0%, #0d2b57 45%, #071225 100%)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden',
        ...style
      }}
    >
      {/* Keep canvas hidden until first valid frame arrives */}
      <canvas
        ref={canvasRef}
        tabIndex={interactive ? 0 : -1}
        onClick={() => interactive && canvasRef.current?.focus()}
        onMouseMove={(e) => handleMouse(e)}
        onMouseDown={(e) => {
          if (interactive && canvasRef.current) canvasRef.current.focus();
          handleMouse(e);
        }}
        onMouseUp={(e) => handleMouse(e, e.buttons)}
        onWheel={handleWheel}
        onKeyDown={(e) => handleKey(e, true)}
        onKeyUp={(e) => handleKey(e, false)}
        onContextMenu={(e) => e.preventDefault()}
        style={{
          width: '100%',
          height: '100%',
          objectFit: 'contain',
          outline: 'none',
          background: '#000',
          display: hasFrames && status === 'running' ? 'block' : 'none',
          cursor: interactive ? 'default' : 'pointer'
        }}
      />

      {(!hasFrames || status !== 'running') && (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 10,
            color: 'rgba(255,255,255,0.85)',
            textAlign: 'center',
            padding: 24,
            maxWidth: 520
          }}
        >
          <div
            style={{
              width: 58,
              height: 58,
              borderRadius: 14,
              background: 'rgba(10, 132, 255, 0.16)',
              border: '1px solid rgba(64, 156, 255, 0.35)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center'
            }}
          >
            <svg width="28" height="28" viewBox="0 0 24 24" fill="#38A5FF">
              <rect x="2" y="2" width="9" height="9" rx="1.2" />
              <rect x="13" y="2" width="9" height="9" rx="1.2" />
              <rect x="2" y="13" width="9" height="9" rx="1.2" />
              <rect x="13" y="13" width="9" height="9" rx="1.2" />
            </svg>
          </div>
          <div style={{ fontSize: 14.5, fontWeight: 600 }}>
            {status === 'running'
              ? 'Connecting to VM Display Framebuffer...'
              : status === 'paused'
              ? 'Virtual Machine Paused'
              : 'Virtual Machine Powered Off'}
          </div>
          <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.62)' }}>
            {status === 'running'
              ? 'Apple Hypervisor (HVF) + Local VNC Canvas Active'
              : fallbackNotice
              ? fallbackNotice
              : 'Click Start in Control Center to boot Windows 11'}
          </div>
        </div>
      )}
    </div>
  );
}
