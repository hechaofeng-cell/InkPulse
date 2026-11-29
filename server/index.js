'use strict';

const { execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { loadConfig, saveConfig, toPublicConfig, getConfigPath } = require('./config-store');
const { fetchModels, streamRewrite, testConnection } = require('./llm-proxy');

const DEFAULT_HOST = process.env.WPS_AI_HOST || '127.0.0.1';
const DEFAULT_PORT = Number(process.env.WPS_AI_PORT || 38890);
const ADDON_DIR = path.resolve(__dirname, '..', 'addon');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp'
};

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

function sendJson(res, statusCode, body) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(JSON.stringify(body));
}

function readJsonBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;

    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (_) {
        reject(new Error('请求体不是有效的 JSON'));
      }
    });

    req.on('error', reject);
  });
}

function serveStaticFile(res, urlPath, addonDir) {
  const safePath = decodeURIComponent(urlPath === '/' ? '/index.html' : urlPath);
  const resolved = path.resolve(addonDir, '.' + safePath);

  if (!resolved.startsWith(addonDir + path.sep) && resolved !== addonDir) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  fs.stat(resolved, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    const ext = path.extname(resolved).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'no-cache, no-store, must-revalidate'
    });
    fs.createReadStream(resolved).pipe(res);
  });
}

function isHostAppRunning() {
  return new Promise((resolve) => {
    execFile('/usr/bin/pgrep', ['-x', 'wpsoffice'], { timeout: 2000 }, (err) => {
      if (!err) {
        resolve(true);
        return;
      }
      execFile('/usr/bin/pgrep', ['-x', 'wpsai-popup'], { timeout: 2000 }, (err2) => {
        resolve(!err2);
      });
    });
  });
}

const isWpsRunning = isHostAppRunning;

const QUICK_SESSION_TTL_MS = 10 * 60 * 1000;
const QUICK_SESSION_MAX = 50;

function createQuickSessionStore() {
  const store = new Map();

  function prune() {
    const now = Date.now();
    for (const [id, item] of store.entries()) {
      if (now - item.createdAt > QUICK_SESSION_TTL_MS) {
        store.delete(id);
      }
    }
    while (store.size > QUICK_SESSION_MAX) {
      const oldestKey = store.keys().next().value;
      if (oldestKey) store.delete(oldestKey);
      else break;
    }
  }

  return {
    create(payload) {
      prune();
      const id = crypto.randomBytes(8).toString('hex');
      const record = {
        id,
        text: String(payload.text || ''),
        mode: String(payload.mode || 'translate'),
        sourceApp: String(payload.sourceApp || 'macOS 全局划词'),
        createdAt: Date.now()
      };
      store.set(id, record);
      return record;
    },
    get(id) {
      prune();
      return store.get(id) || null;
    }
  };
}

function createServer(options = {}) {
  const addonDir = options.addonDir || ADDON_DIR;
  const configPath = options.configPath || getConfigPath();
  const quickSessions = createQuickSessionStore();
  let activeRequests = 0;
  let lastActivityAt = Date.now();

  const server = http.createServer(async (req, res) => {
    activeRequests++;
    lastActivityAt = Date.now();
    res.on('close', () => {
      activeRequests = Math.max(0, activeRequests - 1);
      lastActivityAt = Date.now();
    });

    setCorsHeaders(res);

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    let urlObj;
    try {
      urlObj = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
    } catch (_) {
      sendJson(res, 400, { error: 'Invalid URL' });
      return;
    }

    const pathname = urlObj.pathname;

    try {
      if (pathname === '/api/health' && req.method === 'GET') {
        const cfg = loadConfig(configPath);
        sendJson(res, 200, {
          ok: true,
          service: 'wps-ai-rewriter',
          version: '1.0.0',
          onDemand: process.env.WPS_AI_ON_DEMAND === '1',
          hasApiKey: Boolean(cfg.apiKey),
          model: cfg.model
        });
        return;
      }

      if (pathname === '/api/config' && req.method === 'GET') {
        const cfg = loadConfig(configPath);
        sendJson(res, 200, toPublicConfig(cfg));
        return;
      }

      if (pathname === '/api/config' && (req.method === 'POST' || req.method === 'PUT')) {
        const body = await readJsonBody(req);
        const current = loadConfig(configPath);
        if (body.clearApiKey === true) {
          body.apiKey = '';
        } else if (body.apiKey === undefined || body.apiKey === '') {
          body.apiKey = current.apiKey;
        }
        delete body.clearApiKey;
        const saved = saveConfig(body, configPath);
        sendJson(res, 200, toPublicConfig(saved));
        return;
      }

      if (pathname === '/api/models' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const current = loadConfig(configPath);
        const overrides = { ...body };
        if (!overrides.apiKey && current.apiKey) {
          overrides.apiKey = current.apiKey;
        }
        const result = await fetchModels({ config: current, overrides });
        sendJson(res, 200, result);
        return;
      }

      if (pathname === '/api/test' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const current = loadConfig(configPath);
        const overrides = { ...body };
        if (!overrides.apiKey && current.apiKey) {
          overrides.apiKey = current.apiKey;
        }
        try {
          const result = await testConnection({ config: current, overrides });
          sendJson(res, 200, result);
        } catch (testErr) {
          sendJson(res, 400, {
            ok: false,
            error: testErr?.message || '连接测试失败',
            authVerified: Boolean(testErr?.authVerified),
            availableModels: Array.isArray(testErr?.availableModels) ? testErr.availableModels : []
          });
        }
        return;
      }

      if (pathname === '/api/chat' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const current = loadConfig(configPath);
        await streamRewrite({ req, res, config: current, payload: body });
        return;
      }

      if (pathname === '/api/quick-session' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const session = quickSessions.create(body);
        const mode = encodeURIComponent(session.mode);
        sendJson(res, 200, {
          ok: true,
          id: session.id,
          url: `http://${DEFAULT_HOST}:${DEFAULT_PORT}/dialog.html?quick=${session.id}&mode=${mode}`
        });
        return;
      }

      if (pathname.startsWith('/api/quick-session/') && req.method === 'GET') {
        const id = pathname.slice('/api/quick-session/'.length).trim();
        const session = quickSessions.get(id);
        if (!session) {
          sendJson(res, 404, { ok: false, error: '划词会话已过期或不存在，请重新划词触发。' });
          return;
        }
        sendJson(res, 200, { ok: true, ...session });
        return;
      }

      if (req.method === 'GET' || req.method === 'HEAD') {
        serveStaticFile(res, pathname, addonDir);
        return;
      }

      sendJson(res, 405, { error: 'Method Not Allowed' });
    } catch (err) {
      if (!res.headersSent) {
        sendJson(res, 500, { error: err?.message || 'Internal Server Error' });
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  });

  server.getActivityStats = () => ({ activeRequests, lastActivityAt });
  return server;
}

/**
 * In on-demand mode (activated by launchd when WPS connects), automatically shuts down
 * once WPS has quit and there has been no recent request activity, freeing all memory.
 */
function attachAutoExitWatcher(server, options = {}) {
  const checkIntervalMs = options.checkIntervalMs || 15000;
  const idleGraceMs = options.idleGraceMs || 30000;
  const checkWpsFn = options.isWpsRunning || isWpsRunning;
  const onShutdown =
    options.onShutdown ||
    (() => {
      console.log('[WPS AI 改写助手] 检测到 WPS 已退出且服务空闲，自动退出释放内存。');
      server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 2000).unref();
    });

  let shuttingDown = false;
  const timer = setInterval(async () => {
    if (shuttingDown) return;
    const { activeRequests, lastActivityAt } = server.getActivityStats();
    if (activeRequests > 0) return;
    if (Date.now() - lastActivityAt < idleGraceMs) return;

    const wpsAlive = await checkWpsFn();
    if (!wpsAlive) {
      shuttingDown = true;
      clearInterval(timer);
      onShutdown();
    }
  }, checkIntervalMs);

  timer.unref();
  return timer;
}

if (require.main === module) {
  const server = createServer();
  const listenFdRaw = process.env.WPS_AI_LISTEN_FD;
  const onDemand = process.env.WPS_AI_ON_DEMAND === '1';

  const onListening = () => {
    const modeLabel = onDemand ? '按需唤醒模式（随 WPS 启动，退出后自动停止）' : '手动前台模式';
    console.log(`[WPS AI 改写助手] 本地服务已启动 (${modeLabel}): http://${DEFAULT_HOST}:${DEFAULT_PORT}`);
    console.log(`[WPS AI 改写助手] 配置文件路径: ${getConfigPath()}`);
    if (onDemand) {
      attachAutoExitWatcher(server);
    }
  };

  if (listenFdRaw !== undefined && listenFdRaw !== '') {
    const fd = Number(listenFdRaw);
    if (!Number.isInteger(fd) || fd < 0) {
      console.error(`[WPS AI 改写助手] 无效的监听文件描述符 WPS_AI_LISTEN_FD=${listenFdRaw}`);
      process.exit(1);
    }
    server.listen({ fd }, onListening);
  } else {
    server.listen(DEFAULT_PORT, DEFAULT_HOST, onListening);
  }

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`[WPS AI 改写助手] 端口 ${DEFAULT_PORT} 已被占用，可能服务已在运行。`);
      process.exit(1);
    }
    console.error('[WPS AI 改写助手] 服务异常:', err);
    process.exit(1);
  });

  process.on('SIGTERM', () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  });
}

module.exports = {
  createServer,
  attachAutoExitWatcher,
  isWpsRunning,
  DEFAULT_HOST,
  DEFAULT_PORT
};
