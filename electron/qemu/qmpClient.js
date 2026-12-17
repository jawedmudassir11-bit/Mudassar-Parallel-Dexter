const net = require('net');
const { EventEmitter } = require('events');

class QmpClient extends EventEmitter {
  constructor(socketPath) {
    super();
    this.socketPath = socketPath;
    this.socket = null;
    this.buffer = '';
    this.nextId = 1;
    this.pending = new Map();
    this.connected = false;
  }

  connect(timeoutMs = 5000) {
    return new Promise((resolve, reject) => {
      const sock = net.createConnection(this.socketPath);
      sock.setNoDelay(true);
      this.socket = sock;
      let greeted = false;

      const timer = setTimeout(() => {
        if (!greeted) {
          sock.destroy();
          reject(new Error('QMP connection timeout'));
        }
      }, timeoutMs);

      sock.on('data', (chunk) => {
        this.buffer += chunk.toString('utf8');
        let idx;
        while ((idx = this.buffer.indexOf('\n')) !== -1) {
          const line = this.buffer.slice(0, idx).trim();
          this.buffer = this.buffer.slice(idx + 1);
          if (!line) continue;
          let msg;
          try {
            msg = JSON.parse(line);
          } catch {
            continue;
          }

          if (msg.QMP && !greeted) {
            greeted = true;
            this.execute('qmp_capabilities')
              .then(() => {
                clearTimeout(timer);
                this.connected = true;
                resolve();
              })
              .catch((err) => {
                clearTimeout(timer);
                reject(err);
              });
            continue;
          }

          if (msg.event) {
            this.emit('qmp-event', msg);
            continue;
          }

          if (msg.id && this.pending.has(msg.id)) {
            const { res, rej, cmdTimer } = this.pending.get(msg.id);
            this.pending.delete(msg.id);
            clearTimeout(cmdTimer);
            if (msg.error) {
              rej(new Error(msg.error.desc || msg.error.class || 'QMP error'));
            } else {
              res(msg.return);
            }
          }
        }
      });

      sock.on('error', (err) => {
        clearTimeout(timer);
        if (!greeted) reject(err);
        this.connected = false;
        if (this.listenerCount('error') > 0) {
          this.emit('error', err);
        }
      });

      sock.on('close', () => {
        this.connected = false;
        for (const [id, item] of this.pending.entries()) {
          clearTimeout(item.cmdTimer);
          item.rej(new Error('QMP socket closed'));
          this.pending.delete(id);
        }
        this.emit('close');
      });
    });
  }

  execute(command, args = undefined, timeoutMs = 8000) {
    if (!this.socket || this.socket.destroyed) {
      return Promise.reject(new Error('QMP socket not connected'));
    }
    const id = this.nextId++;
    const payload = { execute: command, id };
    if (args && Object.keys(args).length > 0) {
      payload.arguments = args;
    }

    return new Promise((resolve, reject) => {
      const cmdTimer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`QMP command timeout: ${command}`));
      }, timeoutMs);

      this.pending.set(id, { res: resolve, rej: reject, cmdTimer });
      this.socket.write(JSON.stringify(payload) + '\n');
    });
  }

  pause() {
    return this.execute('stop');
  }

  resume() {
    return this.execute('cont');
  }

  powerdown() {
    return this.execute('system_powerdown');
  }

  quit() {
    return this.execute('quit');
  }

  ejectCd(device = 'cd0') {
    return this.execute('eject', { device, force: true });
  }

  async humanMonitorCommand(cmd) {
    const out = await this.execute('human-monitor-command', { 'command-line': cmd });
    if (typeof out === 'string' && /(^|\r?\n)Error:/i.test(out)) {
      throw new Error(out.trim());
    }
    return out;
  }

  screendump(filename) {
    return this.execute('screendump', { filename });
  }

  close() {
    if (this.socket && !this.socket.destroyed) {
      this.socket.destroy();
    }
  }
}

module.exports = { QmpClient };
