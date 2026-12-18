export const X11_KEYSYM_MAP = {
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

export const MODIFIER_KEYSYMS = new Set([0xffe1, 0xffe2, 0xffe3, 0xffe4, 0xffe7, 0xffe8, 0xffe9, 0xffea]);

// Fallback transparent 1x1 cursor URI in case macOS WebView ever ignores cursor: none
export const BLANK_CURSOR_DATA_URI =
  "url('data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7') 0 0, none";

export function keyEventToX11Keysym(e) {
  if (!e || typeof e.key !== 'string') return 0;
  if (X11_KEYSYM_MAP[e.key]) return X11_KEYSYM_MAP[e.key];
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

export function browserButtonsToRfbMask(buttons) {
  let mask = 0;
  if (buttons & 1) mask |= 1; // Left
  if (buttons & 4) mask |= 2; // Middle
  if (buttons & 2) mask |= 4; // Right
  return mask;
}

/**
 * Maps browser clientX/clientY to QEMU VNC framebuffer coordinates, accounting for
 * object-fit: contain letterboxing/pillarboxing and optional Retina devicePixelRatio alignment.
 */
export function mapClientToFramebuffer({
  clientX,
  clientY,
  rect,
  fbWidth,
  fbHeight,
  devicePixelRatio = 1
}) {
  const safeW = Math.max(1, Number(fbWidth) || 640);
  const safeH = Math.max(1, Number(fbHeight) || 480);
  const rLeft = Number(rect?.left) || 0;
  const rTop = Number(rect?.top) || 0;
  const rWidth = Math.max(1, Number(rect?.width) || safeW);
  const rHeight = Math.max(1, Number(rect?.height) || safeH);
  const dpr = Math.max(1, Number(devicePixelRatio) || 1);

  const scale = Math.min(rWidth / safeW, rHeight / safeH);
  const drawW = safeW * scale;
  const drawH = safeH * scale;
  const offsetX = rLeft + (rWidth - drawW) / 2;
  const offsetY = rTop + (rHeight - drawH) / 2;

  const insideContent =
    clientX >= offsetX &&
    clientX <= offsetX + drawW &&
    clientY >= offsetY &&
    clientY <= offsetY + drawH;

  const relPxX = (clientX - offsetX) * dpr;
  const relPxY = (clientY - offsetY) * dpr;
  const drawPxW = Math.max(1, drawW * dpr);
  const drawPxH = Math.max(1, drawH * dpr);

  const x = Math.max(0, Math.min(safeW - 1, Math.round((relPxX / drawPxW) * safeW)));
  const y = Math.max(0, Math.min(safeH - 1, Math.round((relPxY / drawPxH) * safeH)));

  return {
    x,
    y,
    insideContent,
    drawRect: { left: offsetX, top: offsetY, width: drawW, height: drawH }
  };
}

/**
 * Accumulates relative pointer lock deltas (movementX/Y) for Gaming Mouse mode.
 */
export function applyRelativePointerDelta({
  x = 0,
  y = 0,
  dx = 0,
  dy = 0,
  fbWidth = 1024,
  fbHeight = 768,
  sensitivity = 1
}) {
  const safeW = Math.max(1, Number(fbWidth) || 1024);
  const safeH = Math.max(1, Number(fbHeight) || 768);
  const sens = Math.max(0.1, Number(sensitivity) || 1);
  const nextX = Math.max(0, Math.min(safeW - 1, Math.round((Number(x) || 0) + (Number(dx) || 0) * sens)));
  const nextY = Math.max(0, Math.min(safeH - 1, Math.round((Number(y) || 0) + (Number(dy) || 0) * sens)));
  return { x: nextX, y: nextY };
}

/**
 * Single seamless cursor handoff policy:
 * Hide the macOS cursor ONLY when hovering strictly inside the active guest framebuffer;
 * immediately restore normal macOS cursor on toolbars, letterbox bars, or stopped/paused state.
 */
export function computeCanvasCursorState({
  interactive = false,
  status = 'stopped',
  hasFrames = false,
  insideContent = false,
  pointerLocked = false,
  hideHostCursor = true
}) {
  const vmActive = Boolean(interactive && status === 'running' && (hasFrames || pointerLocked));
  const hideLocal = Boolean(vmActive && (pointerLocked || (insideContent && hideHostCursor)));
  return {
    hostCursorHidden: hideLocal,
    cursorCss: hideLocal ? 'none' : interactive ? 'default' : 'pointer',
    fallbackCursorCss: hideLocal ? BLANK_CURSOR_DATA_URI : interactive ? 'default' : 'pointer'
  };
}

export function drainHeldModifierKeysyms(heldSet) {
  if (!heldSet || typeof heldSet.values !== 'function') return [];
  const syms = Array.from(heldSet.values());
  heldSet.clear();
  return syms;
}

export function resolvePointerEventAction({
  pointerLocked = false,
  eventType = 'mousemove',
  dx = 0,
  dy = 0,
  button = 0
}) {
  if (pointerLocked) {
    const btnName = button === 2 ? 'right' : button === 1 ? 'middle' : 'left';
    return {
      suppressAbsoluteVnc: true,
      sendRelMove: Boolean(dx !== 0 || dy !== 0),
      dx: Math.round(Number(dx) || 0),
      dy: Math.round(Number(dy) || 0),
      relButtonKind:
        eventType === 'mousedown' ? 'relmousedown' : eventType === 'mouseup' ? 'relmouseup' : null,
      buttonName: btnName
    };
  }
  return {
    suppressAbsoluteVnc: false,
    sendRelMove: false,
    dx: 0,
    dy: 0,
    relButtonKind: null,
    buttonName: null
  };
}

const CMD_TO_CTRL_KEYS = new Set(['c', 'v', 'x', 'z', 'a', 'f', 's', 'y', 'r', 't', 'n', 'p']);

/**
 * Determines whether a key event stays on macOS, maps Cmd+C/V/X/Z/A -> Ctrl combo inside Windows,
 * or forwards normally to the VM.
 */
export function translateKeyboardEvent(e, opts = {}) {
  const key = String(e?.key || '');
  const lower = key.toLowerCase();
  const metaKey = Boolean(e?.metaKey);
  const ctrlKey = Boolean(e?.ctrlKey);

  if (metaKey && ['q', 'w', 'm', 'h'].includes(lower)) {
    return { action: 'host-shortcut', keysym: 0 };
  }
  if (metaKey && ctrlKey && lower === 'c') {
    return { action: 'host-shortcut', keysym: 0 };
  }
  if (opts.pointerLocked && key === 'Escape') {
    return { action: 'release-pointer-lock', keysym: 0xff1b };
  }

  if (opts.mapCmdToCtrl && metaKey && !ctrlKey && CMD_TO_CTRL_KEYS.has(lower)) {
    return {
      action: 'ctrl-combo',
      keysym: lower.codePointAt(0),
      ctrlKeysym: 0xffe3,
      metaKeysym: 0xffe7
    };
  }

  const keysym = keyEventToX11Keysym(e);
  return {
    action: keysym ? 'forward' : 'ignore',
    keysym,
    isModifier: MODIFIER_KEYSYMS.has(keysym)
  };
}
