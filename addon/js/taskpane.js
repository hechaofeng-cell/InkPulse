(function (global) {
  'use strict';

  const POLL_MS = 400;
  const Util = global.WpsAiUtil;
  const Prompts = global.WpsAiPrompts;
  const Bridge = global.WpsAiBridge;

  const state = {
    snapshot: null,
    lastSeenKey: '',
    stableCount: 0,
    translatedKey: '',
    result: '',
    controller: null,
    streaming: false,
    config: null
  };
  const els = {};

  function $(id) { return document.getElementById(id); }

  function setStatus(msg) { els.status.textContent = msg; }
  function showError(msg) {
    els.error.style.display = msg ? 'block' : 'none';
    els.error.textContent = msg || '';
  }

  function snapshotKey(snap) {
    return [snap.hostType, snap.slideId || snap.slideIndex || '', snap.shapeId || snap.shapeName || '', snap.start === undefined ? '' : snap.start, snap.text].join('|');
  }

  function instruction() {
    const preset = Prompts.findPreset(Prompts.FALLBACK_PRESETS, els.mode.value);
    return preset.instruction;
  }

  async function loadConfig() {
    try {
      const resp = await Util.apiFetch('/api/config');
      state.config = await resp.json();
    } catch (_) {
      state.config = null;
    }
  }

  async function translate(snap) {
    if (state.controller) state.controller.abort();
    if (!state.config || !state.config.apiUrl) await loadConfig();
    if (!state.config || !state.config.apiUrl || !state.config.model) {
      showError('请先在「设置」中配置 API URL、API Key 与模型。');
      return;
    }
    showError('');
    const key = snapshotKey(snap) + '|' + els.mode.value;
    state.translatedKey = key;
    state.result = '';
    els.result.textContent = '';
    state.streaming = true;
    state.controller = new AbortController();
    const controller = state.controller;
    setStatus('正在翻译…');

    try {
      const resp = await Util.apiFetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: snap.text,
          instruction: instruction(),
          contextBefore: snap.contextBefore || '',
          contextAfter: snap.contextAfter || ''
        }),
        signal: controller.signal
      });
      if (!resp.ok) {
        let msg = '请求失败 (HTTP ' + resp.status + ')';
        try { const j = await resp.json(); if (j && j.error) msg = j.error; } catch (_) { /* ignore */ }
        throw new Error(msg);
      }
      const reader = resp.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';
      let evt = 'message';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || '';
        for (const raw of lines) {
          const line = raw.trimEnd();
          if (!line) { evt = 'message'; continue; }
          if (line.startsWith('event:')) { evt = line.slice(6).trim(); continue; }
          if (!line.startsWith('data:')) continue;
          let data;
          try { data = JSON.parse(line.slice(5).trim()); } catch (_) { continue; }
          if (evt === 'delta' && data.content) {
            state.result += data.content;
            els.result.textContent = state.result;
          } else if ((evt === 'done' || evt === 'incomplete') && data.content && !state.result) {
            state.result = data.content;
            els.result.textContent = state.result;
          } else if (evt === 'error') {
            throw new Error(data.message || '模型返回错误');
          }
        }
      }
      setStatus('翻译完成');
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      showError(err && err.message ? err.message : String(err));
      setStatus('翻译失败');
    } finally {
      if (state.controller === controller) {
        state.streaming = false;
        state.controller = null;
      }
    }
  }

  function isAutoEligible(snap) {
    if (!snap || !snap.ok || !snap.text || !snap.text.trim()) return false;
    if (els.whole.checked) return true;
    return snap.sourceType !== 'paragraph' && snap.sourceType !== 'ppt_shape';
  }

  function poll() {
    let snap;
    try {
      snap = Bridge.captureSelection();
    } catch (_) {
      return;
    }
    if (!snap || !snap.ok) return;
    if (!isAutoEligible(snap)) {
      state.lastSeenKey = '';
      state.stableCount = 0;
      return;
    }
    const key = snapshotKey(snap);
    if (key === state.lastSeenKey) {
      state.stableCount += 1;
    } else {
      state.lastSeenKey = key;
      state.stableCount = 1;
      state.snapshot = snap;
      els.source.textContent = snap.text;
    }
    if (!els.auto.checked) return;
    // Selection must stay unchanged for two polls (~0.8s) to avoid translating while dragging.
    if (state.stableCount >= 2 && state.translatedKey !== key + '|' + els.mode.value) {
      state.snapshot = snap;
      translate(snap);
    }
  }

  function manualTranslate() {
    const snap = Bridge.captureSelection();
    if (!snap || !snap.ok) {
      showError((snap && snap.message) || '请先选中需要翻译的文字');
      return;
    }
    state.snapshot = snap;
    els.source.textContent = snap.text;
    translate(snap);
  }

  function writeBack(kind) {
    if (!state.snapshot || !state.result.trim()) {
      showError('还没有可写回的译文');
      return;
    }
    const res = kind === 'below'
      ? Bridge.insertBelow(state.snapshot, state.result)
      : Bridge.applyReplacement(state.snapshot, state.result, {});
    if (!res || !res.ok) {
      showError((res && res.message) || '写回失败');
    } else {
      showError('');
      setStatus(kind === 'below' ? '已插入下方' : '已替换原文');
    }
  }

  function copyResult() {
    const text = state.result;
    if (!text) return;
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      setStatus('已复制译文');
    } catch (_) {
      showError('复制失败，请手动选中译文复制');
    }
  }

  function openSettings() {
    const url = Util.getBaseUrl() + 'settings.html';
    const app = Util.getWpsApp();
    try {
      if (app && typeof app.ShowDialog === 'function') {
        app.ShowDialog(url, 'AI 改写助手 · 模型与接口设置', 640, 640, false);
        return;
      }
    } catch (_) { /* fall through */ }
    global.open(url, '_blank');
  }

  function init() {
    els.mode = $('modeSelect');
    els.auto = $('chkAuto');
    els.whole = $('chkWhole');
    els.status = $('status');
    els.error = $('error');
    els.source = $('source');
    els.result = $('result');
    $('btnNow').addEventListener('click', manualTranslate);
    $('btnCopy').addEventListener('click', copyResult);
    $('btnReplace').addEventListener('click', () => writeBack('replace'));
    $('btnBelow').addEventListener('click', () => writeBack('below'));
    $('btnSettings').addEventListener('click', openSettings);
    els.mode.addEventListener('change', () => { state.translatedKey = ''; });
    loadConfig();
    setInterval(poll, POLL_MS);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(window);
