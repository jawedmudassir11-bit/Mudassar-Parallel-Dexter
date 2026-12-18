const net = require('net');
const { EventEmitter } = require('events');

// Pure-Node RFB 3.8 client with backing RGBA framebuffer for Electron <canvas>
class VncClient extends EventEmitter {
  constructor() {
    super();
    this.socket = null;
    this.buf = Buffer.alloc(0);
    this.state = 'CLOSED';
    this.width = 0;
    this.height = 0;
    this.framebuffer = null;
    this.buttonMask = 0;
    this.updateTimer = null;
    this.refreshIntervalMs = 50;
    this.pausedUpdates = false;
    this.pendingRects = 0;
    this.activeRect = null;
  }

  connect(port = 5901, host = '127.0.0.1') {
    this.disconnect();
    this.buf = Buffer.alloc(0);
    this.state = 'VERSION';
    this.socket = net.createConnection({ port, host });

    this.socket.on('data', (chunk) => {
      this.buf = Buffer.concat([this.buf, chunk]);
      this.process();
    });

    this.socket.on('error', (err) => {
      if (this.listenerCount('error') > 0) {
        this.emit('error', err);
      }
    });

    this.socket.on('close', () => {
      this.stopPolling();
      this.state = 'CLOSED';
      this.emit('disconnected');
    });
  }

  disconnect() {
    this.stopPolling();
    if (this.socket && !this.socket.destroyed) {
      this.socket.destroy();
    }
    this.socket = null;
    this.state = 'CLOSED';
  }

  stopPolling() {
    if (this.updateTimer) {
      clearInterval(this.updateTimer);
      this.updateTimer = null;
    }
  }

  startUpdateTimer() {
    this.stopPolling();
    if (this.pausedUpdates || this.state !== 'READY') return;
    const ms = Math.max(30, Math.min(2000, Number(this.refreshIntervalMs) || 50));
    this.updateTimer = setInterval(() => this.requestUpdate(true), ms);
  }

  setRefreshInterval(ms = 50, paused = false) {
    const nextMs = Math.max(30, Math.min(2000, Number(ms) || 50));
    const nextPaused = Boolean(paused);
    if (nextMs === this.refreshIntervalMs && nextPaused === this.pausedUpdates) return;
    this.refreshIntervalMs = nextMs;
    this.pausedUpdates = nextPaused;
    if (this.state === 'READY') {
      if (this.pausedUpdates) this.stopPolling();
      else this.startUpdateTimer();
    }
  }

  consume(n) {
    const out = this.buf.subarray(0, n);
    this.buf = this.buf.subarray(n);
    return out;
  }

  allocFramebuffer(w, h) {
    if (w <= 0 || h <= 0) return;
    this.width = w;
    this.height = h;
    this.framebuffer = Buffer.alloc(w * h * 4);
    for (let i = 3; i < this.framebuffer.length; i += 4) {
      this.framebuffer[i] = 255;
    }
  }

  blitRectToFramebuffer(x, y, w, h, pixels) {
    if (!this.framebuffer || this.width <= 0 || this.height <= 0) return;
    const stride = this.width * 4;
    const rowBytes = Math.min(w, this.width - x) * 4;
    if (rowBytes <= 0) return;
    const maxY = Math.min(h, this.height - y);
    for (let row = 0; row < maxY; row++) {
      const srcOff = row * w * 4;
      const dstOff = (y + row) * stride + x * 4;
      pixels.copy(this.framebuffer, dstOff, srcOff, srcOff + rowBytes);
    }
  }

  copyRectInFramebuffer(srcX, srcY, dstX, dstY, w, h) {
    if (!this.framebuffer || this.width <= 0 || this.height <= 0) return;
    const temp = Buffer.alloc(w * h * 4);
    const stride = this.width * 4;
    const rowBytes = Math.min(w, this.width - srcX, this.width - dstX) * 4;
    if (rowBytes <= 0) return;
    const maxRows = Math.min(h, this.height - srcY, this.height - dstY);
    for (let row = 0; row < maxRows; row++) {
      const srcOff = (srcY + row) * stride + srcX * 4;
      this.framebuffer.copy(temp, row * w * 4, srcOff, srcOff + rowBytes);
    }
    this.blitRectToFramebuffer(dstX, dstY, w, h, temp);
  }

  getSnapshotFrame() {
    if (!this.framebuffer || !this.width || !this.height) return null;
    return {
      x: 0,
      y: 0,
      w: this.width,
      h: this.height,
      width: this.width,
      height: this.height,
      rgba: Buffer.from(this.framebuffer)
    };
  }

  process() {
    while (true) {
      if (this.state === 'VERSION') {
        if (this.buf.length < 12) return;
        this.consume(12);
        this.socket.write('RFB 003.008\n');
        this.state = 'SEC_COUNT';
      } else if (this.state === 'SEC_COUNT') {
        if (this.buf.length < 1) return;
        const count = this.buf.readUInt8(0);
        if (this.buf.length < 1 + count) return;
        const types = this.consume(1 + count).subarray(1);
        if (types.includes(1)) {
          this.socket.write(Buffer.from([1]));
          this.state = 'SEC_RESULT';
        } else {
          if (this.listenerCount('error') > 0) {
            this.emit('error', new Error('VNC server did not offer None security'));
          }
          this.disconnect();
          return;
        }
      } else if (this.state === 'SEC_RESULT') {
        if (this.buf.length < 4) return;
        const res = this.consume(4).readUInt32BE(0);
        if (res !== 0) {
          if (this.listenerCount('error') > 0) {
            this.emit('error', new Error('VNC security handshake failed'));
          }
          this.disconnect();
          return;
        }
        this.socket.write(Buffer.from([1]));
        this.state = 'SERVER_INIT';
      } else if (this.state === 'SERVER_INIT') {
        if (this.buf.length < 24) return;
        const w = this.buf.readUInt16BE(0);
        const h = this.buf.readUInt16BE(2);
        const nameLen = this.buf.readUInt32BE(20);
        if (this.buf.length < 24 + nameLen) return;
        this.consume(24 + nameLen);
        this.allocFramebuffer(w, h);
        this.sendPixelFormat32Rgba();
        this.sendSetEncodings();
        this.state = 'READY';
        this.emit('connected', { width: w, height: h });
        this.requestUpdate(false);
        this.startUpdateTimer();
      } else if (this.state === 'READY') {
        if (this.buf.length < 1) return;
        const msgType = this.buf.readUInt8(0);
        if (msgType === 0) {
          if (this.buf.length < 4) return;
          this.pendingRects = this.buf.readUInt16BE(2);
          this.consume(4);
          this.state = this.pendingRects > 0 ? 'RECT_HEADER' : 'READY';
        } else if (msgType === 1) {
          if (this.buf.length < 6) return;
          const nColors = this.buf.readUInt16BE(4);
          if (this.buf.length < 6 + nColors * 6) return;
          this.consume(6 + nColors * 6);
        } else if (msgType === 2) {
          this.consume(1);
        } else if (msgType === 3) {
          if (this.buf.length < 8) return;
          const len = this.buf.readUInt32BE(4);
          if (this.buf.length < 8 + len) return;
          const text = this.consume(8 + len).subarray(8).toString('latin1');
          this.emit('clipboard', text);
        } else {
          if (this.listenerCount('error') > 0) {
            this.emit('error', new Error(`Unexpected RFB message type: ${msgType}`));
          }
          this.disconnect();
          return;
        }
      } else if (this.state === 'RECT_HEADER') {
        if (this.buf.length < 12) return;
        const hdr = this.consume(12);
        const x = hdr.readUInt16BE(0);
        const y = hdr.readUInt16BE(2);
        const w = hdr.readUInt16BE(4);
        const h = hdr.readUInt16BE(6);
        const enc = hdr.readInt32BE(8);

        if (enc === -223) {
          this.allocFramebuffer(w, h);
          this.emit('resize', { width: w, height: h });
          this.pendingRects--;
          this.state = this.pendingRects > 0 ? 'RECT_HEADER' : 'READY';
          this.requestUpdate(false);
          setTimeout(() => this.requestUpdate(false), 40);
          continue;
        }

        if (enc === 0) {
          this.activeRect = { x, y, w, h, enc, needBytes: w * h * 4 };
          this.state = 'RECT_RAW';
        } else if (enc === 1) {
          this.activeRect = { x, y, w, h, enc, needBytes: 4 };
          this.state = 'RECT_COPY';
        } else {
          this.pendingRects--;
          this.state = this.pendingRects > 0 ? 'RECT_HEADER' : 'READY';
        }
      } else if (this.state === 'RECT_RAW') {
        if (this.buf.length < this.activeRect.needBytes) return;
        const pixels = this.consume(this.activeRect.needBytes);
        for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255;
        this.blitRectToFramebuffer(
          this.activeRect.x,
          this.activeRect.y,
          this.activeRect.w,
          this.activeRect.h,
          pixels
        );
        this.emit('frame', {
          x: this.activeRect.x,
          y: this.activeRect.y,
          w: this.activeRect.w,
          h: this.activeRect.h,
          fbWidth: this.width,
          fbHeight: this.height,
          rgba: pixels
        });
        this.pendingRects--;
        this.activeRect = null;
        this.state = this.pendingRects > 0 ? 'RECT_HEADER' : 'READY';
      } else if (this.state === 'RECT_COPY') {
        if (this.buf.length < 4) return;
        const d = this.consume(4);
        const srcX = d.readUInt16BE(0);
        const srcY = d.readUInt16BE(2);
        this.copyRectInFramebuffer(srcX, srcY, this.activeRect.x, this.activeRect.y, this.activeRect.w, this.activeRect.h);
        const snap = this.getSnapshotFrame();
        if (snap) {
          this.emit('frame', {
            x: 0,
            y: 0,
            w: snap.w,
            h: snap.h,
            fbWidth: snap.width,
            fbHeight: snap.height,
            rgba: snap.rgba
          });
        }
        this.pendingRects--;
        this.activeRect = null;
        this.state = this.pendingRects > 0 ? 'RECT_HEADER' : 'READY';
      } else {
        return;
      }
    }
  }

  sendPixelFormat32Rgba() {
    const b = Buffer.alloc(20);
    b.writeUInt8(0, 0);
    b.writeUInt8(32, 4);
    b.writeUInt8(24, 5);
    b.writeUInt8(0, 6);
    b.writeUInt8(1, 7);
    b.writeUInt16BE(255, 8);
    b.writeUInt16BE(255, 10);
    b.writeUInt16BE(255, 12);
    b.writeUInt8(0, 14);
    b.writeUInt8(8, 15);
    b.writeUInt8(16, 16);
    this.socket.write(b);
  }

  sendSetEncodings() {
    const encs = [0, 1, -223];
    const b = Buffer.alloc(4 + encs.length * 4);
    b.writeUInt8(2, 0);
    b.writeUInt16BE(encs.length, 2);
    encs.forEach((enc, idx) => b.writeInt32BE(enc, 4 + idx * 4));
    this.socket.write(b);
  }

  requestUpdate(incremental = true) {
    if (!this.socket || this.socket.destroyed || !this.width || !this.height) return;
    const b = Buffer.alloc(10);
    b.writeUInt8(3, 0);
    b.writeUInt8(incremental ? 1 : 0, 1);
    b.writeUInt16BE(0, 2);
    b.writeUInt16BE(0, 4);
    b.writeUInt16BE(this.width, 6);
    b.writeUInt16BE(this.height, 8);
    this.socket.write(b);
  }

  sendPointer(x, y, buttonMask = 0) {
    if (!this.socket || this.socket.destroyed) return;
    this.buttonMask = buttonMask;
    const b = Buffer.alloc(6);
    b.writeUInt8(5, 0);
    b.writeUInt8(buttonMask, 1);
    b.writeUInt16BE(Math.max(0, Math.round(x)), 2);
    b.writeUInt16BE(Math.max(0, Math.round(y)), 4);
    this.socket.write(b);
  }

  sendKey(keysym, down) {
    if (!this.socket || this.socket.destroyed) return;
    const b = Buffer.alloc(8);
    b.writeUInt8(4, 0);
    b.writeUInt8(down ? 1 : 0, 1);
    b.writeUInt32BE(keysym >>> 0, 4);
    this.socket.write(b);
  }

  sendWheel(x, y, deltaY = 0) {
    if (!this.socket || this.socket.destroyed || !deltaY) return;
    // RFB button bit 3 (8) = wheel up, bit 4 (16) = wheel down
    const wheelBit = deltaY < 0 ? 8 : 16;
    const baseMask = this.buttonMask;
    this.sendPointer(x, y, baseMask | wheelBit);
    this.sendPointer(x, y, baseMask);
  }
}

module.exports = { VncClient };
