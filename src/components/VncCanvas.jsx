import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  mapClientToFramebuffer,
  computeCanvasCursorState,
  browserButtonsToRfbMask,
  drainHeldModifierKeysyms,
  resolvePointerEventAction,
  translateKeyboardEvent
} from '../utils/pointerMath';

export default function VncCanvas({
  vmId,
  interactive = false,
  status,
  fallbackNotice,
  pointerLockMode = false,
  onPointerLockChange,
  mapCmdToCtrl = false,
  hideHostCursor = true,
  toolsConnected = false,
  style = {}
}) {
  const canvasRef = useRef(null);
  const resRef = useRef({ width: 640, height: 480 });
  const virtualPosRef = useRef({ x: 320, y: 240 });
  const heldModifiersRef = useRef(new Set());
  const [hasFrames, setHasFrames] = useState(false);
  const [insideContent, setInsideContent] = useState(false);
  const [pointerLocked, setPointerLocked] = useState(false);

  const releaseAllModifiers = useCallback(() => {
    if (!window.mudassirAPI?.vncSendKey) {
      heldModifiersRef.current.clear();
      return;
    }
    const syms = drainHeldModifierKeysyms(heldModifiersRef.current);
    for (const sym of syms) {
      window.mudassirAPI.vncSendKey(vmId, sym, false);
    }
  }, [vmId]);

  const ensureCanvasSize = (w, h) => {
    const canvas = canvasRef.current;
    if (!canvas || w <= 0 || h <= 0) return;
    if (canvas.width !== w || canvas.height !== h) {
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
      virtualPosRef.current = {
        x: Math.min(w - 1, Math.max(0, virtualPosRef.current.x)),
        y: Math.min(h - 1, Math.max(0, virtualPosRef.current.y))
      };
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
        ensureCanvasSize(
          Math.max(resRef.current.width, rect.x + rect.w),
          Math.max(resRef.current.height, rect.y + rect.h)
        );
      }
      const ctx = canvasRef.current.getContext('2d');
      if (!ctx || !rect.w || !rect.h) return;
      const raw =
        rect.data instanceof ArrayBuffer
          ? new Uint8ClampedArray(rect.data)
          : new Uint8ClampedArray(rect.data.buffer || rect.data);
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
      setInsideContent(false);
      releaseAllModifiers();
      if (document.pointerLockElement === canvasRef.current) {
        document.exitPointerLock?.();
      }
      return undefined;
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
        releaseAllModifiers();
      };
    }
    return () => releaseAllModifiers();
  }, [vmId, status, interactive, releaseAllModifiers]);

  useEffect(() => {
    if (interactive && status === 'running' && hasFrames && canvasRef.current) {
      canvasRef.current.focus();
    }
  }, [interactive, status, hasFrames]);

  // Release stuck modifier keys and restore cursor on focus loss, Cmd+Tab, or tab hide
  useEffect(() => {
    const onBlurOrHidden = () => {
      releaseAllModifiers();
      setInsideContent(false);
      if (document.pointerLockElement === canvasRef.current) {
        document.exitPointerLock?.();
      }
    };
    const onVisibility = () => {
      if (document.hidden) onBlurOrHidden();
    };
    const onPointerLockChange = () => {
      const locked = Boolean(canvasRef.current && document.pointerLockElement === canvasRef.current);
      setPointerLocked(locked);
      if (!locked) {
        onPointerLockChange?.(false);
      }
    };

    window.addEventListener('blur', onBlurOrHidden);
    document.addEventListener('visibilitychange', onVisibility);
    document.addEventListener('pointerlockchange', onPointerLockChange);
    return () => {
      window.removeEventListener('blur', onBlurOrHidden);
      document.removeEventListener('visibilitychange', onVisibility);
      document.removeEventListener('pointerlockchange', onPointerLockChange);
      releaseAllModifiers();
    };
  }, [releaseAllModifiers, onPointerLockChange]);

  // Sync Gaming Mouse pointer lock mode requested by toolbar
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (pointerLockMode && interactive && status === 'running') {
      try {
        const res = canvas.requestPointerLock?.();
        if (res && typeof res.catch === 'function') res.catch(() => {});
      } catch {
        // Requires user click inside canvas if Chromium gates pointer lock without gesture
      }
    } else if (!pointerLockMode && document.pointerLockElement === canvas) {
      document.exitPointerLock?.();
    }
  }, [pointerLockMode, interactive, status]);

  const mapPointer = (e) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0, insideContent: false };
    return mapClientToFramebuffer({
      clientX: e.clientX,
      clientY: e.clientY,
      rect: canvas.getBoundingClientRect(),
      fbWidth: resRef.current.width,
      fbHeight: resRef.current.height,
      devicePixelRatio: typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1
    });
  };

  const handleMouse = (e, overrideButtons) => {
    if (!interactive || !window.mudassirAPI || status !== 'running') return;
    const isLocked = Boolean(
      pointerLocked || (canvasRef.current && document.pointerLockElement === canvasRef.current)
    );
    const pointerPlan = resolvePointerEventAction({
      pointerLocked: isLocked,
      eventType: e.type,
      dx: Number(e.movementX) || 0,
      dy: Number(e.movementY) || 0,
      button: e.button
    });

    // When Gaming Mouse (Pointer Lock) is active, suppress all absolute VNC pointer events
    // and send only relative motion/button deltas.
    if (pointerPlan.suppressAbsoluteVnc) {
      if (pointerPlan.sendRelMove && window.mudassirAPI.vncSendRelativePointer) {
        window.mudassirAPI.vncSendRelativePointer(vmId, pointerPlan.dx, pointerPlan.dy);
      }
      if (pointerPlan.relButtonKind && toolsConnected && window.mudassirAPI.coherenceSendInput) {
        window.mudassirAPI.coherenceSendInput(vmId, {
          kind: pointerPlan.relButtonKind,
          x: 0,
          y: 0,
          button: pointerPlan.buttonName
        });
      }
      return;
    }

    const mask =
      overrideButtons !== undefined
        ? browserButtonsToRfbMask(overrideButtons)
        : browserButtonsToRfbMask(e.buttons);
    const mapped = mapPointer(e);
    if (mapped.insideContent !== insideContent) {
      setInsideContent(mapped.insideContent);
    }
    virtualPosRef.current = { x: mapped.x, y: mapped.y };
    window.mudassirAPI.vncSendPointer(vmId, mapped.x, mapped.y, mask);
  };

  const handleMouseLeave = () => {
    if (!pointerLocked) {
      setInsideContent(false);
    }
    releaseAllModifiers();
  };

  const handleWheel = (e) => {
    if (!interactive || !window.mudassirAPI || status !== 'running' || !e.deltaY) return;
    e.preventDefault();
    if (pointerLocked || (canvasRef.current && document.pointerLockElement === canvasRef.current)) {
      if (toolsConnected && window.mudassirAPI.coherenceSendInput) {
        window.mudassirAPI.coherenceSendInput(vmId, {
          kind: 'wheel',
          x: 0,
          y: 0,
          deltaY: Math.round(-e.deltaY)
        });
      }
      return;
    }
    if (!window.mudassirAPI.vncSendWheel) return;
    const { x, y } = mapPointer(e);
    window.mudassirAPI.vncSendWheel(vmId, x, y, e.deltaY);
  };

  const handleKey = (e, down) => {
    if (!interactive || !window.mudassirAPI || status !== 'running') return;

    // Allow Ctrl+Cmd release of Gaming Mouse Pointer Lock cleanly
    if (pointerLocked && down && e.ctrlKey && e.metaKey) {
      e.preventDefault();
      document.exitPointerLock?.();
      onPointerLockChange?.(false);
      releaseAllModifiers();
      return;
    }

    const decision = translateKeyboardEvent(e, { mapCmdToCtrl, pointerLocked });
    if (decision.action === 'host-shortcut') return;

    if (decision.action === 'release-pointer-lock') {
      if (down) {
        e.preventDefault();
        document.exitPointerLock?.();
        onPointerLockChange?.(false);
        releaseAllModifiers();
      }
      return;
    }

    if (decision.action === 'ctrl-combo') {
      e.preventDefault();
      e.stopPropagation();
      if (down) {
        if (heldModifiersRef.current.has(decision.metaKeysym)) {
          heldModifiersRef.current.delete(decision.metaKeysym);
          window.mudassirAPI.vncSendKey(vmId, decision.metaKeysym, false);
        }
        window.mudassirAPI.vncSendKey(vmId, decision.ctrlKeysym, true);
        window.mudassirAPI.vncSendKey(vmId, decision.keysym, true);
        window.mudassirAPI.vncSendKey(vmId, decision.keysym, false);
        window.mudassirAPI.vncSendKey(vmId, decision.ctrlKeysym, false);
      }
      return;
    }

    if (decision.action === 'forward' && decision.keysym) {
      e.preventDefault();
      e.stopPropagation();
      if (decision.isModifier) {
        if (down) heldModifiersRef.current.add(decision.keysym);
        else heldModifiersRef.current.delete(decision.keysym);
      }
      window.mudassirAPI.vncSendKey(vmId, decision.keysym, down);
    }
  };

  const cursorState = computeCanvasCursorState({
    interactive,
    status,
    hasFrames,
    insideContent,
    pointerLocked,
    hideHostCursor
  });

  return (
    <div
      tabIndex={interactive ? 0 : -1}
      onClick={() => interactive && canvasRef.current?.focus()}
      onMouseLeave={handleMouseLeave}
      onBlur={() => {
        setInsideContent(false);
        releaseAllModifiers();
      }}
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
        onClick={() => {
          if (!interactive || !canvasRef.current) return;
          canvasRef.current.focus();
          if (pointerLockMode && document.pointerLockElement !== canvasRef.current) {
            try {
              const res = canvasRef.current.requestPointerLock?.();
              if (res && typeof res.catch === 'function') res.catch(() => {});
            } catch {}
          }
        }}
        onMouseEnter={(e) => handleMouse(e)}
        onMouseMove={(e) => handleMouse(e)}
        onMouseLeave={handleMouseLeave}
        onMouseDown={(e) => {
          if (interactive && canvasRef.current) {
            canvasRef.current.focus();
            if (pointerLockMode && document.pointerLockElement !== canvasRef.current) {
              try {
                const res = canvasRef.current.requestPointerLock?.();
                if (res && typeof res.catch === 'function') res.catch(() => {});
              } catch {}
            }
          }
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
          cursor: cursorState.cursorCss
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
