(function (global) {
  'use strict';

  const tools = {
    btnAssistant: 'assistant', btnDraft: 'draft', btnExtend: 'extend', btnImitate: 'imitate',
    btnRewrite: 'rewrite', btnOfficial: 'official', btnCasual: 'casual',
    btnFullRead: 'fullread', btnFullTranslate: 'fulltranslate', btnSummary: 'summary', btnAsk: 'ask',
    btnLayout: 'layout', btnArt: 'art'
  };

  // Mac WPS resolves GetImage to a built-in MSO resource name, not an add-in PNG URL.
  const icons = {
    btnFloating: 'WindowSwitchWindowsMenuExcel', btnAssistant: 'FileCreateDocumentWorkspace',
    pulseWrite: 'FileNewBlogPost', pulseModify: 'ReviewTrackChanges', pulseLanguage: 'Translate',
    btnVision: 'ZoomPrintPreviewExcel', pulseListen: 'AnimationAudio', pulseDocument: 'ViewDocumentMap',
    btnLayout: 'AutoFormat', btnArt: 'ClipArtInsert', btnSettings: 'ApplicationOptionsDialog'
  };
  const actionIcons = {
    translate: 'Translate', zh2en: 'Translate', en2zh: 'Translate', read: 'AnimationAudio',
    fix: 'GroupSpelling', concise: 'ClearFormatting', formal: 'FileNew',
    academic: 'ViewDocumentMap', expand: 'FileNewBlogPost', custom: 'ReviewEditComment'
  };

  function resolveActionFromControlId(controlId) {
    const id = String(controlId || 'btnPolish');
    if (tools[id]) return { type: 'tool', mode: tools[id], autoRun: ['extend','imitate','rewrite','official','casual'].includes(tools[id]) };
    if (/Vision$/i.test(id)) return { type: 'vision', mode: 'vision' };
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
    const host = typeof app?.ShowDialog === 'function' ? app : global.wps;
    if (typeof host?.ShowDialog === 'function') {
      if (isModal === false) {
        // Non-modal, resizable, independent top-level window (isChildWindow=false).
        host.ShowDialog(url, title, width, height, false, true, 2, '', 0, false, false, false);
      } else {
        host.ShowDialog(url, title, width, height, true);
      }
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

  function GetVisible(control) {
    if (control?.Id === "btnLayout") return global.WpsAiUtil.getHostType() !== "wpp";
    return true;
  }

  function GetImage(control) {
    const id = control && control.Id ? String(control.Id) : '';
    if (icons[id]) return icons[id];
    const action = resolveActionFromControlId(id);
    if (action.type === 'settings') return icons.btnSettings;
    return actionIcons[action.mode] || icons.pulseModify;
  }

  function OnAction(control) {
    const id = control && control.Id ? String(control.Id) : 'btnPolish';
    const action = resolveActionFromControlId(id);

    if (id === 'btnFloating') {
      global.WpsAiUtil.showPopup().catch(err => alert(err.message));
      return true;
    }

    if (action.type === 'settings') {
      showWpsDialog('settings.html', 'InkPulse · 模型与接口设置', 660, 660, false);
      return true;
    }

    const query = 'mode=' + encodeURIComponent(action.mode) + '&auto=' + (action.autoRun ? '1' : '0');
    showWpsDialog('pulse.html?' + query, 'InkPulse · 随身助手', 620, 710, false);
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
