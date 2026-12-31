(function (global) {
  'use strict';

  const Util = global.WpsAiUtil;
  const Prompts = global.WpsAiPrompts;
  const STORAGE_KEY_ONBOARDING = 'inkpulse.onboarding.v1';

  const state = {
    fromDialog: false,
    returnMode: 'polish',
    isDemo: false,
    quickSessionId: '',
    hasSavedKey: false,
    savedOrigin: '',
    savedMaskedKey: '',
    clearApiKeyFlag: false,
    serverHealthy: false,
    connectionVerified: false,
    systemStepDone: false
  };

  const els = {};

  function bindElements() {
    els.btnBackDialog = document.getElementById('btnBackDialog');
    els.settingsAlert = document.getElementById('settingsAlert');
    els.settingsAlertMsg = document.getElementById('settingsAlertMsg');
    els.onboardingBox = document.getElementById('onboardingBox');
    els.onboardingProgress = document.getElementById('onboardingProgress');
    els.stepServer = document.getElementById('stepServer');
    els.stepServerDesc = document.getElementById('stepServerDesc');
    els.stepConfig = document.getElementById('stepConfig');
    els.stepConfigDesc = document.getElementById('stepConfigDesc');
    els.stepTest = document.getElementById('stepTest');
    els.stepTestDesc = document.getElementById('stepTestDesc');
    els.stepSystem = document.getElementById('stepSystem');
    els.chkStepSystemDone = document.getElementById('chkStepSystemDone');
    els.templateChips = document.getElementById('templateChips');
    els.apiUrlInput = document.getElementById('apiUrlInput');
    els.resolvedEndpointHint = document.getElementById('resolvedEndpointHint');
    els.apiKeyInput = document.getElementById('apiKeyInput');
    els.btnToggleKey = document.getElementById('btnToggleKey');
    els.btnClearKey = document.getElementById('btnClearKey');
    els.keyStatusHint = document.getElementById('keyStatusHint');
    els.modelInput = document.getElementById('modelInput');
    els.btnFetchModels = document.getElementById('btnFetchModels');
    els.modelChips = document.getElementById('modelChips');
    els.temperatureInput = document.getElementById('temperatureInput');
    els.temperatureVal = document.getElementById('temperatureVal');
    els.maxTokensInput = document.getElementById('maxTokensInput');
    els.timeoutInput = document.getElementById('timeoutInput');
    els.defaultTrackRevisions = document.getElementById('defaultTrackRevisions');
    els.autoRunOnOpen = document.getElementById('autoRunOnOpen');
    els.systemPromptInput = document.getElementById('systemPromptInput');
    els.customHeadersInput = document.getElementById('customHeadersInput');
    els.customHeadersHint = document.getElementById('customHeadersHint');
    els.btnTestConn = document.getElementById('btnTestConn');
    els.testStatus = document.getElementById('testStatus');
    els.btnClose = document.getElementById('btnClose');
    els.btnSave = document.getElementById('btnSave');
  }

  function showAlert(msg, type = 'info') {
    els.settingsAlert.className = `alert alert-${type}`;
    els.settingsAlertMsg.textContent = msg;
  }

  function hideAlert() {
    els.settingsAlert.className = 'alert hidden';
  }

  function parseOrigin(rawUrl) {
    try {
      const parsed = new URL(String(rawUrl || '').trim());
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
      return parsed.origin.toLowerCase();
    } catch (_) {
      return '';
    }
  }

  function loadOnboardingPrefs() {
    const saved = Util.storageGetJson(STORAGE_KEY_ONBOARDING);
    if (saved && typeof saved === 'object') {
      state.connectionVerified = Boolean(saved.connectionVerified);
      state.systemStepDone = Boolean(saved.systemStepDone);
    }
    els.chkStepSystemDone.checked = state.systemStepDone;
  }

  function saveOnboardingPrefs() {
    Util.storageSet(STORAGE_KEY_ONBOARDING, {
      connectionVerified: state.connectionVerified,
      systemStepDone: state.systemStepDone
    });
  }

  function isLocalEndpoint(url) {
    return /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(\/|$)/i.test(String(url || '').trim());
  }

  function updateChecklistUi(autoExpandIfIncomplete = false) {
    const url = els.apiUrlInput.value.trim();
    const model = els.modelInput.value.trim();
    const currentOrigin = parseOrigin(url);
    const sameOriginAsSaved = Boolean(currentOrigin && state.savedOrigin && currentOrigin === state.savedOrigin);
    const hasKeyReady =
      Boolean(els.apiKeyInput.value.trim()) ||
      (state.hasSavedKey && !state.clearApiKeyFlag && sameOriginAsSaved) ||
      isLocalEndpoint(url);
    const configReady = Boolean(currentOrigin && model && hasKeyReady);

    const setStep = (el, idx, done) => {
      el.classList.toggle('done', done);
      const icon = el.querySelector('.checklist-icon');
      if (icon) icon.textContent = done ? '✓' : String(idx);
    };

    setStep(els.stepServer, 1, state.serverHealthy);
    setStep(els.stepConfig, 2, configReady);
    setStep(els.stepTest, 3, state.connectionVerified);
    setStep(els.stepSystem, 4, state.systemStepDone);

    const doneCount = [state.serverHealthy, configReady, state.connectionVerified, state.systemStepDone].filter(
      Boolean
    ).length;

    els.onboardingProgress.textContent = `${doneCount} / 4 已完成`;
    els.onboardingProgress.className = doneCount === 4 ? 'badge' : 'badge badge-info';
    els.stepConfigDesc.textContent = configReady
      ? `已配置模型 ${model}（${currentOrigin}）。`
      : '请填写 API URL、模型名称与 API Key（本地 Ollama 可留空）。';
    els.stepTestDesc.textContent = state.connectionVerified
      ? '已通过连通性验证，可随时在 WPS 中使用。'
      : '点击左下角「测试连接」确认接口鉴权与所选模型均可正常响应。';

    if (autoExpandIfIncomplete && doneCount < 4) {
      els.onboardingBox.open = true;
    }
  }

  function updateOriginBindingHint() {
    const currentOrigin = parseOrigin(els.apiUrlInput.value);
    if (state.hasSavedKey && !state.clearApiKeyFlag && state.savedOrigin && currentOrigin && currentOrigin !== state.savedOrigin) {
      els.keyStatusHint.textContent = `已切换至新服务商（${currentOrigin}）：出于安全保护，原地址保存的密钥不会转发到新地址，请填写新地址对应的 API Key。`;
      els.apiKeyInput.placeholder = '请输入新服务商的 API Key（本地 Ollama 可留空）';
      return;
    }
    if (state.hasSavedKey && !state.clearApiKeyFlag) {
      els.apiKeyInput.placeholder = `已保存：${state.savedMaskedKey}（留空则保持不变）`;
      els.keyStatusHint.textContent = `当前已保存密钥 ${state.savedMaskedKey}（绑定到 ${state.savedOrigin || '当前地址'}），输入新密钥将覆盖原值。`;
    } else if (state.clearApiKeyFlag) {
      els.apiKeyInput.placeholder = '已标记清除，点击「保存设置」生效';
      els.keyStatusHint.textContent = '已标记清除原 API Key，点击「保存设置」后生效。';
    } else {
      els.apiKeyInput.placeholder = '请输入 sk-...（本地 Ollama 等免鉴权接口可留空）';
      els.keyStatusHint.textContent = '当前尚未保存 API Key。';
    }
  }

  function previewEndpoint(rawUrl) {
    const input = String(rawUrl || '').trim();
    if (!input) {
      els.resolvedEndpointHint.textContent =
        '支持填写 Base URL（自动补全 /chat/completions）或完整请求 URL（加 #raw 可强制按原地址请求）';
      updateOriginBindingHint();
      updateChecklistUi(false);
      return;
    }
    try {
      const parsed = new URL(input);
      if (parsed.hash === '#raw') {
        parsed.hash = '';
        els.resolvedEndpointHint.textContent = `实际请求地址（原样）：${parsed.toString()}`;
      } else {
        const p = parsed.pathname.replace(/\/+$/, '');
        if (/\/chat\/completions$/i.test(p) || /\/completions$/i.test(p)) {
          parsed.pathname = p;
        } else if (/\/v\d+[a-z0-9_-]*$/i.test(p) || /\/openai$/i.test(p)) {
          parsed.pathname = `${p}/chat/completions`;
        } else if (!p || p === '/') {
          parsed.pathname = '/v1/chat/completions';
        } else {
          parsed.pathname = `${p}/chat/completions`;
        }
        els.resolvedEndpointHint.textContent = `实际请求地址：${parsed.toString()}`;
      }
    } catch (_) {
      els.resolvedEndpointHint.textContent = '请输入以 http:// 或 https:// 开头的有效地址';
    }
    updateOriginBindingHint();
    updateChecklistUi(false);
  }

  function renderTemplates() {
    els.templateChips.innerHTML = '';
    for (const tpl of Prompts.PROVIDER_TEMPLATES) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'chip';
      chip.textContent = tpl.name;
      chip.addEventListener('click', () => {
        els.apiUrlInput.value = tpl.apiUrl;
        els.modelInput.value = tpl.model;
        previewEndpoint(tpl.apiUrl);
        els.apiKeyInput.focus();
      });
      els.templateChips.appendChild(chip);
    }
  }

  function collectFormData() {
    const apiUrl = els.apiUrlInput.value.trim();
    const model = els.modelInput.value.trim();
    const apiKey = els.apiKeyInput.value.trim();
    const temperature = Number(els.temperatureInput.value);
    const maxTokens = Number(els.maxTokensInput.value) || 2048;
    const timeoutMs = (Number(els.timeoutInput.value) || 60) * 1000;
    const systemPrompt = els.systemPromptInput.value.trim();

    let customHeaders = {};
    const rawHeaders = els.customHeadersInput.value.trim();
    if (rawHeaders) {
      try {
        const parsed = JSON.parse(rawHeaders);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('额外请求头必须是 JSON 对象');
        }
        customHeaders = parsed;
      } catch (err) {
        throw new Error(`额外请求头 JSON 格式有误：${err.message}`);
      }
    }

    const payload = {
      apiUrl,
      model,
      temperature,
      maxTokens,
      timeoutMs,
      systemPrompt,
      useTrackRevisions: els.defaultTrackRevisions.checked,
      autoRunOnOpen: els.autoRunOnOpen.checked,
      customHeaders
    };

    if (apiKey) {
      payload.apiKey = apiKey;
    } else if (state.clearApiKeyFlag) {
      payload.clearApiKey = true;
    }

    return payload;
  }

  function navigateBackToDialog() {
    const demo = state.isDemo ? '&demo=1' : '';
    const quick = state.quickSessionId ? `&quick=${encodeURIComponent(state.quickSessionId)}` : '';
    const mode = encodeURIComponent(state.returnMode || 'polish');
    global.location.href = `dialog.html?mode=${mode}&auto=1${demo}${quick}`;
  }

  async function checkHealth() {
    try {
      const resp = await fetch(`${Util.getApiBase()}/api/health`, { cache: 'no-store' });
      const data = await resp.json();
      state.serverHealthy = Boolean(resp.ok && data.ok);
      els.stepServerDesc.textContent = state.serverHealthy
        ? `本地服务正常（v${data.version || '1.2.0'} · ${data.onDemand ? 'launchd 按需唤醒模式' : '手动前台模式'}）。`
        : '本地服务响应异常，请检查端口或日志。';
    } catch (_) {
      state.serverHealthy = false;
      els.stepServerDesc.textContent = '无法连接本地代理服务，请先运行 npm run install-mac 或 npm start。';
    }
    updateChecklistUi(false);
  }

  async function loadCurrentConfig() {
    const resp = await Util.apiFetch('/api/config', { cache: 'no-store' });
    if (!resp.ok) {
      let msg = `读取配置失败 (HTTP ${resp.status})`;
      try {
        const err = await resp.json();
        if (err && err.error) msg = err.error;
      } catch (_) {
        // ignore
      }
      throw new Error(msg);
    }
    const cfg = await resp.json();

    els.apiUrlInput.value = cfg.apiUrl || '';
    els.modelInput.value = cfg.model || '';
    els.temperatureInput.value = String(cfg.temperature ?? 0.4);
    els.temperatureVal.textContent = String(cfg.temperature ?? 0.4);
    els.maxTokensInput.value = String(cfg.maxTokens ?? 2048);
    els.timeoutInput.value = String(Math.round((cfg.timeoutMs ?? 60000) / 1000));
    els.defaultTrackRevisions.checked = Boolean(cfg.useTrackRevisions);
    els.autoRunOnOpen.checked = cfg.autoRunOnOpen !== false;
    els.systemPromptInput.value = cfg.systemPrompt || '';
    els.customHeadersInput.value =
      cfg.customHeaders && Object.keys(cfg.customHeaders).length
        ? JSON.stringify(cfg.customHeaders)
        : '';

    if (cfg.hasSensitiveCustomHeaders && Array.isArray(cfg.sensitiveHeaderNames)) {
      els.customHeadersHint.textContent = `敏感请求头（${cfg.sensitiveHeaderNames.join('、')}）已脱敏展示；保持原脱敏值不变且不更换服务地址时，保存将保留原值。`;
    } else {
      els.customHeadersHint.textContent = '如需企业网关鉴权头，可在此填入 JSON；含 Token/Key/Auth 等字段名将自动脱敏保存。';
    }

    state.hasSavedKey = Boolean(cfg.hasApiKey);
    state.savedMaskedKey = cfg.maskedApiKey || '';
    state.savedOrigin = cfg.apiOrigin || parseOrigin(cfg.apiUrl);
    state.clearApiKeyFlag = false;
    els.btnClearKey.classList.toggle('hidden', !state.hasSavedKey);

    previewEndpoint(cfg.apiUrl);
    updateChecklistUi(true);
  }

  async function handleSave() {
    hideAlert();
    let payload;
    try {
      payload = collectFormData();
    } catch (err) {
      showAlert(err.message, 'error');
      return;
    }

    if (!payload.apiUrl) {
      showAlert('请填写 API URL', 'error');
      els.apiUrlInput.focus();
      return;
    }
    if (!payload.model) {
      showAlert('请填写模型名称（Model）', 'error');
      els.modelInput.focus();
      return;
    }

    els.btnSave.disabled = true;
    try {
      const resp = await Util.apiFetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error || `保存失败 (HTTP ${resp.status})`);
      }

      if (state.fromDialog) {
        navigateBackToDialog();
        return;
      }

      els.apiKeyInput.value = '';
      await loadCurrentConfig();
      showAlert('设置已保存！现在可以在 WPS 中直接选中文本体验 InkPulse。', 'success');
    } catch (err) {
      showAlert(err.message || '保存配置失败', 'error');
    } finally {
      els.btnSave.disabled = false;
    }
  }

  function renderModelChips(models) {
    if (!Array.isArray(models) || models.length === 0) {
      els.modelChips.innerHTML = '';
      els.modelChips.classList.add('hidden');
      return;
    }
    els.modelChips.innerHTML = '';
    els.modelChips.classList.remove('hidden');
    for (const modelId of models) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'chip mono';
      chip.textContent = modelId;
      chip.addEventListener('click', () => {
        els.modelInput.value = modelId;
        els.modelInput.focus();
        updateChecklistUi(false);
      });
      els.modelChips.appendChild(chip);
    }
  }

  async function handleFetchModels() {
    hideAlert();
    let payload;
    try {
      payload = collectFormData();
    } catch (err) {
      showAlert(err.message, 'error');
      return;
    }
    if (!payload.apiUrl) {
      showAlert('请先填写 API URL', 'error');
      els.apiUrlInput.focus();
      return;
    }

    els.btnFetchModels.disabled = true;
    els.btnFetchModels.textContent = '拉取中…';
    try {
      const resp = await Util.apiFetch('/api/models', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || `拉取失败 (HTTP ${resp.status})`);
      }
      const list = Array.isArray(data.textModels) && data.textModels.length ? data.textModels : data.models;
      renderModelChips(list);
      showAlert(`拉取成功！共发现 ${list.length} 个可用模型，点击下方标签即可填入。`, 'success');
    } catch (err) {
      showAlert(err.message || '拉取模型列表失败', 'error');
    } finally {
      els.btnFetchModels.disabled = false;
      els.btnFetchModels.textContent = '拉取模型';
    }
  }

  async function handleTest() {
    hideAlert();
    let payload;
    try {
      payload = collectFormData();
    } catch (err) {
      showAlert(err.message, 'error');
      return;
    }

    els.btnTestConn.disabled = true;
    els.testStatus.innerHTML = '<span class="spinner"></span><span>正在测试连通性…</span>';

    try {
      const resp = await Util.apiFetch('/api/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        if (Array.isArray(data.availableModels) && data.availableModels.length > 0) {
          renderModelChips(data.availableModels);
        }
        if (data.authVerified) {
          els.testStatus.textContent = '⚠ 鉴权通过，当前模型受限';
        } else {
          els.testStatus.textContent = '✗ 连接失败';
        }
        showAlert(data.error || `测试失败 (HTTP ${resp.status})`, 'error');
        return;
      }
      state.connectionVerified = true;
      saveOnboardingPrefs();
      updateChecklistUi(false);
      els.testStatus.textContent = `✓ 连接成功 (${data.elapsedMs}ms)`;
      showAlert(
        `连接成功！模型 ${data.model} 在 ${data.elapsedMs}ms 内返回：“${data.reply || 'OK'}”`,
        'success'
      );
    } catch (err) {
      els.testStatus.textContent = '✗ 连接失败';
      showAlert(err.message || '连接测试失败', 'error');
    } finally {
      els.btnTestConn.disabled = false;
    }
  }

  function bindEvents() {
    els.apiUrlInput.addEventListener('input', () => previewEndpoint(els.apiUrlInput.value));
    els.apiKeyInput.addEventListener('input', () => updateChecklistUi(false));
    els.modelInput.addEventListener('input', () => updateChecklistUi(false));
    els.temperatureInput.addEventListener('input', () => {
      els.temperatureVal.textContent = els.temperatureInput.value;
    });

    els.chkStepSystemDone.addEventListener('change', () => {
      state.systemStepDone = els.chkStepSystemDone.checked;
      saveOnboardingPrefs();
      updateChecklistUi(false);
    });

    els.btnToggleKey.addEventListener('click', () => {
      const hidden = els.apiKeyInput.type === 'password';
      els.apiKeyInput.type = hidden ? 'text' : 'password';
      els.btnToggleKey.textContent = hidden ? '隐藏' : '显示';
    });

    els.btnClearKey.addEventListener('click', () => {
      state.clearApiKeyFlag = true;
      els.apiKeyInput.value = '';
      els.btnClearKey.classList.add('hidden');
      updateOriginBindingHint();
      updateChecklistUi(false);
    });

    els.btnFetchModels.addEventListener('click', handleFetchModels);
    els.btnTestConn.addEventListener('click', handleTest);
    els.btnSave.addEventListener('click', handleSave);
    els.btnBackDialog.addEventListener('click', navigateBackToDialog);
    els.btnClose.addEventListener('click', () => {
      if (state.fromDialog) {
        navigateBackToDialog();
      } else {
        Util.closeDialog();
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        els.btnClose.click();
      }
    });
  }

  async function init() {
    bindElements();
    loadOnboardingPrefs();
    renderTemplates();
    bindEvents();

    state.fromDialog = Util.getQueryParam('from') === 'dialog';
    state.returnMode = Util.getQueryParam('mode') || 'polish';
    state.isDemo = Util.getQueryParam('demo') === '1';
    state.quickSessionId = Util.getQueryParam('quick') || '';

    if (state.fromDialog) {
      els.btnBackDialog.classList.remove('hidden');
      els.btnSave.textContent = '保存并返回改写';
    }

    await checkHealth();

    try {
      await loadCurrentConfig();
    } catch (err) {
      showAlert(err.message || '无法连接本地代理服务', 'error');
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})(window);
