(function (global) {
  'use strict';

  const Util = global.WpsAiUtil;
  const Prompts = global.WpsAiPrompts;
  const Diff = global.WpsAiDiff;
  const Bridge = global.WpsAiBridge;

  const STORAGE_KEY_TASK = 'wpsAiRewriter.pendingTask';
  const STREAM_RENDER_INTERVAL_MS = 80;
  const DEMO_SAMPLE_TEXT =
    '我觉得这个方案整体上来说还是比较可以的，就是时间上面可能稍微有点紧张，然后大家平时手头工作也挺多的，所以建议我们可以把这个交付的时间往后面再推迟差不多一个星期左右，这样质量方面也能够更有保障一些。';

  const state = {
    config: null,
    presets: Prompts.FALLBACK_PRESETS,
    snapshot: null,
    isDemo: false,
    isQuickPopup: false,
    quickSessionId: '',
    needsSourceConfirm: false,
    hostType: 'wps', // 'wps' | 'wpp' | 'quick' | 'demo'
    activeMode: 'polish',
    activeView: 'diff',
    userPickedView: false,
    revisedText: '',
    isStreaming: false,
    isIncomplete: false,
    incompleteAccepted: false,
    incompleteReason: '',
    lastInstruction: '',
    abortController: null,
    lastElapsedMs: 0,
    lastModel: '',
    diffCache: { original: null, revised: null, ops: null, summary: null, granularity: 'token' },
    renderTimer: null,
    lastRenderAt: 0
  };

  const els = {};

  function bindElements() {
    els.appTitle = document.getElementById('appTitle');
    els.sourceBadge = document.getElementById('sourceBadge');
    els.modelBadge = document.getElementById('modelBadge');
    els.presetRow = document.getElementById('presetRow');
    els.customInput = document.getElementById('customInstructionInput');
    els.btnRunCustom = document.getElementById('btnRunCustom');
    els.btnOpenSettings = document.getElementById('btnOpenSettings');
    els.alertBox = document.getElementById('alertBox');
    els.alertMessage = document.getElementById('alertMessage');
    els.btnAlertContinue = document.getElementById('btnAlertContinue');
    els.btnAlertAccept = document.getElementById('btnAlertAccept');
    els.btnAlertSettings = document.getElementById('btnAlertSettings');
    els.quickSourceBox = document.getElementById('quickSourceBox');
    els.quickSourceLabel = document.getElementById('quickSourceLabel');
    els.quickSourceInput = document.getElementById('quickSourceInput');
    els.btnClearSourceText = document.getElementById('btnClearSourceText');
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
    els.btnContinue = document.getElementById('btnContinue');
    els.btnRetry = document.getElementById('btnRetry');
    els.btnInsertBelow = document.getElementById('btnInsertBelow');
    els.btnConfirm = document.getElementById('btnConfirm');
    els.viewTabs = Array.from(document.querySelectorAll('.segmented button'));
  }

  function isCurrentTranslateMode() {
    return Prompts.isTranslateMode(state.activeMode, state.presets);
  }

  function showAlert(message, type = 'error', options = {}) {
    const opts = typeof options === 'boolean' ? { showSettings: options } : options || {};
    els.alertBox.className = `alert alert-${type}`;
    els.alertMessage.textContent = message;
    els.btnAlertSettings.classList.toggle('hidden', !opts.showSettings);
    els.btnAlertContinue.classList.toggle('hidden', !opts.showContinue);
    els.btnAlertAccept.classList.toggle('hidden', !opts.showAccept);
  }

  function hideAlert() {
    els.alertBox.className = 'alert hidden';
    els.alertMessage.textContent = '';
    els.btnAlertSettings.classList.add('hidden');
    els.btnAlertContinue.classList.add('hidden');
    els.btnAlertAccept.classList.add('hidden');
  }

  function setStatus(html, showSpinner = false) {
    els.statusText.innerHTML = showSpinner
      ? `<span class="spinner"></span><span>${Util.escapeHtml(html)}</span>`
      : `<span>${Util.escapeHtml(html)}</span>`;
  }

  function getActiveModelName() {
    return state.lastModel || (state.config && state.config.model) || '';
  }

  function updateModelBadge() {
    const model = getActiveModelName();
    if (!model) {
      els.modelBadge.classList.add('hidden');
      els.modelBadge.textContent = '';
      return;
    }
    els.modelBadge.textContent = model;
    els.modelBadge.title = `当前模型：${model}`;
    els.modelBadge.classList.remove('hidden');
  }

  function getSourceLabelText() {
    if (state.isQuickPopup) {
      return (state.snapshot && state.snapshot.sourceApp) || '全局划词 / PDF';
    }
    if (state.isDemo) return '浏览器演示样例';
    const st = state.snapshot ? state.snapshot.sourceType : '';
    if (st === 'ppt_text') return 'PPT 选中文本';
    if (st === 'ppt_shape') return 'PPT 文本框';
    if (st === 'ppt_table_cell') return 'PPT 表格单元格';
    if (st === 'paragraph') return 'WPS 当前段落';
    return 'WPS 已选文本';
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
    const blockedByIncomplete = state.isIncomplete && !state.incompleteAccepted;

    els.btnStop.classList.toggle('hidden', !state.isStreaming);
    els.btnContinue.classList.toggle('hidden', !state.isIncomplete || state.isStreaming || !hasResult);
    els.btnContinue.disabled = state.isStreaming || !hasResult;
    els.btnRetry.disabled = state.isStreaming || !hasSource;
    els.btnConfirm.disabled = state.isStreaming || !hasResult || blockedByIncomplete;
    els.btnInsertBelow.disabled = state.isStreaming || !hasResult || blockedByIncomplete;
    els.btnCopyResult.disabled = !hasResult;
    els.btnCopyBilingual.disabled = !hasResult || !hasSource;

    if (blockedByIncomplete) {
      els.btnConfirm.title = '当前输出不完整，请先点击「继续生成」「重新生成」或「仍要使用」';
    } else if (!state.isQuickPopup) {
      els.btnConfirm.title = '确认写回原文档 (⌘+Enter)';
    }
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
        if (state.needsSourceConfirm && els.quickSourceInput.value.trim()) {
          state.snapshot.text = els.quickSourceInput.value.trim();
          state.needsSourceConfirm = false;
          els.quickSourceBox.classList.add('hidden');
          updateSourceBadge();
        }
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
    renderComparison(true);
  }

  function getCachedDiff(original, revised) {
    const cache = state.diffCache;
    if (cache.original === original && cache.revised === revised && cache.ops) {
      return cache;
    }
    const meta =
      typeof Diff.computeDiffWithMeta === 'function'
        ? Diff.computeDiffWithMeta(original, revised)
        : { ops: Diff.computeDiff(original, revised), granularity: 'token', degraded: false };
    const summary = Diff.summarizeDiff(meta.ops);
    state.diffCache = {
      original,
      revised,
      ops: meta.ops,
      summary,
      granularity: meta.granularity || 'token'
    };
    return state.diffCache;
  }

  function buildPreGenPreviewHtml(original) {
    const sourceLabel = getSourceLabelText();
    const modelName = getActiveModelName() || '尚未配置模型';
    const docName = state.snapshot && state.snapshot.docName ? ` · ${state.snapshot.docName}` : '';
    const hintText = state.needsSourceConfirm
      ? '请先在上方确认剪贴板内容无误后，再点击「确认并开始处理」或上方模式标签。'
      : '请选择上方改写或翻译模式，或输入自定义要求后按回车开始生成。';

    return (
      '<div class="source-preview-wrap">' +
      '<div class="source-preview-meta">' +
      `<span>已捕获原文 · ${Util.escapeHtml(sourceLabel)}${Util.escapeHtml(docName)}（${original.length} 字）</span>` +
      `<span class="mono">模型：${Util.escapeHtml(modelName)}</span>` +
      '</div>' +
      `<div class="source-preview-text">${Util.escapeHtml(original)}</div>` +
      `<div class="source-preview-hint">${Util.escapeHtml(hintText)}</div>` +
      '</div>'
    );
  }

  function cancelScheduledRender() {
    if (state.renderTimer) {
      clearTimeout(state.renderTimer);
      state.renderTimer = null;
    }
  }

  function scheduleRenderComparison() {
    const now = Date.now();
    const elapsed = now - state.lastRenderAt;
    if (elapsed >= STREAM_RENDER_INTERVAL_MS && !state.renderTimer) {
      renderComparison(false);
      return;
    }
    if (state.renderTimer) return;
    state.renderTimer = setTimeout(() => {
      state.renderTimer = null;
      renderComparison(false);
    }, Math.max(16, STREAM_RENDER_INTERVAL_MS - elapsed));
  }

  function renderComparison(forceImmediate = false) {
    if (forceImmediate) {
      cancelScheduledRender();
    }
    state.lastRenderAt = Date.now();

    const original = state.snapshot ? state.snapshot.text : '';
    const revised = state.revisedText || '';
    const view = state.activeView;

    // 1. Split View — zero Diff computation needed
    if (view === 'split') {
      els.splitOriginal.textContent = original || '（等待输入原文）';
      els.splitRevised.textContent = revised || (state.isStreaming ? '正在流式生成…' : '等待生成结果…');
      if (!revised) {
        els.diffSummary.innerHTML = original ? `<span>已捕获原文 ${original.length} 字</span>` : '';
      } else {
        els.diffSummary.innerHTML = `<span>原文 ${original.length} 字 → 结果 ${revised.length} 字符</span>`;
      }
      if (state.isStreaming) {
        els.splitRevised.scrollTop = els.splitRevised.scrollHeight;
      }
      return;
    }

    // 2. Edit View — zero Diff computation needed
    if (view === 'edit') {
      if (document.activeElement !== els.viewEdit || state.isStreaming) {
        els.viewEdit.value = revised;
      }
      els.diffSummary.innerHTML = revised
        ? `<span>当前编辑 ${revised.length} 字符</span>`
        : original
        ? `<span>已捕获原文 ${original.length} 字</span>`
        : '';
      return;
    }

    // 3. Diff View — pre-generation / empty state shows captured source text directly
    if (!revised) {
      els.diffSummary.innerHTML = original ? `<span>已捕获原文 ${original.length} 字</span>` : '';
      if (state.isStreaming) {
        els.viewDiff.innerHTML =
          '<div class="empty-placeholder">大模型正在流式输出中…<span class="stream-cursor"></span></div>';
      } else if (original) {
        els.viewDiff.innerHTML = buildPreGenPreviewHtml(original);
      } else {
        els.viewDiff.innerHTML =
          '<div class="empty-placeholder">请粘贴或选中需要处理的文本，然后选择上方改写或翻译模式。</div>';
      }
      return;
    }

    // Compute Diff AT MOST ONCE (and reuse cached ops/summary)
    const { ops, summary, granularity } = getCachedDiff(original, revised);
    const isTrans = isCurrentTranslateMode();
    if (isTrans) {
      els.diffSummary.innerHTML = `<span>原文 ${original.length} 字 → 译文 ${revised.length} 字符</span>`;
    } else if (summary.changed) {
      const modeTag =
        granularity === 'linear' ? ' <span>(长文快速对比)</span>' : granularity === 'line' ? ' <span>(按行对比)</span>' : '';
      els.diffSummary.innerHTML = `<span class="stat-del">-${summary.removed}字</span> <span class="stat-add">+${summary.added}字</span>${modeTag}`;
    } else {
      els.diffSummary.innerHTML = '<span>与原文一致</span>';
    }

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
    const resp = await Util.apiFetch('/api/config', { cache: 'no-store' });
    if (!resp.ok) {
      let msg = `无法连接本地服务（HTTP ${resp.status}）`;
      try {
        const err = await resp.json();
        if (err && err.error) msg = err.error;
      } catch (_) {
        // ignore
      }
      throw new Error(msg);
    }
    const cfg = await resp.json();
    state.config = cfg;
    state.presets = Array.isArray(cfg.presets) && cfg.presets.length ? cfg.presets : Prompts.FALLBACK_PRESETS;
    els.chkTrackRevisions.checked = Boolean(cfg.useTrackRevisions);
    renderPresets();
    updateModelBadge();
    renderComparison(true);
    return cfg;
  }

  function updateSourceBadge() {
    const len = state.snapshot && state.snapshot.text ? state.snapshot.text.length : 0;
    if (state.isQuickPopup) {
      const label = (state.snapshot && state.snapshot.sourceApp) || '全局划词 / PDF';
      if (state.needsSourceConfirm) {
        els.sourceBadge.textContent = `${label} · 待确认剪贴板`;
        els.sourceBadge.className = 'badge badge-warn';
        return;
      }
      els.sourceBadge.textContent = len > 0 ? `${label} · ${len} 字` : `${label} · 等待输入`;
      els.sourceBadge.className = 'badge badge-info';
      return;
    }
    if (state.isDemo) {
      els.sourceBadge.textContent = `浏览器演示模式 · ${len} 字`;
      els.sourceBadge.className = 'badge badge-warn';
      return;
    }
    els.sourceBadge.textContent = `${getSourceLabelText()} · ${len} 字`;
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
        const resp = await Util.apiFetch(`/api/quick-session/${encodeURIComponent(quickId)}`, {
          cache: 'no-store'
        });
        const data = await resp.json();
        if (resp.ok && data.ok) {
          state.snapshot = {
            ok: true,
            hostType: 'quick',
            sourceType: 'quick',
            sourceApp: data.sourceApp || '全局划词',
            captureStatus: data.captureStatus || 'captured',
            text: String(data.text || '').trim(),
            contextBefore: '',
            contextAfter: ''
          };
          state.needsSourceConfirm = Boolean(
            data.needsConfirm ||
              data.captureStatus === 'clipboard_unchanged' ||
              data.captureStatus === 'accessibility_denied'
          );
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
          captureStatus: 'manual',
          text: '',
          contextBefore: '',
          contextAfter: ''
        };
        state.needsSourceConfirm = true;
      }

      if (state.needsSourceConfirm || !state.snapshot.text) {
        els.quickSourceInput.value = state.snapshot.text || '';
        if (state.snapshot.captureStatus === 'accessibility_denied') {
          els.quickSourceLabel.textContent = state.snapshot.text
            ? '未获「辅助功能」权限，无法自动复制 PDF 选区（可先按 ⌘+C 再按快捷键，或在系统设置→辅助功能授权）。下方为剪贴板已有内容，确认后再处理：'
            : '未获「辅助功能」权限：请先按 ⌘+C 复制文字，再按 ⌘+V 粘贴到下方：';
        } else {
          els.quickSourceLabel.textContent = state.snapshot.text
            ? '未检测到新选区（可能未划词或未开启辅助功能），以下是剪贴板已有内容，确认后再发送：'
            : '粘贴或输入待处理文本（如从 WPS PDF 复制的段落）：';
        }
        els.quickSourceBox.classList.remove('hidden');
        els.quickSourceInput.focus();
      }

      updateSourceBadge();
      updateHostUiChrome();
      renderComparison(true);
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
    renderComparison(true);
  }

  function stopStreaming() {
    if (state.abortController) {
      state.abortController.abort();
      state.abortController = null;
    }
    state.isStreaming = false;
    if (state.revisedText.trim()) {
      state.isIncomplete = true;
      state.incompleteAccepted = false;
      state.incompleteReason = 'manual_stop';
      showAlert('你已手动中止生成，当前结果可能不完整。可点击「继续生成」补全或「仍要使用」。', 'warn', {
        showContinue: true,
        showAccept: true
      });
    }
    updateActionButtons();
    renderComparison(true);
    setStatus(state.revisedText ? '已手动停止（结果不完整）' : '已取消生成');
  }

  function getCurrentInstruction() {
    const custom = els.customInput.value.trim();
    if (custom) return custom;
    const preset = Prompts.findPreset(state.presets, state.activeMode);
    return preset ? preset.instruction : '请润色以下文本，使其更自然流畅，保留原意。';
  }

  async function runRewrite(explicitInstruction, options = {}) {
    const isContinue = Boolean(options && options.continueFrom);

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
      showAlert('请先配置自定义大模型 API URL、API Key 与模型名称。', 'error', { showSettings: true });
      setStatus('未完成模型配置');
      return;
    }

    const instruction = (explicitInstruction || (isContinue ? state.lastInstruction : '') || getCurrentInstruction()).trim();
    state.lastInstruction = instruction;
    if (!isContinue) {
      state.revisedText = '';
    }
    state.isIncomplete = false;
    state.incompleteAccepted = false;
    state.incompleteReason = '';
    state.isStreaming = true;
    state.abortController = new AbortController();
    updateActionButtons();
    renderComparison(true);

    const verb = isContinue ? '继续生成' : isCurrentTranslateMode() ? '翻译' : '改写';
    setStatus(`正在调用 ${state.config.model} ${verb}…`, true);

    try {
      const reqBody = {
        text: state.snapshot.text,
        instruction,
        contextBefore: state.snapshot.contextBefore || '',
        contextAfter: state.snapshot.contextAfter || ''
      };
      if (isContinue) {
        reqBody.continueFrom = options.continueFrom;
      }

      const resp = await Util.apiFetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(reqBody),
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
      let sawDoneEvent = false;
      let sawIncompleteEvent = false;
      let incompleteNotice = '';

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
            updateModelBadge();
          } else if (currentEvent === 'thinking') {
            setStatus(`模型 ${state.lastModel || state.config.model} 正在深度思考中…`, true);
          } else if (currentEvent === 'delta' && data.content) {
            state.revisedText += data.content;
            scheduleRenderComparison();
          } else if (currentEvent === 'done') {
            sawDoneEvent = true;
            if (data.content && !state.revisedText) {
              state.revisedText = data.content;
            }
            state.lastElapsedMs = data.elapsedMs || 0;
            state.lastModel = data.model || state.config.model;
            updateModelBadge();
          } else if (currentEvent === 'incomplete') {
            sawIncompleteEvent = true;
            if (data.content && !state.revisedText) {
              state.revisedText = data.content;
            }
            state.lastElapsedMs = data.elapsedMs || 0;
            state.lastModel = data.model || state.config.model;
            state.incompleteReason = data.reason || 'incomplete';
            incompleteNotice =
              data.message || '结果不完整，建议点击「继续生成」补全或「重新生成」。';
            updateModelBadge();
          } else if (currentEvent === 'error') {
            throw new Error(data.message || '模型返回错误');
          }
        }
      }

      state.isStreaming = false;
      state.abortController = null;

      // Guard against premature EOF where neither `done` nor `incomplete` arrived
      if (!sawDoneEvent && !sawIncompleteEvent) {
        if (!state.revisedText.trim()) {
          throw new Error('与本地服务的连接提前中断，未收到有效内容，请重试。');
        }
        sawIncompleteEvent = true;
        state.incompleteReason = 'stream_truncated';
        incompleteNotice = '结果不完整：流式连接在结束前意外中断，已暂停自动确认。建议点击「继续生成」或「重新生成」。';
      }

      if (sawIncompleteEvent) {
        state.isIncomplete = true;
        state.incompleteAccepted = false;
        showAlert(incompleteNotice, 'warn', {
          showContinue: true,
          showAccept: true,
          showSettings: state.incompleteReason === 'length'
        });
        updateActionButtons();
        renderComparison(true);
        setStatus(`⚠ 结果不完整（${state.incompleteReason === 'length' ? '达到最大 Token' : '连接提前结束'}）`);
        return;
      }

      state.isIncomplete = false;
      state.incompleteAccepted = false;
      updateActionButtons();
      renderComparison(true);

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
      renderComparison(true);
      const msg = err && err.message ? err.message : String(err);
      const needsSettings = /401|403|404|API|URL|Key|Model|模型|无法连接/i.test(msg);
      showAlert(msg, 'error', { showSettings: needsSettings });
      setStatus('生成失败');
    }
  }

  function acceptIncompleteResult() {
    state.incompleteAccepted = true;
    hideAlert();
    updateActionButtons();
    setStatus('已确认使用当前不完整内容，可编辑或写回');
  }

  async function handleConfirmAction() {
    if (state.isIncomplete && !state.incompleteAccepted) {
      showAlert('当前结果不完整，已阻止直接写回。请先点击「继续生成」「重新生成」或「仍要使用」。', 'warn', {
        showContinue: true,
        showAccept: true
      });
      return;
    }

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
      renderComparison(true);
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
    if (state.isIncomplete && !state.incompleteAccepted) {
      showAlert('当前结果不完整，请先点击「继续生成」「重新生成」或「仍要使用」。', 'warn', {
        showContinue: true,
        showAccept: true
      });
      return;
    }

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
      await Util.apiFetch('/api/config', {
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

    document.getElementById('btnRead').addEventListener('click', () => {
      const original = state.needsSourceConfirm ? els.quickSourceInput.value : state.snapshot?.text;
      global.openReader(original, state.isStreaming ? '' : state.revisedText, false);
    });

    els.viewEdit.addEventListener('input', () => {
      state.revisedText = els.viewEdit.value;
      if (state.isIncomplete) {
        state.incompleteAccepted = true;
      }
      updateActionButtons();
    });

    els.btnClearSourceText.addEventListener('click', () => {
      els.quickSourceInput.value = '';
      state.snapshot.text = '';
      state.needsSourceConfirm = true;
      updateSourceBadge();
      updateActionButtons();
      renderComparison(true);
      els.quickSourceInput.focus();
    });

    els.btnRunSourceText.addEventListener('click', () => {
      const txt = els.quickSourceInput.value.trim();
      if (!txt) {
        els.quickSourceInput.focus();
        return;
      }
      state.snapshot.text = txt;
      state.needsSourceConfirm = false;
      els.quickSourceBox.classList.add('hidden');
      updateSourceBadge();
      updateActionButtons();
      renderComparison(true);
      runRewrite();
    });

    els.btnRunCustom.addEventListener('click', () => {
      const instruction = els.customInput.value.trim();
      if (!instruction) {
        els.customInput.focus();
        return;
      }
      if (state.needsSourceConfirm && els.quickSourceInput.value.trim()) {
        state.snapshot.text = els.quickSourceInput.value.trim();
        state.needsSourceConfirm = false;
        els.quickSourceBox.classList.add('hidden');
        updateSourceBadge();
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
    els.btnAlertContinue.addEventListener('click', () => runRewrite(null, { continueFrom: state.revisedText }));
    els.btnAlertAccept.addEventListener('click', acceptIncompleteResult);
    els.btnContinue.addEventListener('click', () => runRewrite(null, { continueFrom: state.revisedText }));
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
      if (document.getElementById('reader').open) return;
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
    if (modeParam === 'read') {
      document.querySelector('.app-shell').classList.add('hidden');
      const task = Util.storageGetJson(STORAGE_KEY_TASK);
      const snapshot = task && task.id === Util.getQueryParam('t') ? task.snapshot : Bridge.captureSelection();
      global.openReader(snapshot?.ok ? snapshot.text : '', '', true);
      return;
    }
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
      showAlert('首次使用请先配置你的大模型 API URL、API Key 和模型名称。', 'info', { showSettings: true });
      setStatus('等待配置模型');
      return;
    }

    if (!state.config.hasApiKey && !/127\.0\.0\.1|localhost/i.test(state.config.apiUrl)) {
      showAlert('检测到尚未填写 API Key，请点击右上角「设置」填写后再开始。', 'info', { showSettings: true });
      setStatus('请先填写 API Key');
      return;
    }

    if (state.isQuickPopup && state.needsSourceConfirm) {
      setStatus('未检测到新选区，请先确认上方内容后再点击「确认并开始处理」');
      return;
    }

    if (state.isQuickPopup && (!state.snapshot || !state.snapshot.text)) {
      setStatus('请粘贴待翻译/改写的文本后点击「确认并开始处理」');
      return;
    }

    if (modeParam === 'custom' || autoParam === '0') {
      els.customInput.focus();
      setStatus('已捕获原文，请输入要求或点击上方快捷标签开始生成');
    } else if (state.config.autoRunOnOpen !== false) {
      runRewrite();
    } else {
      setStatus('已捕获原文，请选择改写或翻译模式开始生成');
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})(window);
