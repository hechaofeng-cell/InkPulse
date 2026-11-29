'use strict';

const { normalizeChatEndpoint, normalizeModelsEndpoint } = require('./config-store');

function buildAuthHeaders(config) {
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream, application/json',
    'User-Agent': 'OpenAI/JS 4.0'
  };

  if (config.apiKey) {
    headers.Authorization = /^Bearer\s+/i.test(config.apiKey)
      ? config.apiKey
      : `Bearer ${config.apiKey}`;
  }

  if (config.customHeaders && typeof config.customHeaders === 'object') {
    for (const [k, v] of Object.entries(config.customHeaders)) {
      if (k && typeof v === 'string') {
        headers[k] = v;
      }
    }
  }

  return headers;
}

function isTransientSocketError(err) {
  if (!err || err.name === 'AbortError') return false;
  const code = err?.cause?.code || err?.code || '';
  const msg = `${err?.message || ''} ${err?.cause?.message || ''}`;
  return (
    /UND_ERR_SOCKET|ECONNRESET|EPIPE|ETIMEDOUT|EAI_AGAIN/i.test(code) ||
    /other side closed|socket hang up|ECONNRESET/i.test(msg)
  );
}

async function fetchWithRetry(url, init, retries = 1) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fetch(url, init);
    } catch (err) {
      lastErr = err;
      if (attempt < retries && isTransientSocketError(err) && !init?.signal?.aborted) {
        await new Promise((r) => setTimeout(r, 350));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

function formatNetworkError(err, timeoutMs) {
  if (err?.name === 'AbortError') {
    return `请求已超时（>${Math.round((timeoutMs || 30000) / 1000)}秒），请检查网络或代理设置`;
  }
  const causeCode = err?.cause?.code ? `[${err.cause.code}] ` : '';
  const detail = err?.cause?.message || err?.message || String(err);
  if (/other side closed|UND_ERR_SOCKET|ECONNRESET/i.test(`${causeCode}${detail}`)) {
    return `网络连接被远端或代理重置（${causeCode}${detail}）。如本机开启了代理/VPN，建议将国内模型域名加入直连规则后重试。`;
  }
  return `无法连接大模型接口：${causeCode}${detail}`;
}

function buildMessages({ text, instruction, systemPrompt, contextBefore, contextAfter }) {
  const sys =
    (systemPrompt || '').trim() ||
    '你是一位资深的中文文字编辑与写作专家。请严格按照用户的改写要求修改原文，直接输出修改后的正文内容本身，不要添加任何开场白、解释说明、引号或 Markdown 代码块包裹；保持原文的段落换行结构。';

  const parts = [];
  parts.push(`【改写要求】\n${(instruction || '请润色以下文本，使其更通顺自然，保留原意。').trim()}`);

  if (contextBefore || contextAfter) {
    parts.push(
      '【周边上下文（仅供参考，请勿输出上下文，只输出修改后的目标文本）】\n' +
        (contextBefore ? `前文：${contextBefore}\n` : '') +
        (contextAfter ? `后文：${contextAfter}` : '')
    );
  }

  parts.push(`【待修改原文】\n${text}`);
  parts.push('请直接输出修改后的最终文本，不要包含任何多余解释：');

  return [
    { role: 'system', content: sys },
    { role: 'user', content: parts.join('\n\n') }
  ];
}

function extractErrorMessage(status, rawBody) {
  if (!rawBody) return `模型服务返回 HTTP ${status}`;
  try {
    const parsed = JSON.parse(rawBody);
    const msg =
      parsed?.error?.message ||
      parsed?.message ||
      parsed?.detail ||
      parsed?.msg ||
      (typeof parsed?.error === 'string' ? parsed.error : '');
    if (msg) return `HTTP ${status}: ${msg}`;
  } catch (_) {
    // plain text body
  }
  const compact = String(rawBody).replace(/\s+/g, ' ').trim().slice(0, 260);
  return `HTTP ${status}: ${compact}`;
}

function sendSseEvent(res, eventName, payload) {
  if (res.writableEnded) return;
  res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
}

/**
 * Fetches available models from an OpenAI-compatible GET /models endpoint.
 */
async function fetchModels({ config, overrides }) {
  const effective = {
    ...config,
    ...(overrides || {})
  };
  const endpoint = normalizeModelsEndpoint(effective.apiUrl);
  const controller = new AbortController();
  const timeoutMs = Math.min(effective.timeoutMs || 20000, 25000);
  const timer = setTimeout(() => controller.abort(new Error('拉取模型超时')), timeoutMs);

  try {
    const headers = buildAuthHeaders(effective);
    headers.Accept = 'application/json';

    const upstream = await fetchWithRetry(
      endpoint,
      {
        method: 'GET',
        headers,
        signal: controller.signal
      },
      1
    );

    if (!upstream.ok) {
      const errText = await upstream.text().catch(() => '');
      throw new Error(extractErrorMessage(upstream.status, errText));
    }

    const data = await upstream.json();
    const rawList = Array.isArray(data?.data)
      ? data.data
      : Array.isArray(data?.models)
      ? data.models
      : [];

    const models = rawList
      .map((item) => {
        if (typeof item === 'string') return { id: item, isText: true };
        const id = String(item?.id || item?.name || '').trim();
        const outMods = Array.isArray(item?.output_modalities) ? item.output_modalities : null;
        const isText = outMods ? outMods.includes('text') : !/embed|whisper|tts|dall-e|image|u1/i.test(id);
        return id ? { id, isText } : null;
      })
      .filter(Boolean);

    // Put text chat models first
    models.sort((a, b) => Number(b.isText) - Number(a.isText));

    return {
      ok: true,
      endpoint,
      models: models.map((m) => m.id),
      textModels: models.filter((m) => m.isText).map((m) => m.id)
    };
  } catch (err) {
    if (err instanceof Error && /^HTTP \d+:/.test(err.message)) {
      throw err;
    }
    throw new Error(formatNetworkError(err, timeoutMs));
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Streams a rewrite request to a custom OpenAI-compatible LLM endpoint and forwards
 * normalized SSE events (`meta`, `thinking`, `delta`, `done`, `error`) to the dialog.
 */
async function streamRewrite({ req, res, config, payload }) {
  const text = String(payload.text || '');
  if (!text.trim()) {
    res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: '待修改文本不能为空' }));
    return;
  }

  let endpoint;
  try {
    endpoint = normalizeChatEndpoint(payload.apiUrl || config.apiUrl);
  } catch (err) {
    res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: err.message }));
    return;
  }

  const effectiveConfig = {
    ...config,
    apiUrl: payload.apiUrl || config.apiUrl,
    apiKey: payload.apiKey !== undefined ? payload.apiKey : config.apiKey,
    model: (payload.model || config.model || '').trim(),
    temperature:
      typeof payload.temperature === 'number' && Number.isFinite(payload.temperature)
        ? payload.temperature
        : config.temperature,
    maxTokens:
      typeof payload.maxTokens === 'number' && Number.isFinite(payload.maxTokens)
        ? payload.maxTokens
        : config.maxTokens,
    systemPrompt: payload.systemPrompt || config.systemPrompt
  };

  if (!effectiveConfig.model) {
    res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: '请先在设置中填写模型名称（Model）' }));
    return;
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });

  const controller = new AbortController();
  const timeoutMs = effectiveConfig.timeoutMs || 60000;
  const timer = setTimeout(() => controller.abort(new Error('请求超时')), timeoutMs);

  let clientClosed = false;
  req.on('close', () => {
    if (!res.writableEnded) {
      clientClosed = true;
      controller.abort(new Error('客户端取消请求'));
    }
  });

  const startedAt = Date.now();
  sendSseEvent(res, 'meta', {
    model: effectiveConfig.model,
    endpoint
  });

  const body = {
    model: effectiveConfig.model,
    messages: buildMessages({
      text,
      instruction: payload.instruction,
      systemPrompt: effectiveConfig.systemPrompt,
      contextBefore: payload.contextBefore,
      contextAfter: payload.contextAfter
    }),
    temperature: effectiveConfig.temperature,
    max_tokens: effectiveConfig.maxTokens,
    stream: true
  };

  try {
    const upstream = await fetchWithRetry(
      endpoint,
      {
        method: 'POST',
        headers: buildAuthHeaders(effectiveConfig),
        body: JSON.stringify(body),
        signal: controller.signal
      },
      1
    );

    if (!upstream.ok) {
      const errText = await upstream.text().catch(() => '');
      let msg = extractErrorMessage(upstream.status, errText);
      if (upstream.status === 429) {
        msg += '（当前模型触发了平台并发/速率限制，可稍后重试或在设置中切换其他可用模型）';
      }
      sendSseEvent(res, 'error', { message: msg });
      res.end();
      return;
    }

    const contentType = (upstream.headers.get('content-type') || '').toLowerCase();

    // Some custom gateways ignore `stream: true` and return plain application/json
    if (contentType.includes('application/json') || !upstream.body) {
      const data = await upstream.json();
      const fullContent =
        data?.choices?.[0]?.message?.content ??
        data?.choices?.[0]?.text ??
        data?.output?.text ??
        '';
      if (!fullContent) {
        sendSseEvent(res, 'error', { message: '模型返回为空，请检查接口协议或模型名称' });
        res.end();
        return;
      }
      sendSseEvent(res, 'delta', { content: fullContent });
      sendSseEvent(res, 'done', {
        content: fullContent,
        elapsedMs: Date.now() - startedAt,
        model: data?.model || effectiveConfig.model
      });
      res.end();
      return;
    }

    const reader = upstream.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let accumulated = '';
    let resolvedModel = effectiveConfig.model;
    let sentThinkingHint = false;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || line.startsWith(':')) continue;
        if (!line.startsWith('data:')) continue;

        const dataStr = line.slice(5).trim();
        if (!dataStr || dataStr === '[DONE]') {
          continue;
        }

        let parsed;
        try {
          parsed = JSON.parse(dataStr);
        } catch (_) {
          continue;
        }

        if (parsed?.error) {
          const msg =
            parsed.error.message ||
            (typeof parsed.error === 'string' ? parsed.error : JSON.stringify(parsed.error));
          sendSseEvent(res, 'error', { message: msg });
          res.end();
          return;
        }

        if (parsed?.model) {
          resolvedModel = parsed.model;
        }

        const reasoning = parsed?.choices?.[0]?.delta?.reasoning_content;
        if (reasoning && !accumulated && !sentThinkingHint) {
          sentThinkingHint = true;
          sendSseEvent(res, 'thinking', { active: true });
        }

        const delta =
          parsed?.choices?.[0]?.delta?.content ??
          parsed?.choices?.[0]?.message?.content ??
          parsed?.choices?.[0]?.text ??
          '';

        if (delta) {
          accumulated += delta;
          sendSseEvent(res, 'delta', { content: delta });
        }
      }
    }

    // Flush any remaining buffered JSON line if upstream omitted trailing newline
    const tail = buffer.trim();
    if (tail.startsWith('data:')) {
      const dataStr = tail.slice(5).trim();
      if (dataStr && dataStr !== '[DONE]') {
        try {
          const parsed = JSON.parse(dataStr);
          const delta =
            parsed?.choices?.[0]?.delta?.content ??
            parsed?.choices?.[0]?.message?.content ??
            '';
          if (delta) {
            accumulated += delta;
            sendSseEvent(res, 'delta', { content: delta });
          }
        } catch (_) {
          // ignore trailing partial chunk
        }
      }
    }

    if (!accumulated) {
      sendSseEvent(res, 'error', {
        message: '未从模型收到有效文本内容，请确认该模型支持 Chat Completions 接口'
      });
    } else {
      sendSseEvent(res, 'done', {
        content: accumulated,
        elapsedMs: Date.now() - startedAt,
        model: resolvedModel
      });
    }
    res.end();
  } catch (err) {
    if (!clientClosed) {
      sendSseEvent(res, 'error', { message: formatNetworkError(err, timeoutMs) });
    }
    if (!res.writableEnded) res.end();
  } finally {
    clearTimeout(timer);
  }
}

async function testConnection({ config, overrides }) {
  const effective = {
    ...config,
    ...(overrides || {})
  };
  const endpoint = normalizeChatEndpoint(effective.apiUrl);
  const modelName = String(effective.model || '').trim();
  if (!modelName) {
    throw new Error('请填写模型名称（Model）');
  }

  const controller = new AbortController();
  const timeoutMs = Math.min(effective.timeoutMs || 25000, 30000);
  const timer = setTimeout(() => controller.abort(new Error('连接测试超时')), timeoutMs);
  const startedAt = Date.now();

  try {
    const upstream = await fetchWithRetry(
      endpoint,
      {
        method: 'POST',
        headers: buildAuthHeaders(effective),
        body: JSON.stringify({
          model: modelName,
          messages: [{ role: 'user', content: '请只回复 OK' }],
          max_tokens: 128,
          stream: false
        }),
        signal: controller.signal
      },
      1
    );

    if (!upstream.ok) {
      const errText = await upstream.text().catch(() => '');
      const baseErr = extractErrorMessage(upstream.status, errText);

      // If inference returned 429 / 404 / 400 (model rate-limited or invalid model ID),
      // probe GET /models to tell the user clearly if their URL & Key actually work and list usable models!
      if (upstream.status === 429 || upstream.status === 404 || upstream.status === 400) {
        let modelProbe = null;
        try {
          modelProbe = await fetchModels({ config, overrides });
        } catch (_) {
          modelProbe = null;
        }

        if (modelProbe && modelProbe.ok) {
          const candidates = (modelProbe.textModels.length ? modelProbe.textModels : modelProbe.models).filter(
            (m) => m !== modelName
          );
          const hint =
            upstream.status === 429
              ? `URL 和 API Key 认证已通过，但当前模型「${modelName}」触发了平台限流（${baseErr}）。`
              : `URL 和 API Key 认证已通过，但当前模型「${modelName}」不可用（${baseErr}）。`;
          const err = new Error(
            candidates.length
              ? `${hint}建议从下方可用模型中点击切换后再测。`
              : `${hint}请稍后重试或更换模型名称。`
          );
          err.availableModels = modelProbe.textModels.length ? modelProbe.textModels : modelProbe.models;
          err.authVerified = true;
          throw err;
        }
      }

      throw new Error(baseErr);
    }

    const data = await upstream.json();
    const message = data?.choices?.[0]?.message || {};
    const reply =
      message.content ??
      data?.choices?.[0]?.text ??
      (message.reasoning_content ? '(模型思考响应正常)' : '');

    return {
      ok: true,
      endpoint,
      model: data?.model || modelName,
      reply: String(reply).trim().slice(0, 60),
      elapsedMs: Date.now() - startedAt
    };
  } catch (err) {
    if (err && (err.authVerified || /^HTTP \d+:/.test(err.message || ''))) {
      throw err;
    }
    throw new Error(formatNetworkError(err, timeoutMs));
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  buildAuthHeaders,
  buildMessages,
  fetchModels,
  streamRewrite,
  testConnection
};
