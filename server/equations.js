'use strict';

const { execFile } = require('child_process');
const { randomUUID } = require('crypto');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const run = require('util').promisify(execFile);

async function makeEquationDoc(formulas) {
  if (!Array.isArray(formulas) || !formulas.length || formulas.length > 30 ||
      formulas.some(s => typeof s !== 'string' || !s.trim() || s.length > 16384)) {
    throw new Error('请提供 1 至 30 个完整公式。');
  }
  // launchd does not inherit the interactive shell's PATH.
  const bins = ['.local/bin', '/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin'];
  let pandoc;
  for (const dir of bins) {
    const bin = path.resolve(os.homedir(), dir, 'pandoc');
    if (await fs.access(bin, 1).then(() => true, () => false)) { pandoc = bin; break; }
  }
  if (!pandoc) throw new Error('可编辑公式需要 Pandoc 3，请安装后重试（brew install pandoc）。');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'inkpulse-math-'));
  try {
    // Treat OCR as math only. No Markdown, file references or shell interpolation.
    const blocks = formulas.map(source => ({
      t: 'Para', c: [{ t: 'Math', c: [{ t: 'DisplayMath' }, source] }]
    }));
    await fs.writeFile(path.join(dir, 'input.json'), JSON.stringify({
      'pandoc-api-version': [1, 23, 1], meta: {}, blocks
    }), { mode: 0o600 });
    const opts = { cwd: dir, timeout: 10000, maxBuffer: 4 * 1024 * 1024 };
    await run(pandoc, ['--sandbox', '--fail-if-warnings', '-f', 'json', '-t', 'docx',
      '-o', 'math.docx', 'input.json'], opts);
    const { stdout } = await run('/usr/bin/unzip', ['-p', 'math.docx', 'word/document.xml'], opts);
    if (stdout.split('<m:oMath>').length !== formulas.length + 1 || !stdout.includes('<m:t>')) throw new Error();
    return await fs.readFile(path.join(dir, 'math.docx'), 'base64');
  } catch {
    throw new Error('无法转换为可编辑公式，请检查源码或将复杂公式拆开重试。');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

// The standalone WKWebView cannot call WPS APIs. Only an authenticated Writer
// add-in can receive the generated document. Never queue a copy for a later session.
function equationRelay(sendJson) {
  const listeners = new Set();
  let pending;
  function listen(res) {
    listeners.add(res);
    const timer = setTimeout(() => sendJson(res, 200, {}), 24000);
    res.once('close', () => { clearTimeout(timer); listeners.delete(res); });
  }
  function finish(id, copied) {
    if (!pending || pending.id !== id) return;
    const { res, timer } = pending;
    pending = null;
    clearTimeout(timer);
    if (copied === true) sendJson(res, 200, { copied: true });
    else sendJson(res, 409, { error: 'WPS 未确认复制，请在 WPS 文字中打开「文档窗口」后重试。' });
  }
  function copy(res, docx) {
    const receiver = listeners.values().next().value;
    if (pending || !receiver) {
      return sendJson(res, 409, { error: pending ? '正在复制，请稍后重试。' :
        '请先在 WPS 文字中打开 InkPulse → 文档窗口，保持打开后再复制。' });
    }
    listeners.delete(receiver);
    const id = randomUUID();
    pending = { id, res, timer: setTimeout(() => finish(id, false), 12000) };
    sendJson(receiver, 200, { id, docx, expires: Date.now() + 10000 });
  }
  return { listen, copy, finish };
}

module.exports = { makeEquationDoc, equationRelay };
