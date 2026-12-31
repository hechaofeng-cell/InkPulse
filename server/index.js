'use strict';

const { execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const {
  loadConfig,
  saveConfig,
  toPublicConfig,
  getConfigPath,
  getSessionTokenPath,
  isSameCredentialOrigin,
  resolveCustomHeadersForOrigin
} = require('./config-store');
const { fetchModels, streamRewrite, testConnection } = require('./llm-proxy');

const { serveSpeech } = require('./speech');

const DEFAULT_HOST = process.env.WPS_AI_HOST || '127.0.0.1';
const DEFAULT_PORT = Number(process.env.WPS_AI_PORT || 38890);
const ADDON_DIR = path.resolve(__dirname, '..', 'addon');
const TOKEN_HEADER = 'x-inkpulse-token';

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

function isLoopbackHostHeader(hostHeader) {
  if (!hostHeader || typeof hostHeader !== 'string') return true;
  const normalized = hostHeader.trim().toLowerCase();
  return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(normalized);
}

function getAllowedLocalOrigin(req, server) {
  const origin = req.headers.origin;
  if (!origin || typeof origin !== 'string') return '';
  let parsed;
  try {
    parsed = new URL(origin);
  } catch (_) {
    return '';
  }
  if (parsed.protocol !== 'http:') return '';
  const host = parsed.hostname.toLowerCase();
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '[::1]') return '';

  const addr = server && typeof server.address === 'function' ? server.address() : null;
  const activePort = addr && typeof addr === 'object' && addr.port ? String(addr.port) : String(DEFAULT_PORT);
  const originPort = parsed.port || '80';
  if (originPort !== activePort) return '';
  return parsed.origin;
}

function isOriginAllowed(req, server) {
  const secFetchSite = String(req.headers['sec-fetch-site'] || '').trim().toLowerCase();
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    return false;
  }
  if (!req.headers.origin) return true;
  return Boolean(getAllowedLocalOrigin(req, server));
}

function setSecurityHeaders(req, res, server) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");

  const allowedOrigin = getAllowedLocalOrigin(req, server);
  if (allowedOrigin) {
    res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-InkPulse-Token');
  }
}

function timingSafeTokenEqual(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string' || !provided || !expected) {
    return false;
  }
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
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

function injectAuthTokenMeta(html, authToken) {
  const metaTag = `  <meta name="inkpulse-token" content="${authToken}" />\n`;
  if (/<\/head>/i.test(html)) {
    return html.replace(/<\/head>/i, `${metaTag}</head>`);
  }
  return `${metaTag}${html}`;
}

function serveStaticFile(res, urlPath, addonDir, authToken) {
  let safePath;
  try {
    safePath = decodeURIComponent(urlPath === '/' ? '/index.html' : urlPath);
  } catch (_) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return;
  }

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

    if ((ext === '.html' || ext === '.htm') && authToken) {
      fs.readFile(resolved, 'utf8', (readErr, html) => {
        if (readErr) {
          res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Internal Server Error');
          return;
        }
        const injected = injectAuthTokenMeta(html, authToken);
        res.writeHead(200, {
          'Content-Type': contentType,
          'Cache-Control': 'no-cache, no-store, must-revalidate'
        });
        res.end(injected);
      });
      return;
    }

    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'no-cache, no-store, must-revalidate'
    });
    fs.createReadStream(resolved).pipe(res);
  });
}

function writeSessionTokenFile(tokenPath, token) {
  try {
    const dir = path.dirname(tokenPath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(tokenPath, token, { encoding: 'utf8', mode: 0o600 });
    try {
      fs.chmodSync(tokenPath, 0o600);
    } catch (_) {
      // ignore on platforms without POSIX chmod
    }
  } catch (err) {
    console.warn(`[InkPulse] Failed to persist session token file (${tokenPath}):`, err.message);
  }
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
      const captureStatus = String(payload.captureStatus || 'captured');
      const needsConfirm = Boolean(
        payload.needsConfirm ||
          captureStatus === 'clipboard_unchanged' ||
          captureStatus === 'accessibility_denied'
      );
      const record = {
        id,
        text: String(payload.text || ''),
        mode: String(payload.mode || 'translate'),
        sourceApp: String(payload.sourceApp || 'macOS 全局划词'),
        captureStatus,
        needsConfirm,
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

function buildBoundProbeOverrides(current, body) {
  const targetApiUrl = String(body.apiUrl || '').trim() || current.apiUrl;
  const sameOrigin = isSameCredentialOrigin(current.apiUrl, targetApiUrl);

  const overrides = {
    ...body,
    apiUrl: targetApiUrl
  };

  const providedKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
  if (providedKey) {
    overrides.apiKey = providedKey;
  } else if (sameOrigin && current.apiKey) {
    overrides.apiKey = current.apiKey;
  } else {
    // Strictly refuse forwarding saved API key to a different origin!
    overrides.apiKey = '';
    if (!sameOrigin && current.apiKey) {
      overrides._credentialBlockedCrossOrigin = true;
    }
  }

  overrides.customHeaders = resolveCustomHeadersForOrigin({
    savedHeaders: current.customHeaders,
    savedApiUrl: current.apiUrl,
    incomingHeaders: body.customHeaders,
    targetApiUrl
  });

  return overrides;
}

function createServer(options = {}) {
  const addonDir = options.addonDir || ADDON_DIR;
  const configPath = options.configPath || getConfigPath();
  const authToken = options.authToken || crypto.randomBytes(32).toString('hex');
  const tokenPath = options.tokenPath || getSessionTokenPath(configPath);
  if (options.writeTokenFile !== false) {
    writeSessionTokenFile(tokenPath, authToken);
  }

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

    if (!isLoopbackHostHeader(req.headers.host)) {
      sendJson(res, 403, { error: 'Forbidden Host' });
      return;
    }

    setSecurityHeaders(req, res, server);

    if (req.method === 'OPTIONS') {
      if (!isOriginAllowed(req, server)) {
        sendJson(res, 403, { error: 'Forbidden Origin' });
        return;
      }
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
        sendJson(res, 200, {
          ok: true,
          service: 'wps-ai-rewriter',
          name: 'InkPulse',
          version: '1.2.0',
          onDemand: process.env.WPS_AI_ON_DEMAND === '1'
        });
        return;
      }

      if (pathname.startsWith('/api/')) {
        if (!isOriginAllowed(req, server)) {
          sendJson(res, 403, { error: '禁止跨站访问本地接口（Origin/Sec-Fetch-Site 校验失败）' });
          return;
        }
        const providedToken = String(req.headers[TOKEN_HEADER] || '').trim();
        if (!timingSafeTokenEqual(providedToken, authToken)) {
          sendJson(res, 401, {
            error: '本地会话认证失败或服务已重启，请刷新页面后重试',
            code: 'INVALID_SESSION_TOKEN'
          });
          return;
        }
      }

      if (pathname === '/api/config' && req.method === 'GET') {
        const cfg = loadConfig(configPath);
        sendJson(res, 200, toPublicConfig(cfg));
        return;
      }

      if (pathname === '/api/config' && (req.method === 'POST' || req.method === 'PUT')) {
        const body = await readJsonBody(req);
        const current = loadConfig(configPath);
        const nextApiUrl = typeof body.apiUrl === 'string' && body.apiUrl.trim() ? body.apiUrl.trim() : current.apiUrl;
        const sameOrigin = isSameCredentialOrigin(current.apiUrl, nextApiUrl);

        if (body.clearApiKey === true) {
          body.apiKey = '';
        } else if (body.apiKey === undefined || body.apiKey === '') {
          // Bind saved API key to saved origin: changing origin without supplying a new key clears the old key
          body.apiKey = sameOrigin ? current.apiKey : '';
        }
        delete body.clearApiKey;

        if (body.customHeaders !== undefined || !sameOrigin) {
          body.customHeaders = resolveCustomHeadersForOrigin({
            savedHeaders: current.customHeaders,
            savedApiUrl: current.apiUrl,
            incomingHeaders: body.customHeaders,
            targetApiUrl: nextApiUrl
          });
        }

        const saved = saveConfig(body, configPath);
        sendJson(res, 200, toPublicConfig(saved));
        return;
      }

      if (pathname === '/api/models' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const current = loadConfig(configPath);
        const overrides = buildBoundProbeOverrides(current, body);
        const result = await fetchModels({ config: current, overrides });
        sendJson(res, 200, result);
        return;
      }

      if (pathname === '/api/test' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const current = loadConfig(configPath);
        const overrides = buildBoundProbeOverrides(current, body);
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

      if (pathname === '/api/speech' && req.method === 'POST') {
        await serveSpeech(res, await readJsonBody(req), sendJson);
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
        const addr = server.address();
        const activePort = addr && typeof addr === 'object' && addr.port ? addr.port : DEFAULT_PORT;
        const autoFlag = session.needsConfirm ? '&auto=0' : '';
        sendJson(res, 200, {
          ok: true,
          id: session.id,
          captureStatus: session.captureStatus,
          needsConfirm: session.needsConfirm,
          url: `http://${DEFAULT_HOST}:${activePort}/dialog.html?quick=${session.id}&mode=${mode}${autoFlag}`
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
        serveStaticFile(res, pathname, addonDir, authToken);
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
  server.authToken = authToken;
  server.tokenPath = tokenPath;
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
      console.log('[InkPulse] 检测到 WPS 已退出且服务空闲，自动退出释放内存。');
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
    console.log(`[InkPulse] 本地服务已启动 (${modeLabel}): http://${DEFAULT_HOST}:${DEFAULT_PORT}`);
    console.log(`[InkPulse] 配置文件路径: ${getConfigPath()}`);
    if (onDemand) {
      attachAutoExitWatcher(server);
    }
  };

  if (listenFdRaw !== undefined && listenFdRaw !== '') {
    const fd = Number(listenFdRaw);
    if (!Number.isInteger(fd) || fd < 0) {
      console.error(`[InkPulse] 无效的监听文件描述符 WPS_AI_LISTEN_FD=${listenFdRaw}`);
      process.exit(1);
    }
    server.listen({ fd }, onListening);
  } else {
    server.listen(DEFAULT_PORT, DEFAULT_HOST, onListening);
  }

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`[InkPulse] 端口 ${DEFAULT_PORT} 已被占用，可能服务已在运行。`);
      process.exit(1);
    }
    console.error('[InkPulse] 服务异常:', err);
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
  DEFAULT_PORT,
  TOKEN_HEADER
};
