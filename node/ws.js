'use strict';

// ws.js - 最小化 WebSocket (RFC 6455) 服务端实现，仅用于双人对战信令通道。
// 支持文本帧、Ping/Pong、Close，客户端消息恒为掩码文本小帧，满足信令场景。

const crypto = require('crypto');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_PAYLOAD = 1 << 20; // 1 MiB

function encodeFrame(opcode, data) {
  const payload = data || Buffer.alloc(0);
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x80 | opcode, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeUInt32BE(Math.floor(len / 0x100000000), 2);
    header.writeUInt32BE(len >>> 0, 6);
  }
  return Buffer.concat([header, payload]);
}

function writeHttpError(socket, statusCode, statusText, body) {
  const payload = Buffer.from(body, 'utf8');
  try {
    socket.write(
      'HTTP/1.1 ' + statusCode + ' ' + statusText + '\r\n' +
      'Content-Type: text/plain; charset=utf-8\r\n' +
      'Content-Length: ' + payload.length + '\r\n' +
      'Connection: close\r\n\r\n'
    );
    socket.write(payload);
  } catch (_) {
    // 忽略写入失败
  }
  socket.destroy();
}

class WSConn {
  constructor(socket) {
    this.socket = socket;
    this.buffer = Buffer.alloc(0);
    this.closed = false;
    this.closeNotified = false;
    this.onMessage = null;
    this.onClose = null;
    this.pingTimer = null;

    socket.on('data', (chunk) => this._onData(chunk));
    socket.on('close', () => this._notifyClose());
    socket.on('end', () => this._notifyClose());
    socket.on('error', () => this._notifyClose());
  }

  // feed 处理 HTTP Upgrade 时随请求一起到达的首批数据
  feed(chunk) {
    this._onData(chunk);
  }

  _onData(chunk) {
    if (this.closed) return;
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    this._drain();
  }

  // _drain 解析缓冲区中的完整帧
  _drain() {
    while (!this.closed) {
      const buf = this.buffer;
      if (buf.length < 2) return;

      const opcode = buf[0] & 0x0f;
      const masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f;
      let offset = 2;

      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        const hi = buf.readUInt32BE(2);
        const lo = buf.readUInt32BE(6);
        if (hi !== 0 || lo > MAX_PAYLOAD) {
          this.close(1009);
          return;
        }
        len = lo;
        offset = 10;
      }
      if (len > MAX_PAYLOAD) {
        this.close(1009);
        return;
      }

      let mask = null;
      if (masked) {
        if (buf.length < offset + 4) return;
        mask = buf.subarray(offset, offset + 4);
        offset += 4;
      }
      if (buf.length < offset + len) return;

      const payload = Buffer.from(buf.subarray(offset, offset + len));
      if (mask) {
        for (let i = 0; i < payload.length; i++) {
          payload[i] ^= mask[i & 3];
        }
      }
      this.buffer = buf.subarray(offset + len);

      switch (opcode) {
        case 0x1: // 文本帧
          if (this.onMessage) this.onMessage(payload.toString('utf8'));
          break;
        case 0x8: // Close
          this._sendFrame(0x8, Buffer.alloc(0));
          this._finish();
          return;
        case 0x9: // Ping -> Pong
          this._sendFrame(0xa, payload);
          break;
        default: // Pong / Binary / 分片：忽略
          break;
      }
    }
  }

  sendJSON(obj) {
    if (this.closed) return;
    this._sendFrame(0x1, Buffer.from(JSON.stringify(obj), 'utf8'));
  }

  _sendFrame(opcode, payload) {
    if (this.socket.destroyed) return;
    try {
      this.socket.write(encodeFrame(opcode, payload));
    } catch (_) {
      // 连接已断开，交由 close 事件清理
    }
  }

  // startPing 周期性 Ping 以探活，客户端浏览器会自动 Pong
  startPing(intervalMs) {
    if (this.pingTimer) return;
    this.pingTimer = setInterval(() => {
      if (this.closed) return;
      this._sendFrame(0x9, Buffer.from('ping', 'utf8'));
    }, intervalMs || 20000);
  }

  close(code) {
    if (this.closed) return;
    let payload = Buffer.alloc(0);
    if (code) {
      payload = Buffer.alloc(2);
      payload.writeUInt16BE(code, 0);
    }
    this._sendFrame(0x8, payload);
    this._finish();
  }

  _finish() {
    if (this.closed) return;
    this.closed = true;
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    try {
      this.socket.end();
    } catch (_) {
      // 忽略
    }
    this._notifyClose();
  }

  _notifyClose() {
    if (this.closeNotified) return;
    this.closeNotified = true;
    this.closed = true;
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.onClose) this.onClose();
  }
}

// upgradeWS 完成 HTTP -> WebSocket 协议升级
function upgradeWS(req, socket, head) {
  const upgradeHeader = req.headers['upgrade'] || '';
  const connection = req.headers['connection'] || '';
  if (
    String(upgradeHeader).toLowerCase() !== 'websocket' ||
    !String(connection).toLowerCase().includes('upgrade')
  ) {
    writeHttpError(socket, 400, 'Bad Request', 'expected websocket upgrade');
    return null;
  }
  const key = req.headers['sec-websocket-key'];
  if (!key) {
    writeHttpError(socket, 400, 'Bad Request', 'missing Sec-WebSocket-Key');
    return null;
  }

  const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
  try {
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n'
    );
  } catch (_) {
    socket.destroy();
    return null;
  }

  const conn = new WSConn(socket);
  if (head && head.length) conn.feed(head);
  return conn;
}

module.exports = { upgradeWS, WSConn, encodeFrame };
