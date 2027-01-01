'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const DEFAULT_CONFIG_DIR = path.join(os.homedir(), '.wps-ai-rewriter');
const DEFAULT_CONFIG_PATH = path.join(DEFAULT_CONFIG_DIR, 'config.json');

const DEFAULT_PRESETS = [
  {
    id: 'polish',
    name: '智能润色',
    shortName: '润色',
    instruction: '请润色以下文本，使其表达更自然、流畅、清晰且富有条理，保留原意和关键信息，不要编造事实。'
  },
  {
    id: 'fix',
    name: '语法纠错',
    shortName: '纠错',
    instruction: '请修正以下文本中的错别字、标点错误、语病与不通顺之处，尽量保持原有句式、风格与用词，做最小必要修改。'
  },
  {
    id: 'concise',
    name: '精简提炼',
    shortName: '精简',
    instruction: '请精简以下文本，去除冗余重复表达，保留全部核心要点，让句子更紧凑有力。'
  },
  {
    id: 'formal',
    name: '正式专业',
    shortName: '正式',
    instruction: '请将以下文本改写为更正式、专业、得体的职场/公文书面表达，逻辑清晰、用词准确。'
  },
  {
    id: 'academic',
    name: '学术表达',
    shortName: '学术',
    instruction: '请将以下文本改写为严谨、客观、规范的学术论文书面表达，避免口语化措辞，保持原有论点与专业术语准确。'
  },
  {
    id: 'expand',
    name: '丰富扩写',
    shortName: '扩写',
    category: 'rewrite',
    instruction: '请在保持核心观点不变的前提下，对以下文本进行适度补充和展开，使其更有说服力、细节更完整。'
  },
  {
    id: 'translate',
    name: '智能互译',
    shortName: '互译',
    category: 'translate',
    instruction:
      '请自动识别以下文本的主要语言：若主体为中文，请翻译为自然地道、专业流畅的英文；若主体为英文或其他外文，请翻译为信达雅、符合中文表达习惯的简体中文。保留专有名词、数字及原有段落换行结构，直接输出译文，不要附加解释。'
  },
  {
    id: 'zh2en',
    name: '中译英',
    shortName: '译英',
    category: 'translate',
    instruction:
      '请将以下中文文本翻译为自然地道、清晰专业的英文，准确传达原意，保留专有名词、数字及原有段落换行结构，直接输出英文译文，不要附加解释。'
  },
  {
    id: 'en2zh',
    name: '英译中',
    shortName: '译中',
    category: 'translate',
    instruction:
      '请将以下外文文本翻译为自然流畅、准确易懂的简体中文，避免生硬翻译腔，保留必要专业术语及原有段落换行结构，直接输出中文译文，不要附加解释。'
  }
];

const DEFAULT_CONFIG = {
  imageModel: 'gpt-image-2',
  profileId: 'default',
  profileName: '默认接口',
  otherProfiles: [],
  visionApiUrl: '',
  visionApiKey: '',
  visionModel: '',
  apiUrl: 'https://api.deepseek.com/v1',
  apiKey: '',
  model: 'deepseek-chat',
  temperature: 0.4,
  maxTokens: 2048,
  timeoutMs: 60000,
  systemPrompt:
    '你是一位资深的中文文字编辑与写作专家。请严格按照用户的改写要求修改原文，直接输出修改后的正文内容本身，不要添加任何开场白、解释说明、引号或 Markdown 代码块包裹；保持原文的段落换行结构。',
  useTrackRevisions: false,
  autoRunOnOpen: true,
  customHeaders: {},
  presets: DEFAULT_PRESETS
};

const SENSITIVE_HEADER_RE =
  /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|api-key)$|(auth|token|key|secret|pass|credential|cookie|session|signature)/i;

function isSensitiveHeaderName(headerName) {
  return SENSITIVE_HEADER_RE.test(String(headerName || '').trim());
}

function getUrlOrigin(rawUrl) {
  const input = String(rawUrl || '').trim();
  if (!input) return '';
  try {
    const parsed = new URL(input);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.origin.toLowerCase();
  } catch (_) {
    return '';
  }
}

function isSameCredentialOrigin(savedUrl, candidateUrl) {
  const savedOrigin = getUrlOrigin(savedUrl);
  const candidateOrigin = getUrlOrigin(candidateUrl);
  return Boolean(savedOrigin && candidateOrigin && savedOrigin === candidateOrigin);
}

/**
 * Normalizes a user-supplied custom LLM URL into a concrete chat completions endpoint.
 * Supports:
 * - https://api.openai.com/v1                -> https://api.openai.com/v1/chat/completions
 * - https://api.deepseek.com                 -> https://api.deepseek.com/v1/chat/completions
 * - https://example.com/v1/chat/completions  -> unchanged
 * - https://example.com/api/chat/completions -> unchanged
 * - https://example.com/v4/                  -> https://example.com/v4/chat/completions
 * - https://example.com/custom/endpoint#raw  -> https://example.com/custom/endpoint (literal override)
 */
function normalizeChatEndpoint(rawUrl) {
  const input = String(rawUrl || '').trim();
  if (!input) {
    throw new Error('请先在设置中填写大模型 API URL');
  }

  let parsed;
  try {
    parsed = new URL(input);
  } catch (_) {
    throw new Error(`API URL 格式不正确: ${input}`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('API URL 必须以 http:// 或 https:// 开头');
  }

  // Allow forcing exact URL without suffix appending via #raw
  if (parsed.hash === '#raw') {
    parsed.hash = '';
    return parsed.toString();
  }

  const pathname = parsed.pathname.replace(/\/+$/, '');

  // Already specifies chat/completions or responses endpoint
  if (/\/chat\/completions$/i.test(pathname) || /\/completions$/i.test(pathname)) {
    parsed.pathname = pathname;
    return parsed.toString();
  }

  // Has explicit API version path like /v1, /v2, /v4, /api/paas/v4, /compatible-mode/v1, /openai/deployments/...
  if (/\/v\d+[a-z0-9_-]*$/i.test(pathname) || /\/openai$/i.test(pathname)) {
    parsed.pathname = `${pathname}/chat/completions`;
    return parsed.toString();
  }

  // Root URL like https://api.deepseek.com or http://127.0.0.1:11434
  if (!pathname || pathname === '/') {
    parsed.pathname = '/v1/chat/completions';
    return parsed.toString();
  }

  // Other custom path prefix (e.g. https://proxy.example.com/openai-compat)
  parsed.pathname = `${pathname}/chat/completions`;
  return parsed.toString();
}

/**
 * Derives the OpenAI-compatible /models endpoint from a custom LLM URL.
 */
function normalizeModelsEndpoint(rawUrl) {
  const chatEndpoint = normalizeChatEndpoint(rawUrl);
  const parsed = new URL(chatEndpoint);
  const pathname = parsed.pathname.replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(pathname)) {
    parsed.pathname = pathname.replace(/\/chat\/completions$/i, '/models');
  } else if (/\/completions$/i.test(pathname)) {
    parsed.pathname = pathname.replace(/\/completions$/i, '/models');
  } else {
    parsed.pathname = `${pathname}/models`;
  }
  parsed.search = '';
  return parsed.toString();
}

function getConfigPath(customPath) {
  return customPath || process.env.WPS_AI_CONFIG_PATH || DEFAULT_CONFIG_PATH;
}

function getSessionTokenPath(customConfigPath) {
  return path.join(path.dirname(getConfigPath(customConfigPath)), '.session-token');
}

function cloneDefaultConfig() {
  return JSON.parse(JSON.stringify(DEFAULT_CONFIG));
}

function sanitizePresets(presets) {
  if (!Array.isArray(presets) || presets.length === 0) {
    return JSON.parse(JSON.stringify(DEFAULT_PRESETS));
  }
  const defaultMap = new Map(DEFAULT_PRESETS.map((p) => [p.id, p]));
  const cleaned = [];
  const seen = new Set();
  for (const item of presets) {
    if (!item || typeof item !== 'object') continue;
    const id = String(item.id || '').trim() || `custom_${cleaned.length + 1}`;
    const name = String(item.name || '').trim();
    const instruction = String(item.instruction || '').trim();
    if (!name || !instruction || seen.has(id)) continue;
    seen.add(id);
    const def = defaultMap.get(id);
    cleaned.push({
      id,
      name,
      shortName: String(item.shortName || name).trim().slice(0, 6),
      category: item.category || (def && def.category) || 'rewrite',
      instruction
    });
  }
  // Automatically append any newly shipped built-in presets (e.g., translation modes)
  for (const def of DEFAULT_PRESETS) {
    if (!seen.has(def.id)) {
      seen.add(def.id);
      cleaned.push({ ...def });
    }
  }
  return cleaned.length > 0 ? cleaned : JSON.parse(JSON.stringify(DEFAULT_PRESETS));
}

function sanitizeCustomHeaders(rawHeaders) {
  if (!rawHeaders || typeof rawHeaders !== 'object' || Array.isArray(rawHeaders)) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(rawHeaders)
      .filter(([k, v]) => typeof k === 'string' && k.trim() && typeof v === 'string')
      .map(([k, v]) => [k.trim(), v.trim()])
  );
}

function profileFields(raw) {
  const field = key => typeof raw[key] === 'string' ? raw[key].trim() : DEFAULT_CONFIG[key];
  return {
    imageModel: field('imageModel') || DEFAULT_CONFIG.imageModel,
    profileId: field('profileId') || 'default',
    profileName: field('profileName').slice(0, 48) || '默认接口',
    apiUrl: field('apiUrl'), apiKey: field('apiKey'), model: field('model'),
    visionApiUrl: field('visionApiUrl'), visionApiKey: field('visionApiKey'), visionModel: field('visionModel'),
    customHeaders: sanitizeCustomHeaders(raw.customHeaders)
  };
}

// The active profile stays at the top level for older installations.
function selectProfile(config, id) {
  if (id === undefined || id === config.profileId) return config;
  const saved = [profileFields(config), ...config.otherProfiles];
  const selected = id === 'new'
    ? profileFields({ profileId: 'new', profileName: '新接口', apiUrl: '', model: '' })
    : saved.find(item => item.profileId === id);
  if (!selected) throw new Error('接口已删除，请重新打开窗口');
  return { ...config, ...selected, otherProfiles: saved.filter(item => item.profileId !== id) };
}

function sanitizeConfig(raw) {
  const base = cloneDefaultConfig();
  if (!raw || typeof raw !== 'object') return base;

  const merged = {
    ...base,
    ...profileFields(raw),
    otherProfiles: Array.isArray(raw.otherProfiles)
      ? raw.otherProfiles.filter(p => p && p.profileId && p.profileId !== raw.profileId).map(profileFields)
      : [],
    temperature:
      typeof raw.temperature === 'number' && Number.isFinite(raw.temperature)
        ? Math.min(2, Math.max(0, raw.temperature))
        : base.temperature,
    maxTokens:
      typeof raw.maxTokens === 'number' && Number.isFinite(raw.maxTokens)
        ? Math.min(32768, Math.max(64, Math.round(raw.maxTokens)))
        : base.maxTokens,
    timeoutMs:
      typeof raw.timeoutMs === 'number' && Number.isFinite(raw.timeoutMs)
        ? Math.min(300000, Math.max(5000, Math.round(raw.timeoutMs)))
        : base.timeoutMs,
    systemPrompt:
      typeof raw.systemPrompt === 'string' && raw.systemPrompt.trim()
        ? raw.systemPrompt.trim()
        : base.systemPrompt,
    useTrackRevisions: Boolean(raw.useTrackRevisions),
    autoRunOnOpen: raw.autoRunOnOpen === undefined ? base.autoRunOnOpen : Boolean(raw.autoRunOnOpen),
    presets: sanitizePresets(raw.presets)
  };

  return merged;
}

function loadConfig(customPath) {
  const filePath = getConfigPath(customPath);
  try {
    if (!fs.existsSync(filePath)) {
      return cloneDefaultConfig();
    }
    const content = fs.readFileSync(filePath, 'utf8');
    return sanitizeConfig(JSON.parse(content));
  } catch (err) {
    console.warn(`[config-store] Failed to load ${filePath}:`, err.message);
    return cloneDefaultConfig();
  }
}

function saveConfig(patch, customPath) {
  const filePath = getConfigPath(customPath);
  const current = loadConfig(filePath);
  const next = sanitizeConfig({ ...current, ...patch });

  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(filePath, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 });
  try {
    fs.chmodSync(filePath, 0o600);
  } catch (_) {
    // ignore on platforms without POSIX chmod
  }
  return next;
}

function maskApiKey(apiKey) {
  const key = String(apiKey || '');
  if (!key) return '';
  if (key.length <= 8) return '••••••••';
  return `${key.slice(0, 4)}••••${key.slice(-4)}`;
}

function redactCustomHeaders(customHeaders) {
  const cleaned = sanitizeCustomHeaders(customHeaders);
  const redacted = {};
  const sensitiveHeaderNames = [];

  for (const [k, v] of Object.entries(cleaned)) {
    if (isSensitiveHeaderName(k)) {
      sensitiveHeaderNames.push(k);
      redacted[k] = maskApiKey(v);
    } else {
      redacted[k] = v;
    }
  }

  return { redacted, sensitiveHeaderNames };
}

/**
 * Resolves customHeaders for a request or save operation while binding saved credentials
 * strictly to the saved API origin:
 * - On the same origin: unchanged masked placeholders restore the saved real value.
 * - On a different origin: saved headers and masked placeholders are NEVER forwarded.
 */
function resolveCustomHeadersForOrigin({ savedHeaders, savedApiUrl, incomingHeaders, targetApiUrl }) {
  const saved = sanitizeCustomHeaders(savedHeaders);
  const sameOrigin = !targetApiUrl || isSameCredentialOrigin(savedApiUrl, targetApiUrl);

  if (incomingHeaders === undefined) {
    return sameOrigin ? { ...saved } : {};
  }

  const incoming = sanitizeCustomHeaders(incomingHeaders);
  const resolved = {};

  for (const [k, v] of Object.entries(incoming)) {
    if (isSensitiveHeaderName(k)) {
      const savedVal = saved[k];
      const maskedSaved = savedVal ? maskApiKey(savedVal) : '';
      const isMaskedPlaceholder = Boolean(maskedSaved && v === maskedSaved) || /^[•*]+$/.test(v);
      if (isMaskedPlaceholder) {
        if (sameOrigin && savedVal) {
          resolved[k] = savedVal;
        }
        continue;
      }
    }
    resolved[k] = v;
  }

  return resolved;
}

function toPublicConfig({ otherProfiles = [], ...config }) {
  return {
    ...publicFields(config),
    profiles: [profileFields(config), ...otherProfiles].map(publicFields)
  };
}

function publicFields(config) {
  let resolvedEndpoint = '';
  try {
    resolvedEndpoint = normalizeChatEndpoint(config.apiUrl);
  } catch (_) {
    resolvedEndpoint = '';
  }

  const { apiKey, visionApiKey, customHeaders, ...safeRest } = config;
  const { redacted, sensitiveHeaderNames } = redactCustomHeaders(customHeaders);

  return {
    ...safeRest,
    hasVisionApiKey: Boolean(visionApiKey),
    apiKey: '',
    hasApiKey: Boolean(apiKey),
    maskedApiKey: maskApiKey(apiKey),
    customHeaders: redacted,
    sensitiveHeaderNames,
    hasSensitiveCustomHeaders: sensitiveHeaderNames.length > 0,
    apiOrigin: getUrlOrigin(config.apiUrl),
    resolvedEndpoint
  };
}

module.exports = {
  DEFAULT_CONFIG,
  selectProfile,
  DEFAULT_PRESETS,
  isSensitiveHeaderName,
  getUrlOrigin,
  isSameCredentialOrigin,
  normalizeChatEndpoint,
  normalizeModelsEndpoint,
  getConfigPath,
  getSessionTokenPath,
  loadConfig,
  saveConfig,
  maskApiKey,
  redactCustomHeaders,
  resolveCustomHeadersForOrigin,
  toPublicConfig
};
