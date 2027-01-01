(function (global) {
  'use strict';

  function getWpsApp() {
    try {
      if (global.parent !== global && getQueryParam('embedded') === '1') return global.parent.WpsAiUtil.getWpsApp();
      if (global.Application) return global.Application;
      if (global.wps && typeof global.wps.WppApplication === 'function') {
        const wpp = global.wps.WppApplication();
        if (wpp && wpp.ActivePresentation) return wpp;
      }
      if (global.wps && typeof global.wps.WpsApplication === 'function') {
        const wps = global.wps.WpsApplication();
        if (wps && wps.ActiveDocument) return wps;
      }
      if (global.wps && global.wps.Application) return global.wps.Application;
    } catch (_) {
      // Running outside WPS host
    }
    return null;
  }

  function getHostType(overrideApp) {
    const app = overrideApp || getWpsApp();
    if (!app) return 'standalone';
    try {
      if (app.ActivePresentation) return 'wpp';
    } catch (_) {
      // ignore
    }
    try {
      if (app.ActiveDocument) return 'wps';
    } catch (_) {
      // ignore
    }
    try {
      const name = String(app.Name || '');
      if (/wpp|presentation|演示/i.test(name)) return 'wpp';
      if (/wps|writer|文字/i.test(name)) return 'wps';
    } catch (_) {
      // ignore
    }
    return 'wps';
  }

  function isWpsEnv() {
    return Boolean(getWpsApp());
  }

  function getBaseUrl() {
    const loc = global.location;
    if (!loc) return 'http://127.0.0.1:38890/';
    const href = loc.href.split('?')[0].split('#')[0];
    const idx = href.lastIndexOf('/');
    return idx >= 0 ? href.slice(0, idx + 1) : href + '/';
  }

  function getApiBase() {
    const loc = global.location;
    if (loc && (loc.protocol === 'http:' || loc.protocol === 'https:')) {
      return loc.origin;
    }
    return 'http://127.0.0.1:38890';
  }

  function getAuthToken() {
    try {
      const meta = global.document && global.document.querySelector('meta[name="inkpulse-token"]');
      return meta ? String(meta.getAttribute('content') || '').trim() : '';
    } catch (_) {
      return '';
    }
  }

  function apiHeaders(extra) {
    const headers = Object.assign({}, extra || {});
    const token = getAuthToken();
    if (token) {
      headers['X-InkPulse-Token'] = token;
    }
    return headers;
  }

  function apiFetch(urlPath, init) {
    const opts = Object.assign({}, init || {});
    opts.headers = apiHeaders(opts.headers);
    const url = /^https?:\/\//i.test(urlPath) ? urlPath : `${getApiBase()}${urlPath}`;
    return global.fetch(url, opts);
  }

  function storageSet(key, value) {
    const serialized = typeof value === 'string' ? value : JSON.stringify(value);
    try {
      const app = getWpsApp();
      if (app && app.PluginStorage && typeof app.PluginStorage.setItem === 'function') {
        app.PluginStorage.setItem(key, serialized);
      } else if (global.wps && global.wps.PluginStorage && typeof global.wps.PluginStorage.setItem === 'function') {
        global.wps.PluginStorage.setItem(key, serialized);
      }
    } catch (_) {
      // ignore host storage error
    }
    try {
      global.localStorage.setItem(key, serialized);
    } catch (_) {
      // ignore localStorage restriction
    }
  }

  function storageGet(key) {
    try {
      const app = getWpsApp();
      if (app && app.PluginStorage && typeof app.PluginStorage.getItem === 'function') {
        const val = app.PluginStorage.getItem(key);
        if (val !== null && val !== undefined && val !== '') return val;
      } else if (global.wps && global.wps.PluginStorage && typeof global.wps.PluginStorage.getItem === 'function') {
        const val = global.wps.PluginStorage.getItem(key);
        if (val !== null && val !== undefined && val !== '') return val;
      }
    } catch (_) {
      // fallback to localStorage
    }
    try {
      return global.localStorage.getItem(key);
    } catch (_) {
      return null;
    }
  }

  function storageGetJson(key) {
    const raw = storageGet(key);
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch (_) {
      return null;
    }
  }

  function closeDialog() {
    if (global.parent !== global && getQueryParam('embedded') === '1') {
      global.parent.postMessage('inkpulse:back', location.origin);
      return;
    }
    try {
      if (global.webkit && global.webkit.messageHandlers && global.webkit.messageHandlers.wpsAiPopup) {
        global.webkit.messageHandlers.wpsAiPopup.postMessage({ action: 'close' });
        return;
      }
    } catch (_) {
      // fallback to window.close
    }
    try {
      global.close();
    } catch (_) {
      // fallback
    }
    try {
      global.opener = null;
      global.open('', '_self');
      global.close();
    } catch (_) {
      // ignore
    }
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getQueryParam(name) {
    try {
      return new URLSearchParams(global.location.search).get(name);
    } catch (_) {
      return null;
    }
  }

  async function* readEvents(resp) {
    const reader = resp.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let currentEvent = 'message';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';

      for (const rawLine of lines) {
        const line = rawLine.trimEnd();
        if (!line) {
          currentEvent = 'message';
          continue;
        }
        if (line.startsWith('event:')) {
          currentEvent = line.slice(6).trim();
          continue;
        }
        if (!line.startsWith('data:')) continue;

        const dataText = line.slice(5).trim();
        let data;
        try {
          data = JSON.parse(dataText);
        } catch (_) {
          continue;
        }

        yield { currentEvent, data };
      }
    }
  }

  function bindApiSwitch(config, onChange, vision = false) {
    const select = document.getElementById('apiSwitch');
    if (!select || !config.profiles || config.profiles.length < 2) return;
    select.hidden = false;
    select.replaceChildren();
    for (const profile of config.profiles) {
      const model = (vision && profile.visionModel) || profile.model;
      select.add(new Option(profile.profileName + ' · ' + model, profile.profileId));
    }
    select.value = config.profileId;
    select.onchange = () => onChange(config.profiles.find(p => p.profileId === select.value));
  }

  async function showPopup() {
    const resp = await apiFetch('/api/popup', { method: 'POST' });
    if (!resp.ok) throw new Error('无法启动浮窗，请从访达的个人应用程序文件夹打开 InkPulse。');
  }

  global.WpsAiUtil = {
    showPopup,
    bindApiSwitch,
    readEvents,
    getWpsApp,
    getHostType,
    isWpsEnv,
    getBaseUrl,
    getApiBase,
    getAuthToken,
    apiHeaders,
    apiFetch,
    storageSet,
    storageGet,
    storageGetJson,
    closeDialog,
    escapeHtml,
    getQueryParam
  };
})(window);
