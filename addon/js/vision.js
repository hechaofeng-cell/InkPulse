(function () {
  'use strict';

  const util = window.WpsAiUtil;
  const bridge = window.WpsAiBridge;
  const popup = window.webkit?.messageHandlers?.wpsAiPopup;
  const target = bridge.captureVisionTarget();
  const $ = id => document.getElementById(id);
  const result = $('result');
  const modes = [...document.querySelectorAll('[data-mode]')];
  let mode = 'auto';
  let resultMode = 'auto';
  let image = '';
  let destination;
  let busy = false;
  let request;
  let complete = false;
  let previewTimer;
  let editing = false;

  function status(message, error = false) {
    $('status').textContent = message;
    $('status').classList.toggle('error', error);
  }

  function refresh() {
    for (const button of modes) {
      const active = button.dataset.mode === mode;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
      button.disabled = busy;
    }
    for (const id of ['settings', 'capture', 'file', 'apiSwitch']) $(id).disabled = busy;
    $('run').disabled = !request && (busy || !image || !destination);
    $('run').textContent = request ? '停止' : result.value ? '重新识别' : '开始识别';
    $('copy').disabled = busy || !result.value.trim();
    $('hint').textContent = descriptions[mode];
    const count = busy ? 0 : parts().filter(part => part.formula).length;
    const formulaMode = resultMode === 'formula';
    const showPreview = formulaMode && complete && !editing && !!result.value.trim();
    result.hidden = showPreview;
    $('editSource').hidden = !formulaMode || !complete;
    $('editSource').disabled = busy || !result.value.trim();
    $('editSource').textContent = editing ? '查看公式' : '编辑源码';
    $('copy').hidden = showPreview;
    $('copyFormula').hidden = !count || (!formulaMode && count !== 1);
    $('run').classList.toggle('btn-primary', $('copyFormula').hidden || !complete);
    $('copyFormula').disabled = busy || !complete;
    $('insert').hidden = !target || (target.hostType === 'wpp' && count > 0);
    $('insert').textContent = target?.hostType === 'wpp' ? '插入下方' :
      count ? (resultMode === 'formula' ? '插入可编辑公式' : '插入图文') : '插入当前位置';
    $('insert').disabled = $('copy').disabled || !complete;
    result.readOnly = busy;
    $('copy').textContent = resultMode === 'formula' ? '复制 LaTeX' : '复制';
    $('format').textContent = { formula: showPreview ? '公式预览' : 'LaTeX 源码', table: 'TSV · 制表符分列' }[resultMode] || '可编辑文本';
    result.classList.toggle('code', ['formula', 'table'].includes(resultMode));
  }

  const descriptions = {
    auto: '图文 · 按原顺序提取正文、公式和表格，适合整页论文。',
    text: '文字 · 逐字提取原文，保留分段和标点，不翻译或改写。',
    formula: '公式 · 复制可编辑公式后，在 WPS 文字正文按 ⌘V 粘贴。',
    table: '表格 · 用制表符分列，复制后可粘贴到电子表格。',
    translate: '翻译 · 把图片里的外文翻译成简体中文，保留公式。',
    explain: '解析 · 用中文解释公式、图表和概念，帮助理解内容。'
  };
  for (const button of modes) button.title = descriptions[button.dataset.mode];
  const embedded = util.getQueryParam("embedded") === "1" && window.parent !== window;
  if (popup && !embedded) {
    $('pin').hidden = false;
    $('pin').onclick = () => {
      const pinned = $('pin').getAttribute('aria-pressed') !== 'true';
      popup.postMessage({ action: 'pinVision', pinned });
      $('pin').setAttribute('aria-pressed', String(pinned));
      $('pin').textContent = pinned ? '取消置顶' : '置顶';
    };
  }

  function parts() {
    return window.InkFormula.splitResult(result.value, resultMode);
  }

  function preview() {
    const box = $('preview');
    box.replaceChildren();
    const expressions = parts().filter(part => part.formula);
    box.hidden = !expressions.length;
    for (const { formula } of expressions.slice(0, 30)) {
      const line = document.createElement('div');
      box.appendChild(line);
      try {
        line.appendChild(window.InkFormula.render(formula));
      } catch (_) {
        line.textContent = '无法排版，请检查 LaTeX 源码。';
      }
    }
    if (expressions.length > 30) box.append('仅预览前 30 个公式');
  }

  function setImage(url) {
    image = url;
    $('image').src = image;
    $('image').hidden = false;
    $('empty').hidden = true;
    complete = false;
    result.value = '';
    resultMode = mode;
    editing = false;
    preview();
    status('请核对图片和模型，再开始识别。');
    refresh();
  }

  function loadFile(file) {
    if (!file || busy) return;
    if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > 8 * 1024 * 1024) {
      return status('请选择 8 MB 以内的 PNG、JPEG 或 WebP 图片。', true);
    }
    busy = true;
    refresh();
    const reader = new FileReader();
    reader.onload = () => setImage(reader.result);
    reader.onerror = () => status('无法读取图片。', true);
    reader.onloadend = () => { busy = false; refresh(); };
    reader.readAsDataURL(file);
  }

  async function capture() {
    busy = true;
    refresh();
    status('拖动选择区域，按 Esc 取消。');
    try {
      popup?.postMessage({ action: 'hideForCapture' });
      const resp = await util.apiFetch('/api/vision/capture', { method: 'POST' });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error);
      setImage(data.image);
    } catch (err) {
      status(err.message, true);
    } finally {
      popup?.postMessage({ action: 'showAfterCapture' });
      busy = false;
      refresh();
    }
  }

  async function recognize() {
    if (request) return request.abort();
    request = new AbortController();
    busy = true;
    complete = false;
    result.value = '';
    resultMode = mode;
    editing = false;
    refresh();
    preview();
    status('正在识别…');
    try {
      const resp = await util.apiFetch('/api/vision', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...destination, mode, image }), signal: request.signal
      });
      if (!resp.ok) throw new Error((await resp.json()).error);
      for await (const { currentEvent, data } of util.readEvents(resp)) {
        if (currentEvent === 'error') throw new Error(data.message);
        if (currentEvent === 'delta') result.value += data.content;
        if (currentEvent === 'incomplete') {
          throw new Error(data.reason === 'length' ? '结果不完整，请调大最大输出 Token 或缩小识别区域。' : '结果不完整，请重新识别。');
        }
        if (currentEvent === 'done') {
          let text = data.content.trim().replace(/^\x60{3}\w*\s*\n([\s\S]*?)\n\x60{3}$/, '$1').trim();
          if (mode === 'formula') {
            const extracted = window.InkFormula.splitResult(text, mode);
            if (extracted.length === 1 && extracted[0].formula) text = extracted[0].formula;
          }
          result.value = text;
          complete = Boolean(text);
        }
      }
      if (!complete) throw new Error('未收到完整结果，请检查模型是否支持图片输入。');
      status(mode === 'formula' ? '请核对公式，粘贴到 WPS 文字后仍可编辑。' : '识别完成，请核对结果。');
    } catch (err) {
      complete = false;
      status(request.signal.aborted ? '已停止，结果可能不完整。' : err.message, true);
    } finally {
      request = null;
      busy = false;
      refresh();
      preview();
    }
  }

  for (const button of modes) button.onclick = () => {
    mode = button.dataset.mode;
    if (!result.value) resultMode = mode;
    else if (mode !== resultMode) status('点击「重新识别」应用新模式。');
    refresh();
  };
  $('capture').onclick = capture;
  $('file').onclick = () => $('picker').click();
  $('picker').onchange = e => { loadFile(e.target.files[0]); e.target.value = ''; };
  document.ondragover = e => e.preventDefault();
  document.ondrop = e => { e.preventDefault(); loadFile(e.dataTransfer.files[0]); };
  document.onpaste = e => {
    const file = e.clipboardData?.files[0];
    if (file) { e.preventDefault(); loadFile(file); }
  };
  document.onkeydown = e => {
    if (result.hidden && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'c' && !window.getSelection()?.toString()) {
      e.preventDefault();
      if (!e.repeat) output(true);
    }
    if (e.key === 'Escape') request ? request.abort() : util.closeDialog();
  };
  $('settings').onclick = () => {
    if (embedded) return window.parent.postMessage('inkpulse:settings', location.origin);
    if ((image || result.value) && $('settings').textContent === '模型设置') {
      status('进入设置会清空当前图片和结果。请先复制需要保留的内容。', true);
      $('settings').textContent = '继续进入设置';
      setTimeout(() => { $('settings').textContent = '模型设置'; }, 5000);
      return;
    }
    location.href = 'settings.html?from=vision';
  };
  $('run').onclick = recognize;
  $('editSource').onclick = () => {
    editing = !editing;
    refresh();
    preview();
    if (editing) result.focus();
  };
  result.oninput = () => {
    refresh();
    clearTimeout(previewTimer);
    previewTimer = setTimeout(preview, 160);
  };
  $('copy').onclick = async () => {
    try {
      if (popup) popup.postMessage({ action: 'copy', text: result.value });
      else await navigator.clipboard.writeText(result.value);
      status(complete ? '已复制到剪贴板。' : '已复制，请注意结果可能不完整。');
    } catch (_) {
      result.select();
      status(document.execCommand('copy') ? '已复制到剪贴板。' : '请按 ⌘C 复制。');
    }
  };
  async function output(copyFormula) {
    if (busy || !complete) return;
    const current = bridge.captureVisionTarget();
    if (!copyFormula && (!current || !target || target.hostType !== current.hostType ||
        target.docFullName !== current.docFullName || target.docName !== current.docName)) {
      return status('请切回原文档并选择插入位置。', true);
    }
    busy = true;
    refresh();
    try {
      const content = parts();
      const equations = content.filter(part => part.formula);
      let outcome;
      if (copyFormula && !equations.length) throw new Error('没有可复制的公式。');
      if (!equations.length) {
        outcome = bridge.insertVisionResult(current, result.value);
      } else {
        if (equations.length > 30) throw new Error('请分批操作，每次最多 30 个公式。');
        if (copyFormula || resultMode === 'formula') {
          status('正在生成可编辑公式…');
          const host = embedded ? window.parent : window;
          await host.InkEquations.copy(equations.map(part => window.InkFormula.displaySource(part.formula)));
          if (copyFormula) return status('已复制可编辑公式，请在 WPS 文字正文按 ⌘V。');
          const now = bridge.captureVisionTarget();
          if (!now || Object.keys(current).some(key => current[key] !== now[key]) ||
              (now.story !== null && now.story !== 1)) {
            throw new Error('已复制公式，插入位置已变化，请在正文按 ⌘V。');
          }
          try {
            util.getWpsApp().ActiveDocument.Range(now.end, now.end).Paste();
          } catch {
            throw new Error('已复制公式，请在正文按 ⌘V。');
          }
          return status('已插入可编辑公式。');
        }
        status('正在排版图文…');
        const images = [];
        for (const part of equations) {
          const { png, width, height } = await window.InkFormula.rasterize(part.formula);
          images.push(png);
          Object.assign(part, { width, height });
        }
        const resp = await util.apiFetch('/api/vision/formulas', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ images })
        });
        const data = await resp.json();
        if (!resp.ok) throw new Error(data.error);
        equations.forEach((part, i) => { part.file = data.files[i]; });
        outcome = bridge.insertVisionParts(current, content);
      }
      status(outcome.ok ? '已插入。可以继续编辑文档或识别下一张图。' : outcome.message, !outcome.ok);
    } catch (err) {
      status(err.message || (copyFormula ? '复制失败，请检查公式。' : '插入失败，请检查公式。'), true);
    } finally {
      busy = false;
      refresh();
    }
  }
  $('insert').onclick = () => output(false);
  $('copyFormula').onclick = () => output(true);

  async function init(reload = false) {
    refresh();
    try {
      const resp = await util.apiFetch('/api/config', { cache: 'no-store' });
      const config = await resp.json();
      if (!resp.ok) throw new Error(config.error);
      function choose(profile) {
        destination = null;
        const apiUrl = profile.visionApiUrl || profile.apiUrl;
        const model = profile.visionModel || (profile.visionApiUrl ? '' : profile.model);
        try {
          if (!model) throw new Error('请在模型设置中填写视觉模型。');
          const origin = new URL(apiUrl).origin;
          destination = { apiUrl, model, profileId: profile.profileId };
          $('destination').textContent = '点击识别后，图片将发送至 ' + origin + ' · ' + model;
        } catch (err) {
          $('destination').textContent = err.message;
        }
        $('destination').title = $('destination').textContent;
        refresh();
      }
      util.bindApiSwitch(config, choose, true);
      choose(config);
      if (!reload && util.getQueryParam('capture') === '1') await capture();
    } catch (err) {
      status(err.message, true);
    }
  }
  if (embedded) {
    document.body.classList.add('embedded');
    window.addEventListener('message', e => {
      if (e.origin === location.origin && e.source === window.parent && e.data === 'inkpulse:reload') init(true);
    });
  }
  init();
})();
