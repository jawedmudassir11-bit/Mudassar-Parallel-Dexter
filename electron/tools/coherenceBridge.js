const net = require('net');
const { EventEmitter } = require('events');

const MSG = {
  WINDOW_LIST: 1,
  FRAME_DELTA: 2,
  INPUT_EVENT: 3,
  COHERENCE_STATE: 4,
  CLIPBOARD_SYNC: 5,
  START_MENU_APPS: 6,
  LAUNCH_APP: 7
};

const MAX_FRAME_SIZE = 32 * 1024 * 1024;

function encodeFrame(msgType, payloadObjOrBuf) {
  const payload = Buffer.isBuffer(payloadObjOrBuf)
    ? payloadObjOrBuf
    : Buffer.from(JSON.stringify(payloadObjOrBuf), 'utf8');
  const total = 1 + payload.length;
  const buf = Buffer.allocUnsafe(4 + total);
  buf.writeUInt32BE(total, 0);
  buf.writeUInt8(msgType, 4);
  payload.copy(buf, 5);
  return buf;
}

class FrameDecoder {
  constructor() {
    this.buf = Buffer.alloc(0);
  }

  push(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    const frames = [];
    while (this.buf.length >= 4) {
      const total = this.buf.readUInt32BE(0);
      if (total <= 0 || total > MAX_FRAME_SIZE) {
        throw new Error(`Invalid Coherence frame length: ${total}`);
      }
      if (this.buf.length < 4 + total) break;
      const type = this.buf.readUInt8(4);
      const rawPayload = this.buf.subarray(5, 4 + total);
      this.buf = this.buf.subarray(4 + total);
      let json = null;
      try {
        json = JSON.parse(rawPayload.toString('utf8'));
      } catch {
        json = null;
      }
      frames.push({ type, rawPayload, json });
    }
    return frames;
  }
}

/**
 * Maps a pointer coordinate inside a macOS host Coherence window onto the
 * corresponding Win32 guest screen coordinate.
 */
function mapHostToGuest(hostPoint, hostBounds, guestBounds) {
  const hw = Math.max(1, hostBounds.width || 1);
  const hh = Math.max(1, hostBounds.height || 1);
  const gw = Math.max(1, guestBounds.width || 1);
  const gh = Math.max(1, guestBounds.height || 1);
  const relX = (hostPoint.x - (hostBounds.x || 0)) / hw;
  const relY = (hostPoint.y - (hostBounds.y || 0)) / hh;
  return {
    x: Math.round((guestBounds.x || 0) + Math.max(0, Math.min(1, relX)) * gw),
    y: Math.round((guestBounds.y || 0) + Math.max(0, Math.min(1, relY)) * gh)
  };
}

/**
 * Maps a guest Win32 window rectangle onto macOS host display bounds with
 * optional offset/scale.
 */
function mapGuestToHost(guestBounds, hostDisplayOrigin = { x: 0, y: 0, scale: 1 }) {
  const scale = hostDisplayOrigin.scale || 1;
  return {
    x: Math.round((hostDisplayOrigin.x || 0) + guestBounds.x * scale),
    y: Math.round((hostDisplayOrigin.y || 0) + guestBounds.y * scale),
    width: Math.max(100, Math.round(guestBounds.width * scale)),
    height: Math.max(80, Math.round(guestBounds.height * scale))
  };
}

class CoherenceBridge extends EventEmitter {
  constructor(socketPath) {
    super();
    this.socketPath = socketPath;
    this.socket = null;
    this.decoder = new FrameDecoder();
    this.connected = false;
    this.coherenceEnabled = false;
    this.windows = [];
    this.startMenuApps = [];
    this.retryTimer = null;
    this.stopped = false;
  }

  start() {
    this.stopped = false;
    this._tryConnect();
  }

  stop() {
    this.stopped = true;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.coherenceEnabled) {
      this.setCoherenceEnabled(false);
    }
    if (this.socket && !this.socket.destroyed) {
      this.socket.destroy();
    }
    this.socket = null;
    this.connected = false;
  }

  _tryConnect() {
    if (this.stopped) return;
    const sock = net.createConnection(this.socketPath);
    this.socket = sock;

    sock.on('connect', () => {
      this.connected = true;
      this.decoder = new FrameDecoder();
      this.emit('status', { connected: true });
    });

    sock.on('data', (chunk) => {
      let frames = [];
      try {
        frames = this.decoder.push(chunk);
      } catch (err) {
        this.emit('error', err);
        sock.destroy();
        return;
      }
      for (const f of frames) {
        this._handleFrame(f);
      }
    });

    sock.on('error', () => {
      // Wait for guest agent to start inside Windows
    });

    sock.on('close', () => {
      const wasConnected = this.connected;
      this.connected = false;
      this.windows = [];
      if (this.coherenceEnabled) {
        this.coherenceEnabled = false;
        this.emit('fallback', { reason: 'disconnect' });
      }
      if (wasConnected) {
        this.emit('status', { connected: false });
      }
      if (!this.stopped) {
        this.retryTimer = setTimeout(() => this._tryConnect(), 1800);
      }
    });
  }

  _handleFrame(f) {
    if (!f.json) return;
    switch (f.type) {
      case MSG.WINDOW_LIST:
        this.windows = Array.isArray(f.json) ? f.json : [];
        this.emit('windows', this.windows);
        break;
      case MSG.FRAME_DELTA:
        if (f.json.uacActive || f.json.locked || f.json.exclusive3d) {
          const reason = f.json.uacActive ? 'uac' : f.json.locked ? 'lockscreen' : 'exclusive3d';
          this.setCoherenceEnabled(false);
          this.emit('fallback', { reason });
        } else {
          this.emit('frame-delta', f.json);
        }
        break;
      case MSG.CLIPBOARD_SYNC:
        if (typeof f.json.text === 'string') {
          this.emit('clipboard', f.json);
        }
        break;
      case MSG.START_MENU_APPS:
        this.startMenuApps = Array.isArray(f.json) ? f.json : [];
        this.emit('start-menu-apps', this.startMenuApps);
        break;
      default:
        break;
    }
  }

  send(msgType, payload) {
    if (!this.socket || this.socket.destroyed || !this.connected) return false;
    this.socket.write(encodeFrame(msgType, payload));
    return true;
  }

  setCoherenceEnabled(enabled) {
    this.coherenceEnabled = Boolean(enabled);
    return this.send(MSG.COHERENCE_STATE, { enabled: this.coherenceEnabled });
  }

  sendInput(ev) {
    return this.send(MSG.INPUT_EVENT, ev);
  }

  syncClipboard(text) {
    return this.send(MSG.CLIPBOARD_SYNC, { text, timestamp: Date.now() });
  }

  launchApp(appPath) {
    return this.send(MSG.LAUNCH_APP, { path: appPath });
  }
}

module.exports = {
  MSG,
  MAX_FRAME_SIZE,
  encodeFrame,
  FrameDecoder,
  mapHostToGuest,
  mapGuestToHost,
  CoherenceBridge
};
