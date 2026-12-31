(function (global) {
  'use strict';

  const STORAGE_KEY_TASK = 'wpsAiRewriter.pendingTask';

  const ICON_MAP = {
    read: 'images/read.png',
    polish: 'images/polish.png',
    fix: 'images/fix.png',
    concise: 'images/concise.png',
    formal: 'images/formal.png',
    academic: 'images/academic.png',
    expand: 'images/expand.png',
    translate: 'images/translate.png',
    zh2en: 'images/zh2en.png',
    en2zh: 'images/en2zh.png',
    custom: 'images/custom.png',
    settings: 'images/settings.png'
  };

  function resolveActionFromControlId(controlId) {
    const id = String(controlId || 'btnPolish');
    if (/Read$/i.test(id)) return { type: 'read', mode: 'read', autoRun: false };
    if (/Settings$/i.test(id)) return { type: 'settings' };
    if (/TranslateQuick$|Translate$/i.test(id)) return { type: 'rewrite', mode: 'translate', autoRun: true };
    if (/Zh2En$/i.test(id)) return { type: 'rewrite', mode: 'zh2en', autoRun: true };
    if (/En2Zh$/i.test(id)) return { type: 'rewrite', mode: 'en2zh', autoRun: true };
    if (/Fix$/i.test(id)) return { type: 'rewrite', mode: 'fix', autoRun: true };
    if (/Concise$/i.test(id)) return { type: 'rewrite', mode: 'concise', autoRun: true };
    if (/Formal$/i.test(id)) return { type: 'rewrite', mode: 'formal', autoRun: true };
    if (/Academic$/i.test(id)) return { type: 'rewrite', mode: 'academic', autoRun: true };
    if (/Expand$/i.test(id)) return { type: 'rewrite', mode: 'expand', autoRun: true };
    if (/Custom$/i.test(id)) return { type: 'rewrite', mode: 'custom', autoRun: false };
    return { type: 'rewrite', mode: 'polish', autoRun: true };
  }

  function showWpsDialog(relativeUrl, title, width, height, isModal) {
    const app = global.WpsAiUtil.getWpsApp();
    const url = global.WpsAiUtil.getBaseUrl() + relativeUrl;
    if (app && typeof app.ShowDialog === 'function') {
      app.ShowDialog(url, title, width, height, isModal !== false);
      return;
    }
    if (global.wps && typeof global.wps.ShowDialog === 'function') {
      global.wps.ShowDialog(url, title, width, height, isModal !== false);
      return;
    }
    global.open(url, '_blank', `width=${width},height=${height}`);
  }

  function OnAddinLoad(ribbonUI) {
    global.wpsAiRibbonUI = ribbonUI;
    return true;
  }

  function GetEnabled() {
    return true;
  }

  function GetVisible() {
    return true;
  }

  function GetImage(control) {
    const id = control && control.Id ? String(control.Id) : '';
    if (id.includes('AiMenu')) return ICON_MAP.polish;
    const action = resolveActionFromControlId(id);
    if (action.type === 'settings') return ICON_MAP.settings;
    return ICON_MAP[action.mode] || ICON_MAP.polish;
  }

  function OnAction(control) {
    const id = control && control.Id ? String(control.Id) : 'btnPolish';
    const action = resolveActionFromControlId(id);

    if (action.type === 'settings') {
      showWpsDialog('settings.html', 'AI 改写助手 · 模型与接口设置', 640, 640, true);
      return true;
    }

    const captured = global.WpsAiBridge.captureSelection();
    if (!captured.ok) {
      alert(captured.message || '请先在文档或 PPT 中选中需要处理的文字');
      return false;
    }

    const task = {
      id: String(Date.now()),
      mode: action.mode,
      autoRun: action.autoRun,
      snapshot: captured,
      createdAt: Date.now()
    };

    global.WpsAiUtil.storageSet(STORAGE_KEY_TASK, task);

    if (action.type === 'read') {
      showWpsDialog(`dialog.html?mode=read&t=${task.id}`, 'AI 朗读', 620, 450, true);
      return true;
    }

    const isTrans = global.WpsAiPrompts && global.WpsAiPrompts.isTranslateMode(action.mode);
    const title = isTrans ? 'AI 翻译对比确认' : 'AI 改写对比确认';
    const query = `mode=${encodeURIComponent(action.mode)}&auto=${action.autoRun ? '1' : '0'}&t=${task.id}`;
    showWpsDialog(`dialog.html?${query}`, title, 780, 580, true);
    return true;
  }

  global.OnAddinLoad = OnAddinLoad;
  global.OnAction = OnAction;
  global.GetImage = GetImage;
  global.GetEnabled = GetEnabled;
  global.GetVisible = GetVisible;
  global.ribbon = {
    OnAddinLoad,
    OnAction,
    GetImage,
    GetEnabled,
    GetVisible
  };
})(window);
