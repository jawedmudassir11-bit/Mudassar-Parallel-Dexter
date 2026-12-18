const test = require('node:test');
const assert = require('node:assert/strict');

test('mapClientToFramebuffer maps 1x standard, Retina 2x, and letterboxed/pillarboxed resize accurately', async () => {
  const pointerMath = await import('../src/utils/pointerMath.js');

  const exact = pointerMath.mapClientToFramebuffer({
    clientX: 512,
    clientY: 384,
    rect: { left: 0, top: 0, width: 1024, height: 768 },
    fbWidth: 1024,
    fbHeight: 768,
    devicePixelRatio: 1
  });
  assert.equal(exact.x, 512);
  assert.equal(exact.y, 384);
  assert.equal(exact.insideContent, true);

  const inBarLeft = pointerMath.mapClientToFramebuffer({
    clientX: 100,
    clientY: 384,
    rect: { left: 0, top: 0, width: 1400, height: 768 },
    fbWidth: 1024,
    fbHeight: 768,
    devicePixelRatio: 2
  });
  assert.equal(inBarLeft.insideContent, false);
  assert.equal(inBarLeft.x, 0);

  const centerRetina = pointerMath.mapClientToFramebuffer({
    clientX: 700,
    clientY: 384,
    rect: { left: 0, top: 0, width: 1400, height: 768 },
    fbWidth: 1024,
    fbHeight: 768,
    devicePixelRatio: 2
  });
  assert.equal(centerRetina.insideContent, true);
  assert.equal(centerRetina.x, 512);
  assert.equal(centerRetina.y, 384);
});

test('computeCanvasCursorState enforces single-pointer hiding strictly inside running VM framebuffer', async () => {
  const pointerMath = await import('../src/utils/pointerMath.js');

  const hiddenInside = pointerMath.computeCanvasCursorState({
    interactive: true,
    status: 'running',
    hasFrames: true,
    insideContent: true,
    pointerLocked: false
  });
  assert.equal(hiddenInside.hostCursorHidden, true);
  assert.equal(hiddenInside.cursorCss, 'none');
  assert.match(hiddenInside.fallbackCursorCss, /data:image\/gif/);

  const visibleLetterbox = pointerMath.computeCanvasCursorState({
    interactive: true,
    status: 'running',
    hasFrames: true,
    insideContent: false,
    pointerLocked: false
  });
  assert.equal(visibleLetterbox.hostCursorHidden, false);
  assert.equal(visibleLetterbox.cursorCss, 'default');

  const visibleStopped = pointerMath.computeCanvasCursorState({
    interactive: true,
    status: 'stopped',
    hasFrames: true,
    insideContent: true,
    pointerLocked: false
  });
  assert.equal(visibleStopped.hostCursorHidden, false);
  assert.equal(visibleStopped.cursorCss, 'default');
});

test('applyRelativePointerDelta accumulates and clamps Gaming Mouse movement and drainHeldModifierKeysyms releases stuck modifiers', async () => {
  const pointerMath = await import('../src/utils/pointerMath.js');

  const moved = pointerMath.applyRelativePointerDelta({
    x: 500,
    y: 300,
    dx: 45,
    dy: -60,
    fbWidth: 1024,
    fbHeight: 768
  });
  assert.deepEqual(moved, { x: 545, y: 240 });

  const clamped = pointerMath.applyRelativePointerDelta({
    x: 1000,
    y: 10,
    dx: 200,
    dy: -50,
    fbWidth: 1024,
    fbHeight: 768
  });
  assert.deepEqual(clamped, { x: 1023, y: 0 });

  const held = new Set([0xffe1, 0xffe7]);
  const drained = pointerMath.drainHeldModifierKeysyms(held);
  assert.deepEqual(drained, [0xffe1, 0xffe7]);
  assert.equal(held.size, 0);

  const mappedCmdC = pointerMath.translateKeyboardEvent(
    { key: 'c', metaKey: true, ctrlKey: false },
    { mapCmdToCtrl: true }
  );
  assert.equal(mappedCmdC.action, 'ctrl-combo');
  assert.equal(mappedCmdC.keysym, 'c'.codePointAt(0));
  assert.equal(mappedCmdC.ctrlKeysym, 0xffe3);

  const lockedMove = pointerMath.resolvePointerEventAction({
    pointerLocked: true,
    eventType: 'mousemove',
    dx: 14,
    dy: -9,
    button: 0
  });
  assert.equal(lockedMove.suppressAbsoluteVnc, true);
  assert.equal(lockedMove.sendRelMove, true);
  assert.equal(lockedMove.dx, 14);
  assert.equal(lockedMove.dy, -9);

  const lockedDown = pointerMath.resolvePointerEventAction({
    pointerLocked: true,
    eventType: 'mousedown',
    dx: 0,
    dy: 0,
    button: 2
  });
  assert.equal(lockedDown.suppressAbsoluteVnc, true);
  assert.equal(lockedDown.sendRelMove, false);
  assert.equal(lockedDown.relButtonKind, 'relmousedown');
  assert.equal(lockedDown.buttonName, 'right');

  const unlockedMove = pointerMath.resolvePointerEventAction({
    pointerLocked: false,
    eventType: 'mousemove',
    dx: 10,
    dy: 10
  });
  assert.equal(unlockedMove.suppressAbsoluteVnc, false);
});
