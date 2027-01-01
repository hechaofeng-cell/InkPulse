(function (global) {
  'use strict';

  const util = global.WpsAiUtil;
  const dialog = document.getElementById('reader');
  const get = name => document.getElementById('read' + name);
  const target = get('Target'), voice = get('Voice'), speed = get('Speed');
  const content = get('Text');
  const status = get('Status'), play = get('Play'), stop = get('Stop');
  let standalone, texts, request, index;
  const input = get('Input'), edit = get('Edit');
  const manual = () => target.value === 'manual';

  function showEditor() {
    if (!manual()) return;
    input.hidden = false;
    content.hidden = edit.hidden = true;
    get('Hide').disabled = get('Prev').disabled = get('Next').disabled = true;
    play.disabled = !input.value.trim();
    status.textContent = play.disabled ? '等待输入' : input.value.length + ' 字符';
  }
  if (input) {
    input.oninput = showEditor;
    edit.onclick = () => { reset(); input.focus(); };
  }

  function split(text) {
    const parts = [];
    // Start playback quickly, then synthesize longer passages.
    let limit = 64;
    while (text.length > limit) {
      const head = text.slice(0, limit);
      const sentences = [...head.matchAll(/[。！？!?；;\r\n]\s*|\.\s+/g)];
      const last = sentences.pop() || [...head.matchAll(/[，、,：:]|\s+/g)].pop();
      let end = last && last.index >= limit / 3 ? last.index + last[0].length : limit;
      if (/[\uD800-\uDBFF]/.test(head[end - 1])) end--;
      parts.push(text.slice(0, end));
      text = text.slice(end);
      limit = 180;
    }
    parts.push(text);
    return parts.filter(part => part.trim());
  }

  // A single audio context keeps the user's playback permission across chunks.
  let context, current, pending, paused;

  function reset(message = '') {
    request?.abort();
    request = pending = null;
    if (current) {
      current.onended = null;
      current.stop();
      current = null;
    }
    paused = false;
    content.querySelector('.current')?.classList.remove('current');
    index = 0;
    if (get('Progress')) get('Progress').value = 0;
    status.textContent = message;
    play.textContent = '开始朗读';
    play.disabled = !content.children.length;
    stop.disabled = true;
    if (manual()) {
      showEditor();
      if (message) status.textContent = message;
    }
  }

  function fill(text) {
    content.textContent = '';
    for (const part of split(text)) {
      const span = document.createElement('span');
      span.textContent = part;
      content.appendChild(span);
    }
    content.scrollTop = 0;
  }

  function render() {
    if (input && target.options.length > 2) {
      input.hidden = edit.hidden = true;
      content.hidden = false;
      get('Hide').disabled = get('Prev').disabled = get('Next').disabled = false;
      if (manual()) {
        reset();
        input.focus();
        return;
      }
    }
    const text = texts[target.value];
    fill(text);
    reset(text ? `${text.length} 字符` : '未读取到文字，请重新选择。');
  }

  async function prepare(part, signal) {
    const text = part.textContent;
    const selected = voice.value === 'auto' ? (/[\u3400-\u9fff]/.test(text) ? 'siri-zh' : 'siri-us') : voice.value;
    try {
      const resp = await util.apiFetch('/api/speech', {
        method: 'POST', signal, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, voice: selected })
      });
      if (!resp.ok && voice.value === 'auto' && selected.startsWith('siri-') && !signal.aborted) {
        const fallback = selected === 'siri-zh' ? 'Tingting' : 'Samantha';
        get('Notice').textContent = 'Siri 暂不可用，本段使用本机系统语音。';
        const system = await util.apiFetch('/api/speech', {
          method: 'POST', signal, headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text, voice: fallback })
        });
        if (!system.ok) throw new Error((await system.json()).error);
        return { buffer: await context.decodeAudioData(await system.arrayBuffer()) };
      }
      if (!resp.ok) throw new Error((await resp.json()).error);
      const bytes = await resp.arrayBuffer();
      if (!signal.aborted) return { buffer: await context.decodeAudioData(bytes) };
    } catch (error) {
      // Report a failed prefetch only after the current passage has finished.
      return { error };
    }
  }

  function updatePlayback() {
    if (get('Progress')) {
      get('Progress').max = content.children.length;
      get('Progress').value = index + 1;
    }
    const progress = `${index + 1} / ${content.children.length}`;
    if (paused || context.state !== 'running') {
      play.textContent = paused ? '继续' : '播放';
      status.textContent = paused ? '已暂停' : '点击播放，连续朗读全部选文';
    } else {
      play.textContent = '暂停';
      status.textContent = (current ? '正在朗读 · ' : '正在合成 · ') + progress;
    }
  }

  async function next() {
    const part = content.children[index];
    if (!part) {
      if (get('Loop')?.checked && index) { index = 0; return next(); }
      reset('朗读完毕');
      if (get('Progress')) get('Progress').value = content.children.length;
      return;
    }
    const { signal } = request;
    updatePlayback();
    const result = await (pending || prepare(part, signal));
    if (signal.aborted) return;
    if (result.error) return reset(result.error.message || '朗读失败，请检查本地服务。');

    content.querySelector('.current')?.classList.remove('current');
    part.classList.add('current');
    part.scrollIntoView({ block: 'nearest' });
    current = context.createBufferSource();
    current.buffer = result.buffer;
    current.playbackRate.value = Number(speed.value);
    current.connect(context.destination);
    current.onended = () => {
      if (signal.aborted) return;
      current = null;
      index++;
      next();
    };
    current.start();
    updatePlayback();
    // Keep at most one extra passage in memory, even for a whole chapter.
    const following = part.nextElementSibling;
    pending = following ? prepare(following, signal) : null;
  }

  function start() {
    if (manual()) {
      if (!input.value.trim()) return;
      fill(input.value.trim());
      input.hidden = true;
      content.hidden = edit.hidden = false;
      get('Hide').disabled = get('Prev').disabled = get('Next').disabled = false;
    }
    if (!context) {
      const AudioContext = global.AudioContext || global.webkitAudioContext;
      if (!AudioContext) return reset('当前窗口不支持连续播放，请更新 WPS。');
      context = new AudioContext();
      context.onstatechange = () => { if (request) updatePlayback(); };
    }
    request = new AbortController();
    stop.disabled = false;
    if (context.state !== 'running') context.resume().catch(() => {});
    next();
  }

  play.onclick = () => {
    if (!request) return start();
    paused = !paused && context.state === 'running';
    const action = paused ? context.suspend() : context.resume();
    updatePlayback();
    action.catch(() => reset('无法切换播放状态，请重新开始朗读。'));
  };
  stop.onclick = () => reset('已停止');
  target.onchange = render;
  voice.onchange = render;
  speed.onchange = () => { if (current) current.playbackRate.value = Number(speed.value); };
  let background = false;
  if (get('Hide')) {
    get('Hide').onclick = () => { background = true; dialog.close(); };
    for (const [id, step] of [['Prev', -1], ['Next', 1]]) {
      get(id).onclick = () => {
        const jump = Math.max(0, Math.min(content.children.length - 1, index + step));
        if (!content.children.length) return;
        reset();
        index = jump;
        start();
      };
    }
  }
  global.resumeReader = () => {
    if (!background || !request) return false;
    background = false;
    dialog.showModal();
    return true;
  };
  get('Close').onclick = () => dialog.close();
  dialog.onclose = () => {
    if (background) return;
    reset();
    if (context) {
      context.onstatechange = null;
      context.close();
      context = null;
    }
    if (standalone) util.closeDialog();
  };
  global.addEventListener('pagehide', () => reset());

  global.openReader = (source, result, direct, options = {}) => {
    background = false;
    get('Notice').textContent = '朗读在这台 Mac 上完成，无需 API 密钥。';
    standalone = direct;
    texts = { source: (source || '').trim(), result: (result || '').trim() };
    target.options[1].disabled = !texts.result;
    target.value = texts.result ? 'result' : 'source';
    if (options.editable && input) {
      if (target.options.length === 2) target.add(new Option('粘贴输入', 'manual'));
      target.options[0].disabled = !texts.source;
      if (options.manual || (!texts.source && !texts.result)) target.value = 'manual';
    }
    target.classList.toggle('hidden', !texts.result && !options.editable);
    voice.value = 'auto';
    dialog.showModal();
    render();
    if (!manual() && !play.disabled) start();
  };
})(window);
