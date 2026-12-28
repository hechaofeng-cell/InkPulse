(function (global) {
  'use strict';

  const STORAGE_KEY_TASK = 'wpsAiRewriter.pendingTask';

  const ICON_MAP = {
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
    settings: 'images/settings.png',
    sidebar: 'images/sidebar.png'
  };

  function resolveActionFromControlId(controlId) {
    const id = String(controlId || 'btnPolish');
    if (/Settings$/i.test(id)) return { type: 'settings' };
    if (/Sidebar$/i.test(id)) return { type: 'sidebar' };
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

  function openSidebar(toggle) {
    try {
      const app = global.WpsAiUtil.getWpsApp();
      if (!app || typeof app.CreateTaskPane !== 'function') return false;
      const key = 'wpsAiRewriter.taskpaneId.' + global.WpsAiUtil.getHostType(app);
      let pane = null;
      const savedId = global.WpsAiUtil.storageGet(key);
      if (savedId) {
        try {
          pane = app.GetTaskPane(Number(savedId));
          if (pane) void pane.Visible;
        } catch (_) {
          pane = null;
        }
      }
      if (!pane) {
        pane = app.CreateTaskPane(global.WpsAiUtil.getBaseUrl() + 'taskpane.html', 'AI 翻译');
        global.WpsAiUtil.storageSet(key, String(pane.ID));
      }
      pane.Visible = toggle ? !pane.Visible : true;
      return true;
    } catch (_) {
      return false;
    }
  }

  function OnAddinLoad(ribbonUI) {
    global.wpsAiRibbonUI = ribbonUI;
    setTimeout(() => openSidebar(false), 800);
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
    if (action.type === 'sidebar') return ICON_MAP.sidebar;
    return ICON_MAP[action.mode] || ICON_MAP.polish;
  }

  function OnAction(control) {
    const id = control && control.Id ? String(control.Id) : 'btnPolish';
    const action = resolveActionFromControlId(id);

    if (action.type === 'sidebar') {
      if (!openSidebar(true)) alert('当前 WPS 版本不支持侧边栏，请改用右键菜单翻译。');
      return true;
    }

    if (action.type === 'settings') {
      showWpsDialog('settings.html', 'AI 改写助手 · 模型与接口设置', 640, 640, true);
      return true;
    }

    const captured = global.WpsAiBridge.captureSelection();
    if (!captured.ok) {
      alert(captured.message || '请先在文档或 PPT 中选中需要修改/翻译的文字');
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
