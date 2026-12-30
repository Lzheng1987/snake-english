'use strict';

// server.js - 贪吃蛇学英语 Node.js 版 HTTP 服务。
// 功能与 Go 版一致：静态前端资源、词库 API、双人对战 WebSocket 信令。

const http = require('http');
const fs = require('fs');
const path = require('path');

const { createStore } = require('./store');
const { handleSignaling } = require('./room');

const DEFAULT_PORT = 10004;
const HOST = process.env.HOST || '0.0.0.0';

function resolvePort(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('无效端口: ' + value);
  }
  return port;
}

function findWebDir() {
  const candidates = [];
  if (process.env.WEB_DIR) candidates.push(process.env.WEB_DIR);
  candidates.push(path.join(__dirname, 'web'));
  candidates.push(path.join(__dirname, '..', 'web'));
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'index.html'))) return dir;
  }
  throw new Error('找不到前端静态资源目录 web/，已检查: ' + candidates.join(', '));
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

function writeJSON(res, status, data) {
  const body = Buffer.from(JSON.stringify(data), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
  });
  res.end(body);
}

function serveStatic(req, res, webDir) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch (_) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return;
  }
  if (pathname === '/') pathname = '/index.html';

  const root = path.resolve(webDir);
  let filePath = path.resolve(root, '.' + path.posix.normalize(pathname));
  if (filePath !== root && !filePath.startsWith(root + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  let stat;
  try {
    stat = fs.statSync(filePath);
    if (stat.isDirectory()) {
      filePath = path.join(filePath, 'index.html');
      stat = fs.statSync(filePath);
    }
  } catch (_) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }
  if (!stat.isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const headers = {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': ext === '.html' ? 'no-store' : 'no-cache',
  };
  res.writeHead(200, headers);
  if (req.method === 'HEAD') {
    res.end();
    return;
  }

  const stream = fs.createReadStream(filePath);
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}

function createServer(store, webDir) {
  const server = http.createServer((req, res) => {
    let pathname;
    try {
      pathname = new URL(req.url, 'http://localhost').pathname;
    } catch (_) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad Request');
      return;
    }

    if (pathname === '/api/grades') {
      writeJSON(res, 200, store.queryGrades());
      return;
    }
    if (pathname === '/api/words') {
      const grade = new URL(req.url, 'http://localhost').searchParams.get('grade');
      if (!grade) {
        writeJSON(res, 400, { error: '缺少 grade 参数' });
        return;
      }
      writeJSON(res, 200, store.queryWords(grade));
      return;
    }
    if (pathname === '/ws') {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('expected websocket upgrade');
      return;
    }
    serveStatic(req, res, webDir);
  });

  server.on('upgrade', (req, socket, head) => {
    let pathname = '';
    try {
      pathname = new URL(req.url, 'http://localhost').pathname;
    } catch (_) {
      pathname = '';
    }
    if (pathname !== '/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    handleSignaling(req, socket, head);
  });

  return server;
}

function main() {
  const port = resolvePort(process.env.PORT, DEFAULT_PORT);
  const store = createStore();
  const webDir = findWebDir();
  console.log(
    '[DB] 词库加载完成: ' + store.grades.length + ' 个词库级别, 共 ' + store.total + ' 个单词'
  );

  const server = createServer(store, webDir);
  server.on('error', (err) => {
    console.error('[FATAL] 服务启动失败: ' + err.message);
    process.exit(1);
  });
  server.listen(port, HOST, () => {
    console.log('[SERVER] 贪吃蛇学英语 Node.js 服务已启动: http://localhost:' + port);
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

try {
  main();
} catch (err) {
  console.error('[FATAL] 初始化失败: ' + (err && err.message ? err.message : err));
  process.exit(1);
}
