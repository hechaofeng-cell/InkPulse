(function () {
  'use strict';

  const util = window.WpsAiUtil, bridge = window.WpsAiBridge, docs = window.InkDocuments;
  const $ = id => document.getElementById(id);
  const q = util.getQueryParam;
  const native = window.webkit?.messageHandlers?.wpsAiPopup;
  const host = util.getHostType();
  const writer = host === 'wps', office = writer || host === 'wpp';
  const source = $('source'), answer = $('answer'), prompt = $('prompt');
  const types = ['write', 'translate', 'qa'];
  const extras = [
    ['rewrite', '重写', '保留原意和关键事实，重新组织句子和段落，直接给出改写后的正文。'],
    ['extend', '续写', '延续原文的语气和逻辑，撰写紧接原文的下一段。只输出新增段落，不虚构具体事实。'],
    ['imitate', '仿写', '分析原文的节奏、语气和结构，写一段风格相近的原创文字。'],
    ['official', '公文', '使用简洁、规范的公文语言改写，保留事实及数字，不虚构发文单位和政策依据。'],
    ['casual', '口语化', '改成自然易懂的口语表达，保留原意。'],
    ['draft', '帮我写', '根据写作要求撰写正文。']
  ].map(([id, shortName, instruction]) => ({ id, shortName, instruction }));
  const questions = [
    { id: 'ask', shortName: '自由提问', instruction: '' },
    { id: 'summary', shortName: '总结要点', instruction: '归纳资料的核心结论和支持依据，分别列出要点。' },
    { id: 'outline', shortName: '提取大纲', instruction: '提取文档的分层大纲，保留主要论据。' },
    { id: 'explain', shortName: '解释内容', instruction: '用通俗的中文解释这些内容及关键术语。' }
  ];
  let config, profile, tab = 'write', snapshot, whole = false, preview, busy, last, incomplete = false;
  let captured = '', nativeSelection = false;
  let resultTab = '', resultSource = '', resultMode = '';
  const drafts = new Map();
  const selectedProfiles = {};
  const entries = [];
  const historyKey = 'inkpulse.history.v1';
  const historyEnabled = 'inkpulse.remember';
  const post = (path, data, signal) => util.apiFetch(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data), signal
  });

  function say(text = '', error = false) {
    $('notice').textContent = text;
    $('notice').classList.toggle('error', error);
  }

  function icon(element) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const use = document.createElementNS(svg.namespaceURI, 'use');
    use.setAttribute('href', 'vendor/lucide/pulse.svg#' + element.dataset.icon);
    for (const [name, value] of Object.entries({ width: 17, height: 17, fill: 'none', stroke: 'currentColor',
      'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': true })) {
      svg.setAttribute(name, value);
    }
    svg.append(use);
    element.prepend(svg);
    if (element.title) element.setAttribute('aria-label', element.title);
  }

  function setSource(value, label, selection = null, isWhole = false) {
    unconfirmedClipboard = false;
    snapshot = selection;
    whole = isWhole;
    captured = value || '';
    source.value = captured;
    $('origin').textContent = label;
    icon($('origin'));
    update();
  }

  function capture(all) {
    try {
      if (all) {
        const text = docs.fullText(util.getWpsApp(), host);
        if (!text.trim()) throw new Error('未读取到文档正文。');
        setSource(text, writer ? 'WPS 文字 · 全文' : 'WPS 演示 · 全部幻灯片', null, true);
        say('已在本机读取全文，点击操作后才会发送给所选模型。');
      } else {
        const shot = bridge.captureSelection();
        if (!shot.ok) throw new Error(shot.message);
        setSource(shot.text, writer ? (shot.sourceType === 'paragraph' ? 'WPS 文字 · 当前段落' : 'WPS 文字 · 选区') : 'WPS 演示 · 选区', shot);
        say();
      }
      return true;
    } catch (e) {
      say(e.message || '请先选择文字。', true);
      return false;
    }
  }

  function group() {
    if (tab === 'qa') return questions;
    const presets = config?.presets || window.WpsAiPrompts.FALLBACK_PRESETS;
    if (tab === 'translate') return presets.filter(p => p.category === 'translate');
    return [...presets.filter(p => p.category !== 'translate'), ...extras];
  }

  function showActions() {
    const actions = $('actions');
    actions.replaceChildren();
    for (const item of group()) {
      const button = document.createElement('button');
      button.textContent = item.shortName || item.name;
      button.dataset.mode = item.id;
      button.title = item.instruction;
      button.onclick = () => {
        if (['draft', 'ask'].includes(item.id) && !prompt.value.trim()) {
          prompt.placeholder = item.id === 'draft' ? '描述你想写什么，然后按回车…' : '输入你的问题，然后按回车…';
          prompt.focus();
          actions.querySelectorAll('button').forEach(b => b.classList.toggle('active', b === button));
          return;
        }
        generate(item);
      };
      actions.append(button);
    }
  }

  function update() {
    const has = !!answer.value.trim();
    const same = has && resultSource === source.value && resultTab === tab;
    const original = captured === source.value;
    const allowReplace = same && original && !whole && !['extend', 'draft'].includes(resultMode) && tab !== 'qa';
    const replaceWps = office && snapshot && allowReplace;
    const replaceOther = !office && nativeSelection && allowReplace;
    $('count').textContent = source.value.length + ' 字';
    $('listen').disabled = $('copy').disabled = !has;
    $('diff').hidden = !has || !resultSource;
    $('bilingual').hidden = resultTab !== 'translate' || !has;
    $('replace').textContent = replaceWps || replaceOther ? '替换选区' : '复制结果';
    icon($('replace'));
    $('replace').disabled = !has || !!busy || incomplete;
    $('insert').hidden = !office || whole || !same || (snapshot && !original) || (!snapshot && !writer);
    $('insert').textContent = snapshot ? (resultTab === 'translate' ? '双语插入下方' : '插入下方') : '插入当前位置';
    $('insert').disabled = !has || incomplete || !!busy;
    $('trackLabel').hidden = !replaceWps || !writer;
    $('stop').hidden = !busy;
    $('retry').hidden = !last || !!busy;
    $('more').hidden = !incomplete || !!busy || !has;
    source.readOnly = answer.readOnly = !!busy;
    $('models').disabled = $('submit').disabled = !!busy || !profile;
    for (const b of document.querySelectorAll('#actions button,#tabs button,#refresh,#full,#clear,#history,#settings')) b.disabled = !!busy;
  }

  function models(id) {
    if (!config) return;
    const select = $('models');
    select.replaceChildren();
    for (const p of config.profiles) {
      const model = tab === 'art' ? p.imageModel : p.model;
      select.add(new Option(p.profileName + ' · ' + model, p.profileId));
    }
    select.value = config.profiles.some(p => p.profileId === id) ? id : config.profileId;
    profile = config.profiles.find(p => p.profileId === select.value);
    select.title = profile.profileName + ' · ' + profile.apiOrigin;
    $('cost').textContent = '生成将调用 ' + profile.apiOrigin + ' 的 ' + profile.imageModel + '，可能产生费用。';
  }

  async function loadConfig() {
    const resp = await util.apiFetch('/api/config', { cache: 'no-store' });
    config = await resp.json();
    if (!resp.ok) throw new Error(config.error);
    delete selectedProfiles.text;
    delete selectedProfiles.art;
    models(config.profileId);
    $('track').checked = !!config.useTrackRevisions;
    showActions();
    update();
  }

  const floatingReader = !!native && !office;
  let unconfirmedClipboard = false;
  function read(direct = false, manual = false) {
    if (!direct && window.resumeReader()) return;
    const fromVision = tab === 'vision' && $('visionFrame').contentDocument?.getElementById('result')?.value;
    const original = fromVision || source.value;
    const revised = fromVision || direct || incomplete ? '' : answer.value;
    if (!floatingReader && !original.trim() && !revised.trim()) return say('请先输入文字或读取文档。', true);
    $('readTarget').options[1].textContent = resultTab === 'translate' ? '译文' : '生成结果';
    window.openReader(original, revised, false, { editable: floatingReader, manual });
  }

  function switchTab(next) {
    if (busy) return;
    if (next === 'read') return read(false, unconfirmedClipboard && source.value === captured && !answer.value.trim());
    if (next === 'layout' && !writer) return say('排版需从 WPS 文字工具栏打开。', true);
    if (tab !== next) {
      if (types.includes(tab)) {
        drafts.set(tab, { output: answer.value, prompt: prompt.value, incomplete, resultTab, resultMode,
          resultSource, last, title: $('outTitle').textContent });
      }
      if (types.includes(next)) {
        const draft = drafts.get(next);
        answer.value = draft?.output || '';
        prompt.value = draft?.prompt || '';
        incomplete = draft?.incomplete || false;
        last = draft?.last;
        resultTab = draft?.resultTab || '';
        resultMode = draft?.resultMode || '';
        resultSource = draft?.resultSource || '';
        $('outTitle').textContent = draft?.title || ({ write:'写作结果', translate:'译文', qa:'回答' })[next];
        icon($('outTitle'));
        resultView();
      }
    }
    tab = next;
    say();
    document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
    const editing = types.includes(tab);
    $('workspace').classList.toggle('compare', tab === 'translate');
    $('workspace').hidden = tab === 'vision';
    $('inputArea').hidden = $('outputArea').hidden = !editing;
    $('artArea').hidden = tab !== 'art';
    $('layoutArea').hidden = tab !== 'layout';
    $('composer').hidden = !editing && tab !== 'art';
    prompt.hidden = $('submit').hidden = !editing;
    $('visionFrame').hidden = tab !== 'vision';
    if (tab === 'vision' && !$('visionFrame').src) {
      $('visionFrame').src = 'vision.html?embedded=1' + (q('capture') === '1' ? '&capture=1' : '');
    }
    prompt.placeholder = tab === 'qa' ? '输入问题，可结合上方资料…' : tab === 'translate' ? '指定目标语言、风格…' : '输入你的写作要求…';
    models(selectedProfiles[tab === 'art' ? 'art' : 'text'] || config?.profileId);
    showActions();
    update();
  }

  function resultView(diff = false) {
    $('changes').hidden = !diff;
    answer.hidden = diff;
    $('diff').textContent = diff ? '编辑' : '差异';
    if (!diff) return;
    $('changes').replaceChildren();
    for (const op of window.WpsAiDiff.computeDiff(resultSource, answer.value)) {
      const node = document.createElement(op.type === 'insert' ? 'ins' : op.type === 'delete' ? 'del' : 'span');
      node.textContent = op.text;
      $('changes').append(node);
    }
  }

  async function generate(item, resume = false, retry = false) {
    if (!profile || busy) return;
    if (resume && (source.value !== last.text || profile.profileId !== last.profileId)) {
      return say('原文或接口已经变化，请重新生成。', true);
    }
    const text = source.value;
    const custom = prompt.value.trim();
    const id = item.id;
    const task = tab === 'qa' ? 'question' : (id === 'draft' || (id === 'custom' && !text.trim())) ? 'draft' : 'rewrite';
    if (tab === 'translate' && !text.trim()) return say('请输入需要翻译的内容。', true);
    if (!text.trim() && task === 'rewrite') return say('请先选中或粘贴文字，也可以点击「帮我写」。', true);
    if (!text.trim() && ['summary','outline','explain'].includes(id)) return say('请先读取全文或粘贴资料。', true);
    const instruction = resume || retry ? item.instruction :
      [item.instruction, custom].filter(Boolean).join('\n');
    if (!instruction) return prompt.focus();
    const title = item.shortName || item.name || '自定义';
    if (text.length > 350000) return say('全文超过 35 万字，请分段处理。', true);
    if (!resume) answer.value = '';
    last = { id, shortName: title, instruction, text, profileId: profile.profileId, tab };
    resultSource = text;
    resultTab = tab;
    resultMode = id;
    resultView();
    incomplete = true;
    busy = new AbortController();
    $('outTitle').textContent = title + '结果';
    icon($('outTitle'));
    $('actions').querySelectorAll('button').forEach(b => b.classList.toggle('active', b.dataset.mode === id));
    update();
    const original = snapshot && text === captured ? snapshot : {};
    const body = {
      task, text, instruction, profileId: profile.profileId, expectedUrl: profile.apiUrl, expectedModel: profile.model,
      contextBefore: original.contextBefore || '', contextAfter: original.contextAfter || '',
      continueFrom: resume ? answer.value : ''
    };
    say('正在调用 ' + profile.model + '…');
    try {
      const resp = await post('/api/chat', body, busy.signal);
      if (!resp.ok) throw new Error((await resp.json()).error);
      for await (const { currentEvent, data } of util.readEvents(resp)) {
        if (currentEvent === 'delta') {
          answer.value += data.content;
          answer.scrollTop = answer.scrollHeight;
        }
        if (currentEvent === 'error') throw new Error(data.message);
        if (currentEvent === 'incomplete') throw new Error('结果不完整，请继续生成或重试。');
        if (currentEvent === 'done') {
          if (data.content) answer.value = body.continueFrom + data.content;
          incomplete = !answer.value.trim();
        }
      }
      if (incomplete) throw new Error('未收到完整结果，请重试。');
      remember({ title, source: text, result: answer.value, tab, date: Date.now() });
      say('已完成 · ' + profile.model + (whole ? ' · 全文结果仅供复制' : ''));
    } catch (err) {
      incomplete = true;
      say(busy.signal.aborted ? '已停止，未完成内容不能直接写回。' : err.message, true);
    } finally {
      busy = null;
      update();
    }
  }

  async function copy(text) {
    if (!text) return;
    try {
      if (native) native.postMessage({ action: 'copy', text });
      else await navigator.clipboard.writeText(text);
      say(incomplete ? '已复制，注意结果可能不完整。' : '已复制。');
    } catch (_) {
      const temp = document.createElement('textarea');
      temp.value = text;
      document.body.append(temp);
      temp.select();
      const ok = document.execCommand('copy');
      temp.remove();
      say(ok ? '已复制。' : '请选中结果并按 ⌘C 复制。', !ok);
    }
  }

  function write(insert) {
    if (busy || incomplete || !answer.value.trim()) return;
    const value = answer.value;
    if (!insert && $('replace').textContent === '复制结果') return copy(value);
    if (whole || resultSource !== source.value || ((!insert || snapshot) && captured !== source.value)) return say('原文已改变，请重新生成。', true);
    if (!office && nativeSelection) {
      native.postMessage({ action: 'replaceSelection', original: captured, text: value });
      return;
    }
    try {
      const result = insert
        ? snapshot ? bridge.insertBelow(snapshot, value) : bridge.insertVisionResult(bridge.captureVisionTarget(), value)
        : bridge.applyReplacement(snapshot, value, { useTrackRevisions: writer && $('track').checked });
      if (!result.ok) throw new Error(result.message);
      snapshot = null;
      captured = null;
      update();
      say('已写入文档。可重新读取选区。');
    } catch (e) { say(e.message || '写入失败，请复制结果。', true); }
  }

  function remember(entry) {
    if (entry) entries.unshift(entry);
    entries.splice(30);
    try {
      if ($('remember').checked) localStorage.setItem(historyKey, JSON.stringify(entries));
      else localStorage.removeItem(historyKey);
      localStorage.setItem(historyEnabled, String($('remember').checked));
    } catch (_) { say('本机存储空间不足，记录仅保留在窗口中。', true); }
  }

  function history() {
    $('list').replaceChildren();
    if (!entries.length) $('list').textContent = '暂无历史记录';
    for (const entry of entries) {
      const button = document.createElement('button');
      const when = document.createElement('small');
      when.textContent = entry.title + ' · ' + new Date(entry.date).toLocaleString();
      button.append(when, entry.result);
      button.onclick = () => {
        $('drawer').close();
        switchTab(entry.tab);
        setSource(entry.source, '历史记录');
        nativeSelection = false;
        captured = null;
        answer.value = entry.result;
        resultSource = entry.source;
        resultTab = entry.tab;
        incomplete = false;
        last = null;
        $('outTitle').textContent = entry.title + ' · 历史';
        icon($('outTitle'));
        resultView();
        update();
        say('已恢复历史记录，可复制结果。');
      };
      $('list').append(button);
    }
  }

  function drawer(settings) {
    $('drawerTitle').textContent = settings ? '接口与设置' : '历史记录';
    $('settingsFrame').hidden = !settings;
    $('records').hidden = settings;
    if (settings) $('settingsFrame').src = 'settings.html?embedded=1';
    else history();
    $('drawer').showModal();
  }

  function layout(reset = true) {
    const kind = $('styleKind').value;
    const all = $('scope').value === 'all';
    $('paper').replaceChildren();
    preview = null;
    $('apply').disabled = true;
    $('spec').textContent = (kind === 'paper' ? '标题 · 黑体 18 磅　正文 · 宋体 12 磅，1.5 倍行距' :
      '标题 · 方正小标宋简体 22 磅　正文 · 仿宋 16 磅，固定 28 磅') +
      '\n正文首行缩进两字，按编号判断小标题。' + (all ? '首个短段落视为标题。' : '选区会扩展到完整段落。');
    if (reset) return;
    try {
      preview = docs.plan(util.getWpsApp(), kind, all);
      for (const item of preview.items.slice(0, 12)) {
        const p = document.createElement('p');
        const [font, size, bold, center] = docs.styles[kind][item.role];
        p.style.fontFamily = font + ',serif';
        p.style.fontSize = size + 'pt';
        p.style.lineHeight = kind === 'paper' ? '1.5' : '28pt';
        p.style.textIndent = item.role === 'body' ? '2em' : '0';
        p.style.fontWeight = bold ? 'bold' : 'normal';
        p.style.textAlign = center ? 'center' : 'left';
        p.textContent = item.text;
        $('paper').append(p);
      }
      $('apply').disabled = false;
      $('apply').textContent = '确认排版 · ' + preview.items.length + ' 段';
      say('预览前 12 段，实际字体取决于本机已安装的字体。');
    } catch (err) { say(err.message, true); }
  }

  async function art() {
    if (busy) return busy.abort();
    const description = $('description').value.trim();
    if (!description) return $('description').focus();
    busy = new AbortController();
    $('draw').textContent = '停止等待';
    $('artTools').hidden = true;
    $('artImage').hidden = true;
    say('正在生成图片…');
    update();
    try {
      const resp = await post('/api/images', { profileId: profile.profileId, expectedUrl: profile.apiUrl,
        model: profile.imageModel, prompt: description, size: $('size').value }, busy.signal);
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error);
      const image = $('artImage');
      image.src = data.image;
      await image.decode();
      image.hidden = $('artTools').hidden = false;
      say('图片已生成。');
    } catch (err) {
      say(busy.signal.aborted ? '已停止等待，服务商可能仍会计费。' : err.message, true);
    } finally {
      busy = null;
      $('draw').textContent = '生成图片';
      icon($('draw'));
      update();
    }
  }

  async function exportArt(action) {
    const image = $('artImage');
    try {
      if (action === 'save') {
        if (native) native.postMessage({ action: 'savePicture', image: image.src });
        else {
          const a = document.createElement('a');
          a.href = image.src;
          a.download = 'InkPulse-' + Date.now() + (image.src.startsWith('data:image/png') ? '.png' : '.jpg');
          a.click();
        }
        return;
      }
      const target = bridge.captureVisionTarget();
      const canvas = document.createElement('canvas');
      const ratio = Math.min(1, 1900 / Math.max(image.naturalWidth, image.naturalHeight));
      canvas.width = image.naturalWidth * ratio;
      canvas.height = image.naturalHeight * ratio;
      canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
      const resp = await post('/api/vision/formulas', { images: [canvas.toDataURL()], copy: action === 'copy' });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error);
      if (action === 'copy') return say('图片已复制。');
      const width = Math.min(380, 500 * canvas.width / canvas.height);
      const result = bridge.insertVisionParts(target, [{ file: data.files[0], width,
        height: width * canvas.height / canvas.width, formula: 'InkPulse 图片' }]);
      say(result.ok ? '图片已插入。' : '无法插入，请复制图片。', !result.ok);
    } catch (err) { say(err.message || '图片导出失败。', true); }
  }

  function bind() {
    document.querySelectorAll('[data-icon]').forEach(icon);
    document.querySelectorAll('[data-tab]').forEach(b => { b.onclick = () => switchTab(b.dataset.tab); });
    document.querySelector('[data-tab="layout"]').hidden = !writer;
    $('refresh').hidden = $('full').hidden = !office;
    $('refresh').onclick = () => capture(false);
    $('full').onclick = () => capture(true);
    $('clear').onclick = () => {
      nativeSelection = false;
      setSource('', '输入文字');
      prompt.value = '';
      answer.value = '';
      last = null;
      incomplete = false;
      resultView();
      update();
      say();
      source.focus();
    };
    source.oninput = answer.oninput = update;
    $('models').onchange = () => {
      selectedProfiles[tab === 'art' ? 'art' : 'text'] = $('models').value;
      models($('models').value);
      say('下次生成使用 ' + profile.profileName + ' · ' + profile.apiOrigin);
    };
    $('submit').onclick = () => {
      if (!prompt.value.trim()) return prompt.focus();
      const active = $('actions').querySelector('.active')?.dataset.mode;
      const id = tab === 'qa' ? 'ask' : active === 'draft' ? 'draft' : 'custom';
      generate({ id, shortName: tab === 'qa' ? '问答' : '自定义', instruction: tab === 'translate' ? '翻译原文。' : '' });
    };
    prompt.onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) $('submit').click(); };
    $('retry').onclick = () => { if (last) { switchTab(last.tab); generate(last, false, true); } };
    $('stop').onclick = () => busy?.abort();
    $('more').onclick = () => { switchTab(last.tab); generate(last, true); };
    $('copy').onclick = () => copy(answer.value);
    $('bilingual').onclick = () => copy(resultSource + '\n\n' + answer.value);
    $('listen').onclick = () => read();
    $('diff').onclick = () => resultView($('changes').hidden);
    $('insert').onclick = () => write(true);
    $('replace').onclick = () => write(false);
    $('track').onchange = () => post('/api/config', { useTrackRevisions: $('track').checked });
    $('history').onclick = () => drawer(false);
    $('remember').onchange = () => remember();
    $('erase').onclick = () => { entries.length = 0; remember(); history(); };
    $('settings').onclick = () => drawer(true);
    $('dismiss').onclick = () => $('drawer').close();
    $('drawer').onclose = () => $('settingsFrame').removeAttribute('src');
    $('styleKind').onchange = $('scope').onchange = () => layout();
    $('plan').onclick = () => layout(false);
    $('apply').onclick = () => {
      try { docs.apply(util.getWpsApp(), preview); say('排版完成，请在 WPS 中核对。'); }
      catch (e) { say(e.message, true); }
      $('apply').disabled = true;
    };
    $('draw').onclick = art;
    $('insertArt').hidden = !writer;
    for (const action of ['insert','copy','save']) $(action + 'Art').onclick = () => exportArt(action);
    $('openFloating').hidden = !!native;
    $('openFloating').onclick = async () => {
      try {
        await util.showPopup();
        say('已打开独立浮窗。文档操作仍可在此窗口完成。');
      } catch (err) { say(err.message, true); }
    };
    $('pin').hidden = $('mini').hidden = !native;
    $('pin').onclick = () => native.postMessage({ action: 'pinVision', pinned: $('pin').classList.toggle('active') });
    $('mini').onclick = () => native.postMessage({ action: 'mini' });
    window.inkReplacement = ok => {
      nativeSelection = false;
      update();
      say(ok ? '已替换原选区。' : '原选区已改变或应用不支持替换，请复制结果。', !ok);
    };
    window.addEventListener('message', async e => {
      if (e.origin !== location.origin) return;
      if (e.source === $('visionFrame').contentWindow && e.data === 'inkpulse:settings') drawer(true);
      if (e.source !== $('settingsFrame').contentWindow) return;
      if (e.data === 'inkpulse:back' || e.data === 'inkpulse:saved') $('drawer').close();
      if (e.data === 'inkpulse:saved') {
        applyTheme();
        try {
          await loadConfig();
          $('visionFrame').contentWindow?.postMessage('inkpulse:reload', location.origin);
          say('已更新接口设置。');
        } catch (err) { say(err.message, true); }
      }
    });
    document.onkeydown = e => {
      if (document.querySelector('dialog[open]')) return;
      if (e.key === 'Escape') {
        if (busy) busy.abort();
        else if (native) native.postMessage({ action: 'mini' });
        else util.closeDialog();
      }
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && types.includes(tab)) $('replace').click();
    };
  }

  function applyTheme() {
    const theme = util.storageGet('inkpulse.theme') || 'system';
    const dark = theme === 'dark' || (theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
    document.body.classList.toggle('dark', dark);
    $('visionFrame').contentDocument?.body?.classList.toggle('dark', dark);
  }

  async function init() {
    bind();
    applyTheme();
    $('visionFrame').onload = applyTheme;
    matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', applyTheme);
    window.addEventListener('focus', applyTheme);
    try {
      $('remember').checked = localStorage.getItem(historyEnabled) === 'true';
      if ($('remember').checked) entries.push(...JSON.parse(localStorage.getItem(historyKey) || '[]'));
    } catch (_) { /* Session-only history. */ }
    const mode = q('mode') || 'assistant';
    const page = { summary: 'qa', ask: 'qa', fulltranslate: 'translate', vision: 'vision', art: 'art', layout: 'layout' }[mode]
      || (window.WpsAiPrompts.isTranslateMode(mode) ? 'translate' : 'write');
    layout();
    switchTab(page);
    await loadConfig();
    let auto = q('auto') !== '0' && config.autoRunOnOpen;
    if (q('quick') && q('quick') !== 'manual') {
      const resp = await util.apiFetch('/api/quick-session/' + encodeURIComponent(q('quick')));
      if (!resp.ok && floatingReader && mode === 'read') return read(true, true);
      if (!resp.ok) return say('取词会话已过期，请粘贴文字。', true);
      const data = await resp.json();
      const verified = data.captureStatus === 'captured' && !data.needsConfirm;
      if (!verified && floatingReader && mode === 'read') return read(true, true);
      setSource(data.text, verified ? data.sourceApp : '剪贴板 · 待确认');
      unconfirmedClipboard = floatingReader && !verified;
      nativeSelection = !!native && !!window.inkCanReplace && verified && !!data.text;
      if (!verified) {
        say('未获取新选区，请先核对剪贴板内容，再选择操作。');
        return;
      }
    } else if (office && !['vision','art','layout'].includes(mode)) {
      const full = ['fullread','fulltranslate','summary','ask'].includes(mode);
      if (!capture(full)) {
        if (full || !['assistant','draft','custom'].includes(mode)) return;
        setSource('', '输入文字');
        say('可以直接在底部输入写作要求。');
      }
      if (full) auto = false;
    } else auto = false;
    if (['read','fullread'].includes(mode)) return read(true);
    if (mode === 'draft') { $('actions').querySelector('[data-mode="draft"]').click(); return; }
    if (mode === 'fulltranslate') return say('已读取全文。选择翻译方向后，将发送全文。');
    if (mode === 'summary') return say('已读取全文。点击「总结要点」将发送全文。');
    if (mode === 'custom') { prompt.focus(); return; }
    const item = group().find(p => p.id === mode);
    if (item && auto && source.value.trim() && mode !== 'ask') generate(item);
  }
  init().catch(e => say(e.message, true));
})();
