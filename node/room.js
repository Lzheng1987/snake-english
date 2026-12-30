'use strict';

// room.js - 双人对战房间管理 + WebRTC 信令中转。
// 游戏数据经 WebRTC DataChannel 在两端浏览器间 P2P 直传，
// 服务器仅在建立连接阶段转发 SDP Offer/Answer 与 ICE Candidate。

const crypto = require('crypto');
const { upgradeWS } = require('./ws');

// 信令通道上的 JSON 消息
// 客户端 -> 服务端: {t:"create"} {t:"join",code} {t:"sig",d:{kind,data}}
// 服务端 -> 客户端: {t:"created",code} {t:"joined",code} {t:"peer-join"}
//                  {t:"sig",d:{kind,data}} {t:"peer-left"} {t:"err",msg}

const rooms = new Map(); // code -> { code, created, host, guest }

function randomRoomCode() {
  for (;;) {
    const code = String(1000 + crypto.randomInt(9000));
    if (!rooms.has(code)) return code;
  }
}

// handleSignaling /ws 入口
function handleSignaling(req, socket, head) {
  const conn = upgradeWS(req, socket, head);
  if (!conn) {
    console.error('[WS] 升级失败');
    return;
  }
  const remote = req.socket.remoteAddress || '';
  console.log('[WS] 信令连接建立: ' + remote);

  const client = { conn, role: '', room: null };

  conn.onMessage = (text) => onMessage(client, text);
  conn.onClose = () => {
    leaveRoom(client);
    console.log('[WS] 信令断开: ' + remote);
  };
  conn.startPing(20000);
}

function onMessage(client, text) {
  let msg;
  try {
    msg = JSON.parse(text);
  } catch (_) {
    client.conn.sendJSON({ t: 'err', msg: 'bad json' });
    return;
  }
  if (!msg || typeof msg !== 'object') {
    client.conn.sendJSON({ t: 'err', msg: 'bad json' });
    return;
  }

  switch (msg.t) {
    case 'create':
      createRoom(client);
      break;
    case 'join':
      joinRoom(client, typeof msg.code === 'string' ? msg.code : '');
      break;
    case 'sig':
      relaySig(client, msg.d);
      break;
    default:
      client.conn.sendJSON({ t: 'err', msg: 'unknown type' });
  }
}

// createRoom 创建房间，生成唯一 4 位房间号
function createRoom(client) {
  leaveRoom(client);
  const code = randomRoomCode();
  const room = { code, created: Date.now(), host: client, guest: null };
  rooms.set(code, room);

  client.room = room;
  client.role = 'host';
  client.conn.sendJSON({ t: 'created', code });
  console.log('[ROOM] 房间 ' + code + ' 已创建');
}

// joinRoom 凭房间号加入
function joinRoom(client, code) {
  leaveRoom(client);
  const room = rooms.get(code);
  if (!room) {
    client.conn.sendJSON({ t: 'err', msg: '房间不存在，请核对房间号' });
    return;
  }
  if (!room.host || room.guest) {
    client.conn.sendJSON({ t: 'err', msg: '房间已满或已失效' });
    return;
  }

  room.guest = client;
  client.room = room;
  client.role = 'guest';
  client.conn.sendJSON({ t: 'joined', code });
  if (room.host) {
    room.host.conn.sendJSON({ t: 'peer-join' });
  }
  console.log('[ROOM] 房间 ' + code + ' 对手已加入');
}

// relaySig 将 SDP / ICE 消息原样转发给对手
function relaySig(client, d) {
  const room = client.room;
  if (!room || d === undefined) return;
  let peer = null;
  if (room.host === client) peer = room.guest;
  else if (room.guest === client) peer = room.host;
  if (peer) {
    peer.conn.sendJSON({ t: 'sig', d });
  }
}

// leaveRoom 离开房间并通知对手
function leaveRoom(client) {
  const room = client.room;
  if (!room) return;
  client.room = null;

  let peer = null;
  if (room.host === client) {
    room.host = null;
    peer = room.guest;
  } else if (room.guest === client) {
    room.guest = null;
    peer = room.host;
  }

  if (!room.host && !room.guest && rooms.get(room.code) === room) {
    rooms.delete(room.code);
  }
  if (peer) {
    peer.conn.sendJSON({ t: 'peer-left' });
  }
}

// roomJanitor 兜底清理僵尸房间
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (!room.host && !room.guest && now - room.created > 10 * 60 * 1000) {
      rooms.delete(code);
    }
  }
}, 2 * 60 * 1000).unref();

module.exports = { handleSignaling };
