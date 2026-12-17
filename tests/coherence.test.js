const test = require('node:test');
const assert = require('node:assert/strict');
const {
  MSG,
  encodeFrame,
  FrameDecoder,
  mapHostToGuest,
  mapGuestToHost
} = require('../electron/tools/coherenceBridge');

test('Coherence length-prefixed framing decodes split chunks and multi-frame buffers', () => {
  const f1 = encodeFrame(MSG.COHERENCE_STATE, { enabled: true });
  const f2 = encodeFrame(MSG.CLIPBOARD_SYNC, { text: 'Hello from macOS', timestamp: 12345 });
  const combined = Buffer.concat([f1, f2]);

  const decoder = new FrameDecoder();
  // Feed one byte at a time for the first frame
  const out = [];
  for (let i = 0; i < 6; i++) {
    out.push(...decoder.push(combined.subarray(i, i + 1)));
  }
  out.push(...decoder.push(combined.subarray(6)));

  assert.equal(out.length, 2);
  assert.equal(out[0].type, MSG.COHERENCE_STATE);
  assert.equal(out[0].json.enabled, true);
  assert.equal(out[1].type, MSG.CLIPBOARD_SYNC);
  assert.equal(out[1].json.text, 'Hello from macOS');
});

test('FrameDecoder rejects oversized length prefixes', () => {
  const decoder = new FrameDecoder();
  const bad = Buffer.from([0x7f, 0xff, 0xff, 0xff, 0x01]);
  assert.throws(() => decoder.push(bad), /Invalid Coherence frame length/);
});

test('mapHostToGuest maps host window coordinates linearly onto Win32 guest bounds and clamps edges', () => {
  const hostBounds = { x: 100, y: 50, width: 800, height: 600 };
  const guestBounds = { x: 200, y: 120, width: 1600, height: 1200 };

  const center = mapHostToGuest({ x: 500, y: 350 }, hostBounds, guestBounds);
  assert.deepEqual(center, { x: 1000, y: 720 });

  const clamped = mapHostToGuest({ x: 1200, y: 900 }, hostBounds, guestBounds);
  assert.deepEqual(clamped, { x: 1800, y: 1320 });
});

test('mapGuestToHost scales and offsets guest window rectangles onto macOS workArea', () => {
  const res = mapGuestToHost(
    { x: 100, y: 80, width: 900, height: 620 },
    { x: 0, y: 25, scale: 1 }
  );
  assert.deepEqual(res, { x: 100, y: 105, width: 900, height: 620 });
});
