(function (global) {
  'use strict';

  const Util = global.WpsAiUtil;
  const Prompts = global.WpsAiPrompts;
  const Diff = global.WpsAiDiff;
  const Bridge = global.WpsAiBridge;

  const STORAGE_KEY_TASK = 'wpsAiRewriter.pendingTask';
  const DEMO_SAMPLE_TEXT =
    '我觉得这个方案整体上来说还是比较可以的，就是时间上面可能稍微有点紧张，然后大家平时手头工作也挺多的，所以建议我们可以把这个交付的时间往后面再推迟差不多一个星期左右，这样质量方面也能够更有保障一些。';

  const state = {
    config: null,
    presets: Prompts.FALLBACK_PRESETS,
    snapshot: null,
    isDemo: false,
    isQuickPopup: false,
    quickSessionId: '',
    hostType: 'wps', // 'wps' | 'wpp' | 'quick' | 'demo'
    activeMode: 'polish',
    activeView: 'diff',
    userPickedView: false,
    revisedText: '',
    isStreaming: false,
    abortController: null,
    lastElapsedMs: 0,
    lastModel: ''
  };

  const els = {};

  function bindElements() {
    els.appTitle = document.getElementById('appTitle');
    els.sourceBadge = document.getElementById('sourceBadge');
    els.presetRow = document.getElementById('presetRow');
    els.customInput = document.getElementById('customInstructionInput');
    els.btnRunCustom = document.getElementById('btnRunCustom');
    els.btnOpenSettings = document.getElementById('btnOpenSettings');
    els.alertBox = document.getElementById('alertBox');
    els.alertMessage = document.getElementById('alertMessage');
    els.btnAlertSettings = document.getElementById('btnAlertSettings');
    els.quickSourceBox = document.getElementById('quickSourceBox');
    els.quickSourceInput = document.getElementById('quickSourceInput');
    els.btnRunSourceText = document.getElementById('btnRunSourceText');
    els.viewTitle = document.getElementById('viewTitle');
    els.diffSummary = document.getElementById('diffSummary');
    els.btnCopyBilingual = document.getElementById('btnCopyBilingual');
    els.btnCopyResult = document.getElementById('btnCopyResult');
    els.viewDiff = document.getElementById('viewDiff');
    els.viewSplit = document.getElementById('viewSplit');
    els.splitOriginal = document.getElementById('splitOriginal');
    els.splitRevisedLabel = document.getElementById('splitRevisedLabel');
    els.splitRevised = document.getElementById('splitRevised');
    els.viewEdit = document.getElementById('viewEdit');
    els.statusText = document.getElementById('statusText');
    els.btnStop = document.getElementById('btnStop');
    els.trackRevisionsWrap = document.getElementById('trackRevisionsWrap');
    els.chkTrackRevisions = document.getElementById('chkTrackRevisions');
    els.btnCancel = document.getElementById('btnCancel');
    els.btnRetry = document.getElementById('btnRetry');
    els.btnInsertBelow = document.getElementById('btnInsertBelow');
    els.btnConfirm = document.getElementById('btnConfirm');
    els.viewTabs = Array.from(document.querySelectorAll('.segmented button'));
  }

  function isCurrentTranslateMode() {
    return Prompts.isTranslateMode(state.activeMode, state.presets);
  }

  function showAlert(message, type = 'error', showSettingsBtn = false) {
    els.alertBox.className = `alert alert-${type}`;
    els.alertMessage.textContent = message;
    els.btnAlertSettings.classList.toggle('hidden', !showSettingsBtn);
  }

  function hideAlert() {
    els.alertBox.className = 'alert hidden';
    els.alertMessage.textContent = '';
    els.btnAlertSettings.classList.add('hidden');
  }

  function setStatus(html, showSpinner = false) {
    els.statusText.innerHTML = showSpinner
      ? `<span class="spinner"></span><span>${Util.escapeHtml(html)}</span>`
      : `<span>${Util.escapeHtml(html)}</span>`;
  }

  function updateHostUiChrome() {
    const isTrans = isCurrentTranslateMode();
    els.appTitle.textContent = isTrans ? 'AI 翻译对照' : 'AI 改写确认';
    els.splitRevisedLabel.textContent = isTrans ? '译文' : '修改后';
    els.btnCopyBilingual.classList.toggle('hidden', !isTrans);

    // Track Revisions only exists in WPS Writer (not PPT or Quick PDF popup)
    const showTrack = state.hostType === 'wps' && !state.isQuickPopup && !state.isDemo;
    els.trackRevisionsWrap.classList.toggle('hidden', !showTrack);

    if (state.isQuickPopup) {
      els.btnInsertBelow.classList.add('hidden');
      els.btnConfirm.textContent = '✓ 复制并关闭 (⌘↵)';
      els.btnConfirm.title = '复制当前结果到剪贴板并关闭浮窗';
    } else {
      els.btnInsertBelow.classList.remove('hidden');
      els.btnInsertBelow.textContent = isTrans ? '双语插入下方' : '插入下方';
      els.btnConfirm.textContent = isTrans ? '✓ 替换为译文 (⌘↵)' : '✓ 确认替换 (⌘↵)';
    }
  }

  function updateActionButtons() {
    const hasSource = Boolean(state.snapshot && state.snapshot.text && state.snapshot.text.trim());
    const hasResult = Boolean(state.revisedText && state.revisedText.trim());
    els.btnStop.classList.toggle('hidden', !state.isStreaming);
    els.btnRetry.disabled = state.isStreaming || !hasSource;
    els.btnConfirm.disabled = state.isStreaming || !hasResult;
    els.btnInsertBelow.disabled = state.isStreaming || !hasResult;
    els.btnCopyResult.disabled = !hasResult;
    els.btnCopyBilingual.disabled = !hasResult || !hasSource;
  }

  function renderPresets() {
    els.presetRow.innerHTML = '';
    const rewritePresets = state.presets.filter((p) => p.category !== 'translate');
    const translatePresets = state.presets.filter((p) => p.category === 'translate');

    const appendPill = (preset, isTrans) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `preset-pill${isTrans ? ' translate-pill' : ''}${state.activeMode === preset.id ? ' active' : ''}`;
      btn.textContent = preset.name;
      btn.dataset.mode = preset.id;
      btn.addEventListener('click', () => {
        state.activeMode = preset.id;
        els.customInput.value = '';
        renderPresets();
        updateHostUiChrome();
        if (!state.userPickedView) {
          switchView(isTrans ? 'split' : 'diff', false);
        }
        runRewrite(preset.instruction);
      });
      els.presetRow.appendChild(btn);
    };

    for (const preset of rewritePresets) {
      appendPill(preset, false);
    }
    if (rewritePresets.length && translatePresets.length) {
      const sep = document.createElement('span');
      sep.className = 'preset-divider';
      els.presetRow.appendChild(sep);
    }
    for (const preset of translatePresets) {
      appendPill(preset, true);
    }
  }

  function switchView(view, isUserAction = true) {
    if (isUserAction) state.userPickedView = true;
    state.activeView = view;
    for (const tab of els.viewTabs) {
      tab.classList.toggle('active', tab.dataset.view === view);
    }
    els.viewDiff.classList.toggle('hidden', view !== 'diff');
    els.viewSplit.classList.toggle('hidden', view !== 'split');
    els.viewEdit.classList.toggle('hidden', view !== 'edit');

    const isTrans = isCurrentTranslateMode();
    if (view === 'diff') {
      els.viewTitle.textContent = '差异对比（红色删除 / 绿色新增）';
    } else if (view === 'split') {
      els.viewTitle.textContent = isTrans ? '原文与译文左右对照' : '原文与修改后左右对照';
    } else {
      els.viewTitle.textContent = state.isQuickPopup
        ? '直接微调结果（完成后按 ⌘+Enter 复制并关闭）'
        : '直接微调结果（修改后点击确认按钮即写回文档）';
      els.viewEdit.value = state.revisedText;
      els.viewEdit.focus();
    }
    renderComparison();
  }

  function renderComparison() {
    const original = state.snapshot ? state.snapshot.text : '';
    const revised = state.revisedText || '';

    els.splitOriginal.textContent = original;
    els.splitRevised.textContent = revised || (state.isStreaming ? '正在生成…' : '');
    if (state.activeView !== 'edit') {
      els.viewEdit.value = revised;
    }

    if (!revised) {
      els.diffSummary.innerHTML = '';
      if (state.isStreaming) {
        els.viewDiff.innerHTML =
          '<div class="empty-placeholder">大模型正在流式输出中…<span class="stream-cursor"></span></div>';
      } else {
        els.viewDiff.innerHTML =
          '<div class="empty-placeholder">请选择上方改写或翻译模式，或输入自定义要求后按回车生成。</div>';
      }
      return;
    }

    const isTrans = isCurrentTranslateMode();
    if (isTrans) {
      els.diffSummary.innerHTML = `<span>原文 ${original.length} 字 → 译文 ${revised.length} 字符</span>`;
    } else {
      const ops = Diff.computeDiff(original, revised);
      const summary = Diff.summarizeDiff(ops);
      if (summary.changed) {
        els.diffSummary.innerHTML = `<span class="stat-del">-${summary.removed}字</span> <span class="stat-add">+${summary.added}字</span>`;
      } else {
        els.diffSummary.innerHTML = '<span>与原文一致</span>';
      }
    }

    const ops = Diff.computeDiff(original, revised);
    const htmlParts = ops.map((op) => {
      const safe = Util.escapeHtml(op.text);
      if (op.type === 'delete') return `<del class="diff-del">${safe}</del>`;
      if (op.type === 'insert') return `<ins class="diff-ins">${safe}</ins>`;
      return `<span>${safe}</span>`;
    });

    if (state.isStreaming) {
      htmlParts.push('<span class="stream-cursor"></span>');
    }

    els.viewDiff.innerHTML = htmlParts.join('');
    if (state.isStreaming) {
      els.viewDiff.scrollTop = els.viewDiff.scrollHeight;
      els.splitRevised.scrollTop = els.splitRevised.scrollHeight;
    }
  }

  async function copyTextToClipboard(text, closeAfter) {
    // Prefer native Swift WKWebView messageHandler when running inside macOS floating popup
    try {
      if (global.webkit && global.webkit.messageHandlers && global.webkit.messageHandlers.wpsAiPopup) {
        global.webkit.messageHandlers.wpsAiPopup.postMessage({
          action: closeAfter ? 'copyAndClose' : 'copy',
          text
        });
        return true;
      }
    } catch (_) {
      // fallback to browser Clipboard API
    }

    try {
      await navigator.clipboard.writeText(text);
      if (closeAfter) Util.closeDialog();
      return true;
    } catch (_) {
      // Legacy fallback for restricted webviews
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(ta);
        if (ok && closeAfter) Util.closeDialog();
        return ok;
      } catch (__) {
        return false;
      }
    }
  }

  async function loadConfig() {
    const resp = await fetch(`${Util.getApiBase()}/api/config`, { cache: 'no-store' });
    if (!resp.ok) {
      throw new Error(`无法连接本地服务（HTTP ${resp.status}）`);
    }
    const cfg = await resp.json();
    state.config = cfg;
    state.presets = Array.isArray(cfg.presets) && cfg.presets.length ? cfg.presets : Prompts.FALLBACK_PRESETS;
    els.chkTrackRevisions.checked = Boolean(cfg.useTrackRevisions);
    renderPresets();
    return cfg;
  }

  function updateSourceBadge() {
    const len = state.snapshot && state.snapshot.text ? state.snapshot.text.length : 0;
    if (state.isQuickPopup) {
      const label = (state.snapshot && state.snapshot.sourceApp) || '全局划词 / PDF';
      els.sourceBadge.textContent = len > 0 ? `${label} · ${len} 字` : `${label} · 等待输入`;
      els.sourceBadge.className = 'badge badge-info';
      return;
    }
    if (state.isDemo) {
      els.sourceBadge.textContent = `浏览器演示模式 · ${len} 字`;
      els.sourceBadge.className = 'badge badge-warn';
      return;
    }
    const st = state.snapshot ? state.snapshot.sourceType : '';
    if (st === 'ppt_text') {
      els.sourceBadge.textContent = `PPT 选中文本 · ${len} 字`;
    } else if (st === 'ppt_shape') {
      els.sourceBadge.textContent = `PPT 文本框 · ${len} 字`;
    } else if (st === 'ppt_table_cell') {
      els.sourceBadge.textContent = `PPT 表格单元格 · ${len} 字`;
    } else if (st === 'paragraph') {
      els.sourceBadge.textContent = `当前段落 · ${len} 字`;
    } else {
      els.sourceBadge.textContent = `已选文本 · ${len} 字`;
    }
    els.sourceBadge.className = 'badge badge-info';
  }

  async function loadSnapshot() {
    const quickId = Util.getQueryParam('quick');
    const isDemoParam = Util.getQueryParam('demo') === '1';

    // 1. macOS Global Quick Popup / WPS PDF session
    if (quickId) {
      state.isQuickPopup = true;
      state.quickSessionId = quickId;
      state.hostType = 'quick';
      try {
        const resp = await fetch(`${Util.getApiBase()}/api/quick-session/${encodeURIComponent(quickId)}`, {
          cache: 'no-store'
        });
        const data = await resp.json();
        if (resp.ok && data.ok) {
          state.snapshot = {
            ok: true,
            hostType: 'quick',
            sourceType: 'quick',
            sourceApp: data.sourceApp || '全局划词',
            text: String(data.text || '').trim(),
            contextBefore: '',
            contextAfter: ''
          };
          if (!Util.getQueryParam('mode') && data.mode) {
            state.activeMode = data.mode;
          }
        }
      } catch (_) {
        // fallback to manual paste box
      }

      if (!state.snapshot) {
        state.snapshot = {
          ok: true,
          hostType: 'quick',
          sourceType: 'quick',
          sourceApp: '全局划词',
          text: '',
          contextBefore: '',
          contextAfter: ''
        };
      }

      if (!state.snapshot.text) {
        els.quickSourceBox.classList.remove('hidden');
        els.quickSourceInput.focus();
      }

      updateSourceBadge();
      updateHostUiChrome();
      renderComparison();
      return;
    }

    // 2. WPS Writer / WPS Presentation captured selection
    const pendingTask = Util.storageGetJson(STORAGE_KEY_TASK);
    if (pendingTask && pendingTask.snapshot && pendingTask.snapshot.text && !isDemoParam) {
      state.snapshot = pendingTask.snapshot;
      state.hostType = pendingTask.snapshot.hostType || Util.getHostType();
      state.isDemo = !Util.isWpsEnv();
    } else if (Util.isWpsEnv()) {
      const fresh = Bridge.captureSelection();
      if (fresh.ok) {
        state.snapshot = fresh;
        state.hostType = fresh.hostType || Util.getHostType();
        state.isDemo = false;
      }
    }

    // 3. Standalone browser preview fallback
    if (!state.snapshot) {
      state.isDemo = true;
      state.hostType = 'demo';
      state.snapshot = {
        ok: true,
        hostType: 'demo',
        sourceType: 'demo',
        start: 0,
        end: DEMO_SAMPLE_TEXT.length,
        text: DEMO_SAMPLE_TEXT,
        contextBefore: '',
        contextAfter: ''
      };
    }

    updateSourceBadge();
    updateHostUiChrome();
    renderComparison();
  }

  function stopStreaming() {
    if (state.abortController) {
      state.abortController.abort();
      state.abortController = null;
    }
    state.isStreaming = false;
    updateActionButtons();
    renderComparison();
    setStatus(state.revisedText ? '已手动停止，可使用当前已生成内容' : '已取消生成');
  }

  function getCurrentInstruction() {
    const custom = els.customInput.value.trim();
    if (custom) return custom;
    const preset = Prompts.findPreset(state.presets, state.activeMode);
    return preset ? preset.instruction : '请润色以下文本，使其更自然流畅，保留原意。';
  }

  async function runRewrite(explicitInstruction) {
    if (!state.snapshot || !state.snapshot.text || !state.snapshot.text.trim()) {
      if (state.isQuickPopup) {
        els.quickSourceBox.classList.remove('hidden');
        els.quickSourceInput.focus();
        setStatus('请先粘贴或输入待处理文本');
      }
      return;
    }

    if (state.abortController) {
      state.abortController.abort();
    }

    hideAlert();

    if (!state.config || !state.config.apiUrl || !state.config.model) {
      showAlert('请先配置自定义大模型 API URL、API Key 与模型名称。', 'error', true);
      setStatus('未完成模型配置');
      return;
    }

    const instruction = (explicitInstruction || getCurrentInstruction()).trim();
    state.revisedText = '';
    state.isStreaming = true;
    state.abortController = new AbortController();
    updateActionButtons();
    renderComparison();
    const verb = isCurrentTranslateMode() ? '翻译' : '改写';
    setStatus(`正在调用 ${state.config.model} ${verb}…`, true);

    try {
      const resp = await fetch(`${Util.getApiBase()}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: state.snapshot.text,
          instruction,
          contextBefore: state.snapshot.contextBefore || '',
          contextAfter: state.snapshot.contextAfter || ''
        }),
        signal: state.abortController.signal
      });

      if (!resp.ok) {
        let msg = `请求失败 (HTTP ${resp.status})`;
        try {
          const errJson = await resp.json();
          if (errJson && errJson.error) msg = errJson.error;
        } catch (_) {
          // ignore
        }
        throw new Error(msg);
      }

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

          if (currentEvent === 'meta' && data.model) {
            state.lastModel = data.model;
          } else if (currentEvent === 'thinking') {
            setStatus(`模型 ${state.lastModel || state.config.model} 正在深度思考中…`, true);
          } else if (currentEvent === 'delta' && data.content) {
            state.revisedText += data.content;
            renderComparison();
          } else if (currentEvent === 'done') {
            if (data.content && !state.revisedText) {
              state.revisedText = data.content;
            }
            state.lastElapsedMs = data.elapsedMs || 0;
            state.lastModel = data.model || state.config.model;
          } else if (currentEvent === 'error') {
            throw new Error(data.message || '模型返回错误');
          }
        }
      }

      state.isStreaming = false;
      state.abortController = null;
      updateActionButtons();
      renderComparison();

      const sec = state.lastElapsedMs ? `${(state.lastElapsedMs / 1000).toFixed(1)}s` : '完成';
      const shortcutHint = state.isQuickPopup ? '按 ⌘+Enter 复制并关闭' : '按 ⌘+Enter 确认写回';
      setStatus(`${state.lastModel || state.config.model} · ${sec} · ${shortcutHint}`);
    } catch (err) {
      if (err && err.name === 'AbortError') {
        return;
      }
      state.isStreaming = false;
      state.abortController = null;
      updateActionButtons();
      renderComparison();
      const msg = err && err.message ? err.message : String(err);
      const needsSettings = /401|403|404|API|URL|Key|Model|模型|无法连接/i.test(msg);
      showAlert(msg, 'error', needsSettings);
      setStatus('生成失败');
    }
  }

  async function handleConfirmAction() {
    const finalText = state.activeView === 'edit' ? els.viewEdit.value : state.revisedText;
    if (!finalText || !finalText.trim()) return;

    if (state.isQuickPopup) {
      const ok = await copyTextToClipboard(finalText, true);
      if (!ok) {
        showAlert('未能自动写入剪贴板，请切换「直接编辑」视图手动复制。', 'info');
      }
      return;
    }

    if (state.isDemo) {
      state.snapshot.text = finalText;
      renderComparison();
      showAlert('演示模式：已在预览中模拟原地替换。在 WPS 文字或 PPT 中点击此按钮会直接写回。', 'success');
      return;
    }

    const res = Bridge.applyReplacement(state.snapshot, finalText, {
      useTrackRevisions: state.hostType === 'wps' && els.chkTrackRevisions.checked
    });

    if (!res.ok) {
      showAlert(res.message || '写入 WPS 文档失败', 'error');
      return;
    }

    Util.closeDialog();
  }

  function handleInsertBelow() {
    const finalText = state.activeView === 'edit' ? els.viewEdit.value : state.revisedText;
    if (!finalText || !finalText.trim()) return;

    if (state.isDemo) {
      showAlert('演示模式：在 WPS 文字或 PPT 中点击此按钮会保留原文，把结果插在下方（非常适合双语对照）。', 'info');
      return;
    }

    const res = Bridge.insertBelow(state.snapshot, finalText);
    if (!res.ok) {
      showAlert(res.message || '插入到下方失败', 'error');
      return;
    }

    Util.closeDialog();
  }

  function openSettings() {
    const mode = encodeURIComponent(state.activeMode || 'polish');
    const demo = state.isDemo ? '&demo=1' : '';
    const quick = state.quickSessionId ? `&quick=${encodeURIComponent(state.quickSessionId)}` : '';
    global.location.href = `settings.html?from=dialog&mode=${mode}${demo}${quick}`;
  }

  async function persistTrackRevisionsPref() {
    try {
      await fetch(`${Util.getApiBase()}/api/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ useTrackRevisions: els.chkTrackRevisions.checked })
      });
    } catch (_) {
      // non-critical
    }
  }

  function bindEvents() {
    for (const tab of els.viewTabs) {
      tab.addEventListener('click', () => switchView(tab.dataset.view, true));
    }

    els.viewEdit.addEventListener('input', () => {
      state.revisedText = els.viewEdit.value;
      updateActionButtons();
    });

    els.btnRunSourceText.addEventListener('click', () => {
      const txt = els.quickSourceInput.value.trim();
      if (!txt) {
        els.quickSourceInput.focus();
        return;
      }
      state.snapshot.text = txt;
      els.quickSourceBox.classList.add('hidden');
      updateSourceBadge();
      updateActionButtons();
      renderComparison();
      runRewrite();
    });

    els.btnRunCustom.addEventListener('click', () => {
      const instruction = els.customInput.value.trim();
      if (!instruction) {
        els.customInput.focus();
        return;
      }
      state.activeMode = 'custom';
      renderPresets();
      updateHostUiChrome();
      runRewrite(instruction);
    });

    els.customInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        els.btnRunCustom.click();
      }
    });

    els.btnOpenSettings.addEventListener('click', openSettings);
    els.btnAlertSettings.addEventListener('click', openSettings);
    els.btnStop.addEventListener('click', stopStreaming);
    els.btnRetry.addEventListener('click', () => runRewrite());
    els.btnConfirm.addEventListener('click', handleConfirmAction);
    els.btnInsertBelow.addEventListener('click', handleInsertBelow);
    els.btnCancel.addEventListener('click', () => {
      if (state.abortController) state.abortController.abort();
      Util.closeDialog();
    });
    els.chkTrackRevisions.addEventListener('change', persistTrackRevisionsPref);

    els.btnCopyResult.addEventListener('click', async () => {
      const text = state.activeView === 'edit' ? els.viewEdit.value : state.revisedText;
      if (!text) return;
      const ok = await copyTextToClipboard(text, false);
      if (ok) {
        els.btnCopyResult.textContent = '已复制';
        setTimeout(() => {
          els.btnCopyResult.textContent = '复制结果';
        }, 1400);
      } else {
        showAlert('当前环境不支持一键复制，可切换至「直接编辑」视图复制。', 'info');
      }
    });

    els.btnCopyBilingual.addEventListener('click', async () => {
      const orig = state.snapshot ? state.snapshot.text : '';
      const rev = state.activeView === 'edit' ? els.viewEdit.value : state.revisedText;
      if (!orig || !rev) return;
      const ok = await copyTextToClipboard(`${orig}\n\n${rev}`, false);
      if (ok) {
        els.btnCopyBilingual.textContent = '已复制双语';
        setTimeout(() => {
          els.btnCopyBilingual.textContent = '复制双语';
        }, 1400);
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        els.btnCancel.click();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        if (!els.btnConfirm.disabled) {
          e.preventDefault();
          handleConfirmAction();
        }
      }
    });
  }

  async function init() {
    bindElements();
    bindEvents();

    const modeParam = Util.getQueryParam('mode') || 'polish';
    const autoParam = Util.getQueryParam('auto');
    state.activeMode = modeParam;

    await loadSnapshot();
    renderPresets();
    updateHostUiChrome();
    switchView(isCurrentTranslateMode() ? 'split' : 'diff', false);
    updateActionButtons();

    try {
      await loadConfig();
    } catch (err) {
      showAlert(err.message || '无法连接本地代理服务，请确认服务已启动', 'error');
      setStatus('本地服务未连接');
      return;
    }

    if (!state.config.apiUrl || !state.config.model) {
      showAlert('首次使用请先配置你的大模型 API URL、API Key 和模型名称。', 'info', true);
      setStatus('等待配置模型');
      return;
    }

    if (!state.config.hasApiKey && !/127\.0\.0\.1|localhost/i.test(state.config.apiUrl)) {
      showAlert('检测到尚未填写 API Key，请点击右上角「设置」填写后再开始。', 'info', true);
      setStatus('请先填写 API Key');
      return;
    }

    if (state.isQuickPopup && (!state.snapshot || !state.snapshot.text)) {
      setStatus('请粘贴待翻译/改写的文本后点击「开始处理」');
      return;
    }

    if (modeParam === 'custom' || autoParam === '0') {
      els.customInput.focus();
      setStatus('请输入修改/翻译要求并按回车，或点击上方快捷标签');
    } else if (state.config.autoRunOnOpen !== false) {
      runRewrite();
    } else {
      setStatus('请选择改写或翻译模式开始生成');
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})(window);
