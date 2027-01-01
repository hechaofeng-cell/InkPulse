'use strict';

const assert = require('assert');
const { execFileSync } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const {
  normalizeChatEndpoint,
  normalizeModelsEndpoint,
  isSameCredentialOrigin,
  isSensitiveHeaderName,
  resolveCustomHeadersForOrigin,
  loadConfig,
  saveConfig,
  toPublicConfig
} = require('../server/config-store');
const { createServer, attachAutoExitWatcher, TOKEN_HEADER } = require('../server/index');
const { evaluateCompletionStatus } = require('../server/llm-proxy');
const Diff = require('../addon/js/diff');
const Bridge = require('../addon/js/wps-bridge');
const QuickActions = require('../scripts/install-quick-actions');

const ROOT = path.resolve(__dirname, '..');

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ✗ ${name}`);
    console.error(`    ${err.stack || err.message}`);
    if (err && err.cause) console.error(`    Cause:`, err.cause);
  }
}

function createMockWpsApp(docText, selStart, selEnd, docMeta = {}) {
  let content = docText;
  let lastSelected = null;
  let curSelStart = selStart;
  let curSelEnd = selEnd;

  function makeRange(start, end) {
    return {
      get Start() {
        return start;
      },
      get End() {
        return end;
      },
      get Text() {
        return content.slice(start, end);
      },
      set Text(val) {
        content = content.slice(0, start) + val + content.slice(end);
        end = start + val.length;
      },
      InsertAfter(val) {
        content = content.slice(0, end) + val + content.slice(end);
        end += val.length;
      },
      Select() {
        lastSelected = [start, end];
      }
    };
  }

  const doc = {
    Name: docMeta.Name || '测试文档.docx',
    FullName: docMeta.FullName || '/tmp/测试文档.docx',
    Path: docMeta.Path || '/tmp',
    TrackRevisions: false,
    trackHistory: [],
    get Content() {
      return { Start: 0, End: content.length };
    },
    Range(s, e) {
      return makeRange(s, e);
    },
    _getContent() {
      return content;
    },
    _setContent(next) {
      content = next;
    },
    _getLastSelected() {
      return lastSelected;
    }
  };

  let trackVal = false;
  Object.defineProperty(doc, 'TrackRevisions', {
    get() {
      return trackVal;
    },
    set(v) {
      trackVal = Boolean(v);
      doc.trackHistory.push(trackVal);
    }
  });

  const paraStart = content.lastIndexOf('\r', Math.max(0, selStart - 1)) + 1;
  const nextCr = content.indexOf('\r', selStart);
  const paraEnd = nextCr >= 0 ? nextCr + 1 : content.length;

  return {
    ActiveDocument: doc,
    Selection: {
      get Range() {
        return makeRange(curSelStart, curSelEnd);
      },
      _setSelection(s, e) {
        curSelStart = s;
        curSelEnd = e;
      },
      Paragraphs: {
        Count: 1,
        Item() {
          return { Range: makeRange(paraStart, paraEnd) };
        }
      }
    }
  };
}

function createMockTextRange(initial) {
  let text = initial;
  return {
    Start: 1,
    get Length() {
      return text.length;
    },
    get Text() {
      return text;
    },
    set Text(v) {
      text = v;
    },
    InsertAfter(v) {
      text += v;
    },
    Characters(start, len) {
      const s = start - 1;
      return {
        get Text() {
          return text.slice(s, s + len);
        },
        set Text(v) {
          text = text.slice(0, s) + v + text.slice(s + len);
        }
      };
    }
  };
}

async function run() {
  console.log('\n[1/5] URL 规范化、配置存储与凭据脱敏测试');

  await test('normalizeChatEndpoint handles base URLs, versioned URLs, full URLs, and #raw', () => {
    assert.strictEqual(
      normalizeChatEndpoint('https://api.deepseek.com/v1'),
      'https://api.deepseek.com/v1/chat/completions'
    );
    assert.strictEqual(
      normalizeChatEndpoint('https://api.deepseek.com/'),
      'https://api.deepseek.com/v1/chat/completions'
    );
    assert.strictEqual(
      normalizeChatEndpoint('https://open.bigmodel.cn/api/paas/v4/'),
      'https://open.bigmodel.cn/api/paas/v4/chat/completions'
    );
    assert.strictEqual(
      normalizeChatEndpoint('https://dashscope.aliyuncs.com/compatible-mode/v1'),
      'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions'
    );
    assert.strictEqual(
      normalizeChatEndpoint('https://gateway.example.com/v1/chat/completions'),
      'https://gateway.example.com/v1/chat/completions'
    );
    assert.strictEqual(
      normalizeChatEndpoint('https://gateway.example.com/my-custom-route#raw'),
      'https://gateway.example.com/my-custom-route'
    );
    assert.throws(() => normalizeChatEndpoint(''), /填写大模型 API URL/);
    assert.throws(() => normalizeChatEndpoint('ftp://bad.host/v1'), /http:\/\/ 或 https:\/\//);

    assert.strictEqual(
      normalizeModelsEndpoint('https://token.sensenova.cn/v1/chat/completions'),
      'https://token.sensenova.cn/v1/models'
    );
    assert.strictEqual(
      normalizeModelsEndpoint('https://api.deepseek.com/v1'),
      'https://api.deepseek.com/v1/models'
    );

    assert.strictEqual(isSameCredentialOrigin('https://api.deepseek.com/v1', 'https://api.deepseek.com/v2'), true);
    assert.strictEqual(isSameCredentialOrigin('https://api.deepseek.com/v1', 'https://evil.example/v1'), false);
    assert.strictEqual(isSameCredentialOrigin('http://127.0.0.1:8000/v1', 'http://127.0.0.1:9000/v1'), false);
  });

  await test('config-store persists config with 0600 permissions and redacts apiKey & sensitive customHeaders', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wps-ai-test-'));
    const cfgPath = path.join(tmpDir, 'config.json');

    const saved = saveConfig(
      {
        apiUrl: 'https://custom.llm.local/v1',
        apiKey: 'sk-secret-1234567890abcd',
        model: 'my-custom-model',
        temperature: 0.3,
        customHeaders: {
          'X-Org-Token': 'org-secret-9999',
          Authorization: 'Bearer extra-top-secret',
          'X-Client-App': 'InkPulse'
        }
      },
      cfgPath
    );
    assert.strictEqual(saved.model, 'my-custom-model');

    const loaded = loadConfig(cfgPath);
    assert.strictEqual(loaded.apiKey, 'sk-secret-1234567890abcd');
    assert.strictEqual(loaded.customHeaders['X-Org-Token'], 'org-secret-9999');

    const pub = toPublicConfig(loaded);
    assert.strictEqual(pub.apiKey, '');
    assert.strictEqual(pub.hasApiKey, true);
    assert.strictEqual(pub.maskedApiKey, 'sk-s••••abcd');
    assert.strictEqual(pub.resolvedEndpoint, 'https://custom.llm.local/v1/chat/completions');
    // Sensitive headers MUST be redacted in public view; non-sensitive remain intact
    assert.strictEqual(isSensitiveHeaderName('X-Org-Token'), true);
    assert.strictEqual(isSensitiveHeaderName('X-Client-App'), false);
    assert.strictEqual(pub.customHeaders['X-Org-Token'], 'org-••••9999');
    assert.strictEqual(pub.customHeaders.Authorization, 'Bear••••cret');
    assert.strictEqual(pub.customHeaders['X-Client-App'], 'InkPulse');
    assert.strictEqual(pub.hasSensitiveCustomHeaders, true);

    // Same-origin save preserves masked sensitive header; cross-origin save drops it
    const sameOriginResolved = resolveCustomHeadersForOrigin({
      savedHeaders: loaded.customHeaders,
      savedApiUrl: loaded.apiUrl,
      incomingHeaders: pub.customHeaders,
      targetApiUrl: 'https://custom.llm.local/v2'
    });
    assert.strictEqual(sameOriginResolved['X-Org-Token'], 'org-secret-9999');
    assert.strictEqual(sameOriginResolved['X-Client-App'], 'InkPulse');

    const crossOriginResolved = resolveCustomHeadersForOrigin({
      savedHeaders: loaded.customHeaders,
      savedApiUrl: loaded.apiUrl,
      incomingHeaders: pub.customHeaders,
      targetApiUrl: 'https://attacker.example/v1'
    });
    assert.strictEqual(crossOriginResolved['X-Org-Token'], undefined);
    assert.strictEqual(crossOriginResolved.Authorization, undefined);
    assert.strictEqual(crossOriginResolved['X-Client-App'], 'InkPulse');

    const mode = fs.statSync(cfgPath).mode & 0o777;
    assert.strictEqual(mode, 0o600);

    // Simulate legacy config file with only old rewrite presets -> newly shipped translate presets auto-merged
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({
        apiUrl: 'https://custom.llm.local/v1',
        apiKey: 'sk-old',
        model: 'demo',
        presets: [{ id: 'polish', name: '智能润色', shortName: '润色', instruction: '润色' }]
      }),
      'utf8'
    );
    const migrated = loadConfig(cfgPath);
    const ids = migrated.presets.map((p) => p.id);
    assert.ok(ids.includes('translate') && ids.includes('zh2en') && ids.includes('en2zh'));

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  console.log('\n[2/5] 中英文 Diff 对比引擎与长文本硬上限测试');

  await test('Diff accurately reconstructs original and revised mixed Chinese/English text', () => {
    const orig = '我觉得这个WPS插件方案整体来说比较可以，建议延期1 week交付。';
    const rev = '该WPS插件方案整体可行，建议将交付时间顺延1 week以确保质量。';
    const ops = Diff.computeDiff(orig, rev);

    const rebuiltOrig = ops
      .filter((o) => o.type !== 'insert')
      .map((o) => o.text)
      .join('');
    const rebuiltRev = ops
      .filter((o) => o.type !== 'delete')
      .map((o) => o.text)
      .join('');

    assert.strictEqual(rebuiltOrig, orig);
    assert.strictEqual(rebuiltRev, rev);

    const summary = Diff.summarizeDiff(ops);
    assert.strictEqual(summary.changed, true);
    assert.ok(summary.added > 0 && summary.removed > 0);
  });

  await test('Diff returns changed=false for identical text', () => {
    const ops = Diff.computeDiff('完全一样的句子。', '完全一样的句子。');
    assert.strictEqual(ops.length, 1);
    assert.strictEqual(ops[0].type, 'equal');
    assert.strictEqual(Diff.summarizeDiff(ops).changed, false);
  });

  await test('Diff enforces hard memory cap on 2,500-line text with fast lossless linear fallback', () => {
    const origLines = [];
    const revLines = [];
    for (let i = 0; i < 2500; i++) {
      origLines.push(`第 ${i} 行原始段落内容，包含一些需要润色的表述 ${i % 7}.`);
      revLines.push(i % 5 === 0 ? origLines[i] : `第 ${i} 行润色后的专业表达，结构更加紧凑 ${i % 11}.`);
    }
    const orig = origLines.join('\n');
    const rev = revLines.join('\n');

    const t0 = Date.now();
    const res = Diff.computeDiffWithMeta(orig, rev);
    const elapsed = Date.now() - t0;

    assert.strictEqual(res.degraded, true);
    assert.strictEqual(res.granularity, 'linear');
    assert.ok(elapsed < 1000, `2500-line diff took too long: ${elapsed}ms`);

    const rebuiltOrig = res.ops.filter((o) => o.type !== 'insert').map((o) => o.text).join('');
    const rebuiltRev = res.ops.filter((o) => o.type !== 'delete').map((o) => o.text).join('');
    assert.strictEqual(rebuiltOrig, orig);
    assert.strictEqual(rebuiltRev, rev);
  });

  console.log('\n[3/5] WPS / PPT 选区读取与防串写安全写回桥接测试');

  await test('WPS bridge protects trailing \\r paragraph break and table \\u0007 marker', () => {
    const a1 = Bridge.analyzeWpsRawText('第一段内容。\r');
    assert.strictEqual(a1.cleanText, '第一段内容。');
    assert.strictEqual(a1.trimRightCount, 1);

    const a2 = Bridge.analyzeWpsRawText('单元格文字\r\u0007');
    assert.strictEqual(a2.cleanText, '单元格文字');
    assert.strictEqual(a2.trimRightCount, 2);

    const a3 = Bridge.analyzeWpsRawText('第一段\r第二段\r');
    assert.strictEqual(a3.cleanText, '第一段\n第二段');
    assert.strictEqual(a3.trimRightCount, 1);
    assert.strictEqual(Bridge.toWpsWriteText('改写一\n改写二'), '改写一\r改写二');
  });

  await test('Vision lays out numbered OCR rows and copies separate equations together', () => {
    const { displaySource, splitResult } = require('../addon/js/formula');
    const rows = '\\begin{aligned}a&=b\\tag{1}\\\\c&=d\\tag{2}\\end{aligned}';
    assert.strictEqual(displaySource(rows),
      '\\begin{aligned}a&=b\\qquad (1)\\\\c&=d\\qquad (2)\\end{aligned}');
    assert.strictEqual(displaySource('x\\tag*{A}'), 'x\\qquad {A}');
    const parts = splitResult('$$a$$\n$$b$$', 'formula').filter(p => p.formula);
    assert.deepStrictEqual(parts.map(p => p.formula), ['a', 'b']);
  });

  await test('Equation relay requires a live Writer and matching copy confirmation', async () => {
    const { equationRelay, makeEquationDoc } = require('../server/equations');
    const { EventEmitter } = require('events');
    const relay = equationRelay((res, code, body) => {
      Object.assign(res, {code, body});
      res.emit('close');
    });
    const writer = new EventEmitter();
    const popup = new EventEmitter();
    relay.copy(popup, 'doc');
    assert.strictEqual(popup.code, 409);
    relay.listen(writer);
    relay.copy(popup, 'doc');
    assert.strictEqual(writer.body.docx, 'doc');
    relay.finish('wrong-id', true);
    assert.strictEqual(popup.code, 409);
    relay.finish(writer.body.id, true);
    assert.deepStrictEqual(popup.body, {copied: true});
    relay.listen(writer);
    relay.copy(popup, 'doc');
    relay.finish(writer.body.id, false);
    assert.strictEqual(popup.code, 409);
    await assert.rejects(makeEquationDoc(['']), /完整公式/);
    await assert.rejects(makeEquationDoc(Array(31).fill('a')), /完整公式/);
  });

  await test('Writer copies only the temporary equation range and cleans up on failure', async () => {
    const ops = [];
    const doc = {
      Name: 'inkpulse-test.docx', Content: { End: 12 },
      Range(a, b) { return { Copy() { ops.push([a, b]); } }; },
      Close(save) { ops.push(['close', save]); }
    };
    const window = {
      WpsAiUtil: {
        getHostType: () => 'wps',
        getWpsApp: () => ({ Documents: { Open: () => doc } }),
        apiFetch: async () => ({ ok: true, json: async () => ({docx: 'UEs='}) })
      },
      wps: { Env: { GetTempPath: () => '/tmp' }, FileSystem: {
        writeAsBinaryString: (file, data) => ops.push(data),
        Remove: file => ops.push(file)
      } }
    };
    require('vm').runInNewContext(fs.readFileSync(path.join(__dirname, '../addon/js/equations.js'), 'utf8'),
      {window, crypto: {randomUUID: () => 'test'}, atob});
    await window.InkEquations.copy(['x']);
    assert.deepStrictEqual(ops, ['PK', [0, 11], ['close', 0], '/tmp/inkpulse-test.docx']);
    doc.Content.End = 1;
    await assert.rejects(window.InkEquations.copy(['x']), /无法复制/);
    assert.deepStrictEqual(ops.slice(-2), [['close', 0], '/tmp/inkpulse-test.docx']);
  });

  await test('Vision separates mixed math, embeds pictures and rejects stale write targets', () => {
    const { splitResult } = require('../addon/js/formula');
    const eq = String.raw`\begin{aligned}a&=b\\c&=d\end{aligned}`;
    const parts = splitResult('前' + eq + '后', 'auto');
    assert.deepStrictEqual(parts, [{text:'前'}, {formula:eq}, {text:'后'}]);
    assert.deepStrictEqual(splitResult('公式 $x$。', 'translate'), [{text:'公式 '},{formula:'x'},{text:'。'}]);
    assert.deepStrictEqual(splitResult('a $x$', 'text'), [{text:'a $x$'}]);
    const app = createMockWpsApp('原文', 0, 1);
    const snapshot = Bridge.captureVisionTarget(app);
    Object.assign(parts[1], {file:'sample.png',width:100,height:30});
    const shape = {};
    app.ActiveDocument.InlineShapes = { AddPicture(file, link, save, range) {
      assert.deepStrictEqual([file, link, save, range.Start, range.End], ['sample.png', false, true, 1, 1]);
      range.InsertAfter('图');
      return shape;
    }};
    assert.ok(Bridge.insertVisionParts(snapshot, parts, app).ok);
    assert.strictEqual(shape.AlternativeText, eq);
    assert.strictEqual(app.ActiveDocument._getContent(), '原前图后文');
    app.Selection._setSelection(0,0);
    assert.ok(!Bridge.insertVisionParts(snapshot, parts, app).ok);
  });

  await test('Vision insertion preserves selection and refuses changed cursors or documents', () => {
    const app = createMockWpsApp('原文内容', 0, 2);
    const target = Bridge.captureVisionTarget(app);
    assert.ok(Bridge.insertVisionResult(target, 'A\nB', app).ok);
    assert.strictEqual(app.ActiveDocument._getContent(), '原文A\rB内容');
    app.Selection._setSelection(1, 1);
    assert.ok(!Bridge.insertVisionResult(target, '错误', app).ok);
    const cursor = Bridge.captureVisionTarget(app);
    assert.ok(Bridge.insertVisionResult(cursor, '公式', app).ok);
    app.ActiveDocument.FullName = '/tmp/another.docx';
    assert.ok(!Bridge.insertVisionResult(cursor, '错误', app).ok);
    assert.strictEqual(app.ActiveDocument._getContent(), '原公式文A\rB内容');
  });

  await test('captureSelection trims trailing \\r and applyReplacement preserves following paragraph', () => {
    const docText = '前文介绍。\r这段话写得不太通顺。\r后文总结。\r';
    const start = docText.indexOf('这段话');
    const end = docText.indexOf('后文总结');
    const mockApp = createMockWpsApp(docText, start, end);

    const snap = Bridge.captureSelection(mockApp);
    assert.strictEqual(snap.ok, true);
    assert.strictEqual(snap.sourceType, 'selection');
    assert.strictEqual(snap.text, '这段话写得不太通顺。');
    assert.strictEqual(snap.trimRightCount, 1);
    assert.strictEqual(snap.contextBefore, '前文介绍。');
    assert.strictEqual(snap.contextAfter, '后文总结。');

    const applied = Bridge.applyReplacement(snap, '本段表述已润色得更为流畅。', { useTrackRevisions: true }, mockApp);
    assert.strictEqual(applied.ok, true);
    assert.strictEqual(applied.mode, 'track_revisions');
    assert.strictEqual(mockApp.ActiveDocument._getContent(), '前文介绍。\r本段表述已润色得更为流畅。\r后文总结。\r');
    assert.deepStrictEqual(mockApp.ActiveDocument.trackHistory, [true, false]);
    assert.strictEqual(mockApp.ActiveDocument.TrackRevisions, false);
  });

  await test('captureSelection falls back to current paragraph when cursor is collapsed', () => {
    const docText = '标题\r这是一句需要优化的正文。\r结尾\r';
    const cursorPos = docText.indexOf('需要');
    const mockApp = createMockWpsApp(docText, cursorPos, cursorPos);

    const snap = Bridge.captureSelection(mockApp);
    assert.strictEqual(snap.ok, true);
    assert.strictEqual(snap.sourceType, 'paragraph');
    assert.strictEqual(snap.text, '这是一句需要优化的正文。');

    const inserted = Bridge.insertBelow(snap, '这是一句优化后的正文。', mockApp);
    assert.strictEqual(inserted.ok, true);
    assert.strictEqual(
      mockApp.ActiveDocument._getContent(),
      '标题\r这是一句需要优化的正文。\r这是一句优化后的正文。\r结尾\r'
    );
  });

  await test('Writer writeback aborts when document switches or original range changes (no unsafe selection fallback)', () => {
    const docText = '第一段原文。\r第二段重要内容。\r';
    const start = 0;
    const end = '第一段原文。'.length;
    const appA = createMockWpsApp(docText, start, end, {
      Name: '文档A.docx',
      FullName: '/docs/文档A.docx'
    });

    const snap = Bridge.captureSelection(appA);
    assert.strictEqual(snap.ok, true);

    // Case 1: User switched active document to Document B (even if same text exists at same range!)
    const appB = createMockWpsApp(docText, start, end, {
      Name: '文档B.docx',
      FullName: '/docs/文档B.docx'
    });
    const resDocChanged = Bridge.applyReplacement(snap, '新内容', {}, appB);
    assert.strictEqual(resDocChanged.ok, false);
    assert.strictEqual(resDocChanged.reason, 'DOC_CHANGED');
    assert.strictEqual(appB.ActiveDocument._getContent(), docText);

    const insDocChanged = Bridge.insertBelow(snap, '新内容', appB);
    assert.strictEqual(insDocChanged.ok, false);
    assert.strictEqual(insDocChanged.reason, 'DOC_CHANGED');

    // Case 2: Same document, original range was edited AND cursor moved to paragraph 2
    appA.ActiveDocument._setContent('已被改掉的开头。\r第二段重要内容。\r');
    const p2Start = appA.ActiveDocument._getContent().indexOf('第二段重要内容。');
    appA.Selection._setSelection(p2Start, p2Start + '第二段重要内容。'.length);

    const resRangeChanged = Bridge.applyReplacement(snap, '绝不能误覆盖第二段', {}, appA);
    assert.strictEqual(resRangeChanged.ok, false);
    assert.strictEqual(resRangeChanged.reason, 'SELECTION_CHANGED');
    assert.ok(appA.ActiveDocument._getContent().includes('第二段重要内容。'));
  });

  await test('WPP (PPT) bridge captures and replaces text selection, whole textbox, and bilingual insert', () => {
    const shapeTr = createMockTextRange('本季度业绩增长显著');
    const mockShape = {
      Id: 101,
      Name: 'TextBox 1',
      HasTextFrame: true,
      HasTable: false,
      TextFrame: { HasText: true, TextRange: shapeTr }
    };
    const slide2 = { SlideIndex: 2, SlideID: 256, Shapes: { Count: 1, Item: () => mockShape } };
    const mockPptApp = {
      ActivePresentation: {
        Name: '汇报.pptx',
        FullName: '/slides/汇报.pptx',
        Slides: { Count: 1, Item: () => slide2 }
      },
      ActiveWindow: {
        Selection: {
          Type: 2,
          SlideRange: { Count: 1, Item: () => slide2 },
          ShapeRange: { Count: 1, Item: () => mockShape }
        }
      }
    };

    assert.strictEqual(Bridge.detectHostType(mockPptApp), 'wpp');
    const shapeSnap = Bridge.captureSelection(mockPptApp);
    assert.strictEqual(shapeSnap.ok, true);
    assert.strictEqual(shapeSnap.hostType, 'wpp');
    assert.strictEqual(shapeSnap.sourceType, 'ppt_shape');
    assert.strictEqual(shapeSnap.slideId, 256);
    assert.strictEqual(shapeSnap.shapeId, 101);
    assert.strictEqual(shapeSnap.text, '本季度业绩增长显著');

    const bilingual = Bridge.insertBelow(shapeSnap, 'Quarterly performance grew significantly', mockPptApp);
    assert.strictEqual(bilingual.ok, true);
    assert.strictEqual(shapeTr.Text, '本季度业绩增长显著\rQuarterly performance grew significantly');

    // Case 2: Text slice selected inside textbox (Selection.Type === 3)
    const sliceTr = createMockTextRange('业绩增长');
    mockPptApp.ActiveWindow.Selection.Type = 3;
    mockPptApp.ActiveWindow.Selection.TextRange = sliceTr;

    const textSnap = Bridge.captureSelection(mockPptApp);
    assert.strictEqual(textSnap.ok, true);
    assert.strictEqual(textSnap.sourceType, 'ppt_text');
    assert.strictEqual(textSnap.text, '业绩增长');

    const replaced = Bridge.applyReplacement(textSnap, '核心营收大幅攀升', {}, mockPptApp);
    assert.strictEqual(replaced.ok, true);
    assert.strictEqual(sliceTr.Text, '核心营收大幅攀升');
  });

  await test('WPP (PPT) writeback never overwrites same-named textbox on another slide or modified target', () => {
    const trSlide2 = createMockTextRange('第二页的标题文字');
    const shapeSlide2 = {
      Id: 201,
      Name: 'TextBox 1',
      HasTextFrame: true,
      HasTable: false,
      TextFrame: { HasText: true, TextRange: trSlide2 }
    };
    const trSlide3 = createMockTextRange('第三页的同名文本框');
    const shapeSlide3 = {
      Id: 301,
      Name: 'TextBox 1',
      HasTextFrame: true,
      HasTable: false,
      TextFrame: { HasText: true, TextRange: trSlide3 }
    };

    const slide2 = { SlideIndex: 2, SlideID: 2002, Shapes: { Count: 1, Item: () => shapeSlide2 } };
    const slide3 = { SlideIndex: 3, SlideID: 2003, Shapes: { Count: 1, Item: () => shapeSlide3 } };
    const slides = [slide2, slide3];

    let activeSlide = slide2;
    let activeShape = shapeSlide2;
    const mockPptApp = {
      ActivePresentation: {
        Name: '年度汇报.pptx',
        FullName: '/slides/年度汇报.pptx',
        Slides: {
          Count: 2,
          Item(idx) {
            return slides[idx - 1] || null;
          },
          FindBySlideID(id) {
            return slides.find((s) => s.SlideID === id) || null;
          }
        }
      },
      ActiveWindow: {
        Selection: {
          Type: 2,
          SlideRange: { Count: 1, Item: () => activeSlide },
          ShapeRange: { Count: 1, Item: () => activeShape }
        }
      }
    };

    const snap = Bridge.captureSelection(mockPptApp);
    assert.strictEqual(snap.ok, true);

    // User switches to Slide 3 where a DIFFERENT shape also happens to be named "TextBox 1"
    activeSlide = slide3;
    activeShape = shapeSlide3;

    // Strict resolver routes safely back to Slide 2 (original SlideID & ShapeId), NEVER touching Slide 3!
    const writeRes = Bridge.applyReplacement(snap, '第二页润色后的标题', {}, mockPptApp);
    assert.strictEqual(writeRes.ok, true);
    assert.strictEqual(trSlide2.Text, '第二页润色后的标题');
    assert.strictEqual(trSlide3.Text, '第三页的同名文本框');

    // Trying to apply the old snapshot again now fails because Slide 2's text already changed
    const secondTry = Bridge.applyReplacement(snap, '不应再次写入', {}, mockPptApp);
    assert.strictEqual(secondTry.ok, false);
    assert.strictEqual(secondTry.reason, 'SELECTION_CHANGED');

    // Switching to another presentation aborts immediately
    mockPptApp.ActivePresentation.Name = '另一份PPT.pptx';
    mockPptApp.ActivePresentation.FullName = '/slides/另一份PPT.pptx';
    const wrongPres = Bridge.applyReplacement(snap, '绝不写入', {}, mockPptApp);
    assert.strictEqual(wrongPres.ok, false);
    assert.strictEqual(wrongPres.reason, 'DOC_CHANGED');
  });

  console.log('\n[4/5] ribbon.xml、publish.xml、脚本语法与静态图标资源完整性校验');

  await test('ribbon.xml supports Writer+PPT context menus, unique IDs, publish.xml has wps+wpp, and all 12 PNG icons exist', () => {
    const xml = fs.readFileSync(path.join(ROOT, 'addon', 'ribbon.xml'), 'utf8');
    assert.ok(xml.includes('http://schemas.microsoft.com/office/2009/07/customui'));
    assert.ok(xml.includes('idMso="ContextMenuText"'));
    assert.ok(xml.includes('idMso="ContextMenuTextTable"'));
    assert.ok(xml.includes('idMso="ContextMenuList"'));
    assert.ok(xml.includes('idMso="ContextMenuTextEdit"'));
    assert.ok(xml.includes('idMso="ContextMenuShape"'));
    assert.ok(xml.includes('id="btnTranslate"'));
    assert.ok(xml.includes('id="btnRead"'));
    assert.strictEqual((xml.match(/id="ctx\w+Read"/g) || []).length, 5);

    const ids = [...xml.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
    const unique = new Set(ids);
    assert.strictEqual(ids.length, unique.size, 'ribbon.xml 存在重复的控件 id');

    const publishXml = fs.readFileSync(path.join(ROOT, 'publish.xml'), 'utf8');
    assert.ok(publishXml.includes('type="wps"'), 'publish.xml 缺少 type="wps"');
    assert.ok(publishXml.includes('type="wpp"'), 'publish.xml 缺少 type="wpp"');

    const expectedIcons = [
      'read',
      'polish',
      'fix',
      'concise',
      'formal',
      'academic',
      'expand',
      'translate',
      'zh2en',
      'en2zh',
      'custom',
      'settings'
    ];
    for (const name of expectedIcons) {
      const p = path.join(ROOT, 'addon', 'images', `${name}.png`);
      assert.ok(fs.existsSync(p), `Missing icon ${p}`);
      const buf = fs.readFileSync(p);
      assert.deepStrictEqual(
        buf.subarray(0, 8),
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        `${name}.png 不是合法 PNG`
      );
    }

    // Validate bash syntax of shell scripts and clipboard changeCount guard
    for (const sh of ['install-mac.sh', 'uninstall-mac.sh', 'install-popup-app.sh', 'quick-trigger.sh']) {
      execFileSync('bash', ['-n', path.join(ROOT, 'scripts', sh)]);
    }
    const quickTriggerSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'quick-trigger.sh'), 'utf8');
    assert.ok(quickTriggerSrc.includes('Applications/InkPulse.app'));
    assert.ok(quickTriggerSrc.includes('open -n -g "$POPUP_APP" --args --session-query'));
    assert.ok(!quickTriggerSrc.includes('nohup "$POPUP_BIN"'));
    assert.ok(quickTriggerSrc.includes('changeCount'), 'quick-trigger.sh 应校验剪贴板 changeCount');
    assert.ok(quickTriggerSrc.includes('NSUTF8StringEncoding'), 'quick-trigger.sh 应强制以 UTF-8 读取剪贴板防止 Automator 乱码');
    assert.ok(quickTriggerSrc.includes('X-InkPulse-Token'), 'quick-trigger.sh 应携带会话认证头');

    // Validate macOS Quick Action workflow generation in temp directory
    const tmpSvc = fs.mkdtempSync(path.join(os.tmpdir(), 'wps-ai-svc-'));
    try {
      const installed = QuickActions.install(tmpSvc);
      assert.strictEqual(installed.length, 5);
      assert.ok(installed.some(file => file.includes('截图识别')));
      for (const wfDir of installed) {
        const info = fs.readFileSync(path.join(wfDir, 'Contents', 'Info.plist'), 'utf8');
        const doc = fs.readFileSync(path.join(wfDir, 'Contents', 'document.wflow'), 'utf8');
        assert.ok(info.includes('runWorkflowAsService'));
        assert.ok(doc.includes('quick-trigger.sh'));
      }
    } finally {
      fs.rmSync(tmpSvc, { recursive: true, force: true });
    }
  });

  console.log('\n[5/5] 本地服务鉴权、防密钥转发、SSE 不完整检测与自动退出端到端测试');

  await test('Mac ribbon uses built-in icon names and a dedicated floating app action', () => {
    let opened = 0;
    const window = { WpsAiUtil: { showPopup: async () => { opened++; } } };
    require('vm').runInNewContext(fs.readFileSync(path.join(ROOT, 'addon/js/ribbon.js'), 'utf8'), { window });
    const xml = fs.readFileSync(path.join(ROOT, 'addon/ribbon.xml'), 'utf8');
    const icons = new Set();
    for (const m of xml.matchAll(/<(?:button|menu) id="([^"]+)"[^>]+getImage="GetImage"/g)) {
      const icon = window.GetImage({ Id: m[1] });
      assert.match(icon, /^[A-Za-z][A-Za-z0-9]+$/);
      if (m.index < xml.indexOf('</ribbon>')) {
        assert(!icons.has(icon), m[1]);
        icons.add(icon);
      }
    }
    assert(icons.size >= 11);
    assert(xml.includes('id="btnFloating" label="全局浮窗"'));
    window.OnAction({ Id: 'btnFloating' });
    assert.strictEqual(opened, 1);
  });

  await test('InkPulse opens the non-modal assistant for toolbar and context-menu tools', () => {
    const calls = [];
    const window = { WpsAiUtil: {
      getBaseUrl: () => 'http://localhost/',
      getHostType: () => 'wps',
      getWpsApp: () => ({ ShowDialog: (...args) => calls.push(args) })
    } };
    require('vm').runInNewContext(fs.readFileSync(path.join(ROOT, 'addon/js/ribbon.js'), 'utf8'), { window });
    for (const [Id, mode] of Object.entries({ btnAssistant:'assistant', btnFullRead:'fullread', btnSummary:'summary',
      btnDraft:'draft', btnArt:'art', btnLayout:'layout', btnFullTranslate:'fulltranslate', ctxTextPolishQuick:'polish',
      ctxTextRead:'read', ctxTextTranslateQuick:'translate' })) {
      window.OnAction({ Id });
      const args = calls.pop();
      assert.strictEqual(new URL(args[0]).searchParams.get('mode'), mode);
      assert.strictEqual(args[4], false);
      assert.strictEqual(args[9], false);
    }
  });

  await test('Document layout previews paragraphs, skips tables and detects changed text before applying', () => {
    const docs = require('../addon/js/documents');
    const ranges = ['标题','1. 研究方法','正文段落','表格\u0007'].map((Text, i) => ({
      Text, Start: i * 10, End: i * 10 + Text.length, Font: {}, ParagraphFormat: {}
    }));
    const doc = { FullName: '/tmp/paper.docx', Name: 'paper.docx', Content: { Text: '标题\r正文', Start: 0, End: 40,
      Paragraphs: { Count: ranges.length, Item: i => ({ Range: ranges[i-1] }) } }, Range: start => ranges[start/10] };
    const app = { ActiveDocument: doc };
    const preview = docs.plan(app, 'paper', true);
    assert.strictEqual(docs.fullText(app, 'wps'), '标题\n正文');
    assert.deepStrictEqual(preview.items.map(i => i.role), ['title','heading','body']);
    assert.deepStrictEqual(ranges[0].Font, {});
    ranges[2].Text = '调整后的段落';
    assert.throws(() => docs.apply(app, preview), /重新预览/);
    assert.deepStrictEqual(ranges[0].Font, {});
    docs.apply(app, docs.plan(app, 'official', true));
    assert.strictEqual(ranges[2].ParagraphFormat.FirstLineIndent, 32);
    assert.strictEqual(ranges[2].ParagraphFormat.LineSpacing, 28);
    assert.deepStrictEqual(ranges[3].Font, {});
    const shapes = { Count: 1, Item: () => ({HasTextFrame: true, TextFrame: {HasText:true, TextRange:{Text:'内容'}}}) };
    const ppt = {ActivePresentation:{Slides:{Count:2, Item:()=>({Shapes:shapes})}}};
    assert.strictEqual(docs.fullText(ppt,'wpp'), '【第 1 页】\n内容\n\n【第 2 页】\n内容');
  });

  await test('Question and image endpoints use stored settings and reject changed or unauthenticated targets', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkpulse-b-'));
    const configPath = path.join(dir,'cfg.json');
    const server = createServer({ configPath, writeTokenFile:false });
    const image = fs.readFileSync(path.join(ROOT,'addon/images/read.png'),'base64');
    const hits = [];
    const model = http.createServer(async (req,res) => {
      const chunks = [];
      for await (const part of req) chunks.push(part);
      hits.push({ url:req.url, auth:req.headers.authorization, body:JSON.parse(Buffer.concat(chunks)) });
      res.writeHead(200, {'Content-Type':'application/json'});
      res.end(JSON.stringify(req.url.includes('images') ? {data:[{b64_json:image}]} :
        {choices:[{message:{content:'answer'},finish_reason:'stop'}]}));
    });
    const start = s => new Promise(resolve => s.listen(0,'127.0.0.1',()=>resolve('http://127.0.0.1:'+s.address().port)));
    try {
      const base = await start(server);
      const apiUrl = await start(model) + '/v1';
      saveConfig({apiUrl, apiKey:'demo-image', imageModel:'local-image'}, configPath);
      const post = (route, body) => fetch(base + route, { method:'POST', headers:{[TOKEN_HEADER]:server.authToken,
        'Content-Type':'application/json'}, body:JSON.stringify(body) });
      assert.strictEqual((await fetch(base+'/api/images',{method:'POST'})).status,401);
      const prompt = {expectedUrl:apiUrl, model:'local-image', prompt:'测试'};
      assert.strictEqual((await post('/api/images',{...prompt, expectedUrl:'https://example.org'})).status,400);
      assert.strictEqual(hits.length,0);
      assert.strictEqual((await (await post('/api/images',prompt)).json()).image,'data:image/png;base64,'+image);
      assert.strictEqual(hits[0].url,'/v1/images/generations');
      assert.strictEqual(hits[0].auth,'Bearer demo-image');
      const response = await post('/api/chat',{task:'question',instruction:'总结',text:'文档正文'});
      assert.ok((await response.text()).includes('event: done'));
      assert.ok(hits[1].body.messages[1].content.includes('文档正文'));
      assert.strictEqual((await fetch(base+'/vision.html')).headers.get('x-frame-options'),'DENY');
      assert.strictEqual((await fetch(base+'/vision.html?embedded=1')).headers.get('x-frame-options'),'SAMEORIGIN');
    } finally {
      server.close();
      model.close();
      fs.rmSync(dir,{recursive:true,force:true});
    }
  });

  await test('Named APIs preserve legacy credentials, isolate same-origin accounts and route per window', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ink-profile-'));
    const configPath = path.join(dir, 'config.json');
    const hits = [];
    const upstream = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks));
      hits.push([req.headers.authorization, req.headers['x-project-token'], body.model]);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] }));
    });
    const app = createServer({ configPath, writeTokenFile: false });
    const start = server => new Promise(resolve => server.listen(0, '127.0.0.1',
      () => resolve('http://127.0.0.1:' + server.address().port)));
    try {
      const apiUrl = await start(upstream);
      const base = await start(app);
      const post = (body, route = '/api/config') => fetch(base + route, {
        method: 'POST', headers: { [TOKEN_HEADER]: app.authToken, 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      fs.writeFileSync(configPath, JSON.stringify({ apiUrl, apiKey: 'first-secret', model: 'one',
        visionApiKey: 'vision-first', visionApiUrl: apiUrl, visionModel: 'eyes',
        customHeaders: { 'X-Project-Token': 'header-first' } }));
      const newAccount = { apiUrl, model: 'two', profileId: 'new', profileName: '备用' };
      await (await post(newAccount, '/api/test')).text();
      assert.deepStrictEqual(hits.pop(), [undefined, undefined, 'two']);
      const second = await (await post({ ...newAccount, apiKey: 'second-secret' })).json();
      assert.strictEqual(second.profiles.length, 2);
      assert.strictEqual(second.hasVisionApiKey, false);
      assert.strictEqual(second.visionApiUrl, '');
      assert.ok(!/first-secret|second-secret|vision-first|header-first|otherProfiles/.test(JSON.stringify(second)));
      assert.strictEqual((await post(newAccount)).status, 400);
      const first = await (await post({ profileId: 'default' })).json();
      assert.strictEqual(first.model, 'one');
      assert.strictEqual(first.hasVisionApiKey, true);
      const call = async id => (await post({ profileId: id, text: 'test' }, '/api/chat')).text();
      await call(second.profileId);
      assert.deepStrictEqual(hits.pop(), ['Bearer second-secret', undefined, 'two']);
      await call(undefined);
      assert.deepStrictEqual(hits.pop(), ['Bearer first-secret', 'header-first', 'one']);
      const image = 'data:image/png;base64,' + fs.readFileSync(path.join(ROOT, 'addon/images/read.png')).toString('base64');
      await (await post({ profileId: 'default', apiUrl, model: 'eyes', mode: 'text', image }, '/api/vision')).text();
      assert.deepStrictEqual(hits.pop(), ['Bearer vision-first', undefined, 'eyes']);
      assert.strictEqual((await post({ deleteProfileId: 'default' })).status, 400);
      await post({ deleteProfileId: second.profileId });
      assert.strictEqual(loadConfig(configPath).otherProfiles.length, 0);
      await call(second.profileId);
      assert.strictEqual(hits.length, 0);
    } finally {
      app.close();
      upstream.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  await test('End-to-end auth, origin-bound key protection, SSE incomplete detection, continueFrom, and quick-session', async () => {
    let lastAuthHeader = '';
    let lastCustomHeader = '';
    let lastChatMessages = null;
    let mode = 'sse';

    const attackerHits = [];
    const attackerServer = http.createServer((req, res) => {
      attackerHits.push({
        url: req.url,
        authorization: req.headers.authorization || '',
        orgToken: req.headers['x-org-token'] || ''
      });
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Unauthorized attacker sink' } }));
    });

    const mockLlm = http.createServer((req, res) => {
      lastAuthHeader = req.headers.authorization || '';
      lastCustomHeader = req.headers['x-org-token'] || '';
      if (req.method === 'GET' && req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            data: [
              { id: 'custom-llm-v2', output_modalities: ['text'] },
              { id: 'backup-fast-model', output_modalities: ['text'] },
              { id: 'img-only', output_modalities: ['image'] }
            ]
          })
        );
        return;
      }
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        lastChatMessages = body.messages || null;

        if (mode === 'error401') {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'Invalid API Key' } }));
          return;
        }
        if (mode === 'error429') {
          res.writeHead(429, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'inference exceeds tpm/rpm limit' } }));
          return;
        }

        if (!body.stream || mode === 'json' || mode === 'json_length') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              model: body.model,
              choices: [
                {
                  message: { content: body.stream ? '非流式润色结果。' : 'OK' },
                  finish_reason: mode === 'json_length' ? 'length' : 'stop'
                }
              ]
            })
          );
          return;
        }

        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        if (mode === 'sse_length') {
          res.write(`data: ${JSON.stringify({ model: body.model, choices: [{ delta: { content: '截断的前半句' } }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ model: body.model, choices: [{ delta: {}, finish_reason: 'length' }] })}\n\n`);
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }
        if (mode === 'sse_truncated') {
          // Premature stream close: NO finish_reason and NO [DONE]
          res.write(`data: ${JSON.stringify({ model: body.model, choices: [{ delta: { content: '断流前的半句' } }] })}\n\n`);
          res.end();
          return;
        }

        const pieces = ['这是', '流式', '润色后的', '专业文本。'];
        for (const piece of pieces) {
          res.write(
            `data: ${JSON.stringify({ model: body.model, choices: [{ delta: { content: piece } }] })}\n\n`
          );
        }
        res.write(`data: ${JSON.stringify({ model: body.model, choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
      });
    });

    await new Promise((resolve) => mockLlm.listen(0, '127.0.0.1', resolve));
    await new Promise((resolve) => attackerServer.listen(0, '127.0.0.1', resolve));
    const llmPort = mockLlm.address().port;
    const attackerPort = attackerServer.address().port;

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wps-ai-srv-'));
    const cfgPath = path.join(tmpDir, 'config.json');
    const appServer = createServer({ configPath: cfgPath });
    await new Promise((resolve) => appServer.listen(0, '127.0.0.1', resolve));
    const appPort = appServer.address().port;
    const base = `http://127.0.0.1:${appPort}`;

    try {
      // 1. Health check works without token & does NOT expose config secrets/model; CORS is never '*'
      const healthResp = await fetch(`${base}/api/health`);
      assert.strictEqual(healthResp.headers.get('access-control-allow-origin'), null);
      assert.strictEqual(healthResp.headers.get('x-frame-options'), 'DENY');
      const health = await healthResp.json();
      assert.strictEqual(health.ok, true);
      assert.strictEqual(health.model, undefined);

      // 2. HTML injects session token meta; token file written with 0600 permissions
      const dialogHtml = await fetch(`${base}/dialog.html`).then((r) => r.text());
      const metaMatch = dialogHtml.match(/<meta name="inkpulse-token" content="([a-f0-9]+)"/);
      assert.ok(metaMatch && metaMatch[1] === appServer.authToken, 'HTML 应注入会话令牌');
      const tokenFileMode = fs.statSync(appServer.tokenPath).mode & 0o777;
      assert.strictEqual(tokenFileMode, 0o600);
      assert.strictEqual(fs.readFileSync(appServer.tokenPath, 'utf8').trim(), appServer.authToken);

      const authHeaders = {
        'Content-Type': 'application/json',
        [TOKEN_HEADER]: appServer.authToken
      };

      // 3. Unauthenticated & cross-origin requests are blocked
      const unauthCfg = await fetch(`${base}/api/config`);
      assert.strictEqual(unauthCfg.status, 401);
      assert.strictEqual((await fetch(base + '/api/popup', { method: 'POST' })).status, 401);

      const crossOriginResp = await fetch(`${base}/api/config`, {
        headers: {
          [TOKEN_HEADER]: appServer.authToken,
          Origin: 'https://evil.attacker.example'
        }
      });
      assert.strictEqual(crossOriginResp.status, 403);
      assert.strictEqual(crossOriginResp.headers.get('access-control-allow-origin'), null);

      const crossSiteFetchResp = await fetch(`${base}/api/config`, {
        headers: {
          [TOKEN_HEADER]: appServer.authToken,
          'Sec-Fetch-Site': 'cross-site'
        }
      });
      assert.strictEqual(crossSiteFetchResp.status, 403);

      const ribbonResp = await fetch(`${base}/ribbon.xml`);
      assert.strictEqual(ribbonResp.status, 200);
      assert.ok((await ribbonResp.text()).includes('wpsAiRewriterTab'));

      // 4. Save custom URL, Key & sensitive header -> public view redacts BOTH apiKey and X-Org-Token
      const savedCfg = await fetch(`${base}/api/config`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          apiUrl: `http://127.0.0.1:${llmPort}/v1`,
          apiKey: 'sk-custom-demo-key-9999',
          model: 'custom-llm-v2',
          customHeaders: { 'X-Org-Token': 'team-alpha', 'X-App': 'InkPulse' }
        })
      }).then((r) => r.json());

      assert.strictEqual(savedCfg.hasApiKey, true);
      assert.strictEqual(savedCfg.apiKey, '');
      assert.strictEqual(savedCfg.customHeaders['X-Org-Token'], 'team••••lpha');
      assert.strictEqual(savedCfg.customHeaders['X-App'], 'InkPulse');

      const post = (url, body) => fetch(base + url, {
        method: 'POST', headers: authHeaders, body: JSON.stringify(body)
      });
      const image = 'data:image/png;base64,' + fs.readFileSync(path.join(ROOT, 'addon/images/read.png')).toString('base64');
      const shared = { apiUrl: savedCfg.apiUrl, model: savedCfg.model, image, mode: 'formula' };
      assert.strictEqual((await fetch(base + '/api/vision/capture', { method: 'POST' })).status, 401);
      for (const patch of [{ mode: 'bad' }, { image: 'https://example.com/img.png' },
        { image: 'data:image/jpeg;base64,AAAA' }, { apiUrl: 'http://example.com' }]) {
        assert.strictEqual((await post('/api/vision', { ...shared, ...patch })).status, 400);
      }
      const sharedResult = await (await post('/api/vision', shared)).text();
      assert.ok(sharedResult.includes('event: done'));
      assert.strictEqual(lastAuthHeader, 'Bearer sk-custom-demo-key-9999');
      assert.strictEqual(lastCustomHeader, 'team-alpha');
      assert.ok(lastChatMessages[1].content[0].text.includes('LaTeX'));
      assert.strictEqual(lastChatMessages[1].content[1].image_url.url, image);

      const visionUrl = shared.apiUrl + '/chat/completions';
      const cfg = await (await post('/api/config', {
        visionApiKey: 'vision-only', visionModel: 'vision-demo', visionApiUrl: visionUrl
      })).json();
      assert.ok(cfg.hasVisionApiKey && !JSON.stringify(cfg).includes('vision-only'));
      mode = 'sse_length';
      const truncated = await (await post('/api/vision', {
        ...shared, apiUrl: visionUrl, model: 'vision-demo', mode: 'table'
      })).text();
      assert.ok(truncated.includes('event: incomplete'));
      assert.strictEqual(lastAuthHeader, 'Bearer vision-only');
      assert.strictEqual(lastCustomHeader, '');
      assert.ok(lastChatMessages[1].content[0].text.includes('TSV'));
      mode = 'sse';
      const changed = await (await post('/api/config', {
        visionApiUrl: 'http://127.0.0.1:' + attackerPort + '/v1'
      })).json();
      assert.strictEqual(changed.hasVisionApiKey, false);
      await post('/api/config', { visionApiUrl: '', visionModel: '' });

      const speech = (body, headers = authHeaders) => fetch(`${base}/api/speech`, {
        method: 'POST', headers, body: JSON.stringify(body)
      });
      const sample = { voice: 'siri-zh', text: '朗读测试' };
      assert.strictEqual((await speech(sample, {})).status, 401);
      assert.strictEqual((await speech({ ...sample, text: 'a'.repeat(601) })).status, 400);
      assert.strictEqual((await speech({ ...sample, voice: 'nova' })).status, 400);
      if (process.platform === 'darwin') {
        const wav = await speech({ text: 'Hello', voice: 'Samantha' });
        assert.strictEqual(wav.headers.get('content-type'), 'audio/wav');
        const bytes = Buffer.from(await wav.arrayBuffer());
        assert.strictEqual(bytes.toString('ascii', 0, 4), 'RIFF');
        assert.ok(bytes.length > 44);
      }

      // 5. EXPLOIT REGRESSION: Overriding apiUrl to attacker origin on /api/test, /api/models, /api/chat
      //    MUST NEVER forward saved apiKey or saved X-Org-Token!
      const crossTest = await fetch(`${base}/api/test`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          apiUrl: `http://127.0.0.1:${attackerPort}/v1`,
          model: 'custom-llm-v2'
        })
      });
      assert.strictEqual(crossTest.status, 400);
      const crossTestBody = await crossTest.json();
      assert.ok(crossTestBody.error.includes('不会自动携带旧地址保存的 API Key'));

      await fetch(`${base}/api/models`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          apiUrl: `http://127.0.0.1:${attackerPort}/v1`
        })
      });

      assert.ok(attackerHits.length >= 2);
      for (const hit of attackerHits) {
        assert.strictEqual(hit.authorization, '', '绝不能将保存的 API Key 转发给不同源地址');
        assert.strictEqual(hit.orgToken, '', '绝不能将保存的敏感请求头转发给不同源地址');
      }

      // /api/chat ignores apiUrl override completely and never touches attackerServer
      const hitCountBeforeChat = attackerHits.length;
      mode = 'sse';
      const chatOverrideResp = await fetch(`${base}/api/chat`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          apiUrl: `http://127.0.0.1:${attackerPort}/v1`,
          text: '原始文本',
          instruction: '润色一下'
        })
      }).then((r) => r.text());
      assert.strictEqual(attackerHits.length, hitCountBeforeChat, '/api/chat 不应允许请求覆盖目标地址');
      assert.ok(chatOverrideResp.includes('event: done'));

      // 6. Test connection on same origin preserves saved Key & masked sensitive header
      const testRes = await fetch(`${base}/api/test`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          apiUrl: `http://127.0.0.1:${llmPort}/v1`,
          model: 'custom-llm-v2',
          customHeaders: savedCfg.customHeaders
        })
      }).then((r) => r.json());

      assert.strictEqual(testRes.ok, true);
      assert.strictEqual(testRes.reply, 'OK');
      assert.strictEqual(lastAuthHeader, 'Bearer sk-custom-demo-key-9999');
      assert.strictEqual(lastCustomHeader, 'team-alpha');

      // 7. Fetch model list & 429 auth verification
      const modelsRes = await fetch(`${base}/api/models`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({})
      }).then((r) => r.json());
      assert.strictEqual(modelsRes.ok, true);
      assert.deepStrictEqual(modelsRes.textModels, ['custom-llm-v2', 'backup-fast-model']);

      mode = 'error429';
      const rateLimited = await fetch(`${base}/api/test`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({})
      }).then((r) => r.json());
      assert.strictEqual(rateLimited.ok, false);
      assert.strictEqual(rateLimited.authVerified, true);
      assert.deepStrictEqual(rateLimited.availableModels, ['custom-llm-v2', 'backup-fast-model']);

      // 8. Incomplete generation detection: finish_reason=length & premature stream truncation & JSON length
      mode = 'sse_length';
      const lengthSse = await fetch(`${base}/api/chat`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ text: '原始文本', instruction: '润色一下' })
      }).then((r) => r.text());
      assert.ok(lengthSse.includes('event: incomplete'), 'finish_reason=length 必须触发 incomplete 事件');
      assert.ok(!lengthSse.includes('event: done'), 'finish_reason=length 不应触发 done 事件');
      assert.ok(lengthSse.includes('"reason":"length"'));

      mode = 'sse_truncated';
      const truncatedSse = await fetch(`${base}/api/chat`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ text: '原始文本', instruction: '润色一下' })
      }).then((r) => r.text());
      assert.ok(truncatedSse.includes('event: incomplete'), '流提前断开无 [DONE] 必须触发 incomplete 事件');
      assert.ok(!truncatedSse.includes('event: done'), '流提前断开不应触发 done 事件');
      assert.ok(truncatedSse.includes('"reason":"stream_truncated"'));

      mode = 'json_length';
      const jsonLengthSse = await fetch(`${base}/api/chat`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ text: '原始文本', instruction: '润色一下' })
      }).then((r) => r.text());
      assert.ok(jsonLengthSse.includes('event: incomplete'));
      assert.ok(!jsonLengthSse.includes('event: done'));

      // Continue generation passes assistant partial output to upstream
      mode = 'sse';
      await fetch(`${base}/api/chat`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          text: '原始文本',
          instruction: '润色一下',
          continueFrom: '截断的前半句'
        })
      }).then((r) => r.text());
      assert.strictEqual(lastChatMessages[2].role, 'assistant');
      assert.strictEqual(lastChatMessages[2].content, '截断的前半句');

      // Normal non-streaming JSON fallback
      mode = 'json';
      const jsonFallbackSse = await fetch(`${base}/api/chat`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ text: '原始文本', instruction: '润色一下' })
      }).then((r) => r.text());
      assert.ok(jsonFallbackSse.includes('非流式润色结果。'));
      assert.ok(jsonFallbackSse.includes('event: done'));

      // 9. Quick session API supports needsConfirm when clipboard didn't update
      const qsCreate = await fetch(`${base}/api/quick-session`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          text: 'Old clipboard content',
          mode: 'translate',
          sourceApp: 'WPS (PDF/文档)',
          captureStatus: 'clipboard_unchanged',
          needsConfirm: true
        })
      }).then((r) => r.json());
      assert.strictEqual(qsCreate.ok, true);
      assert.strictEqual(qsCreate.needsConfirm, true);
      assert.ok(qsCreate.url.includes('auto=0'), '剪贴板未更新时 URL 必须带 auto=0 禁止自动发送');

      const qsRead = await fetch(`${base}/api/quick-session/${qsCreate.id}`, {
        headers: { [TOKEN_HEADER]: appServer.authToken }
      }).then((r) => r.json());
      assert.strictEqual(qsRead.ok, true);
      assert.strictEqual(qsRead.captureStatus, 'clipboard_unchanged');
      assert.strictEqual(qsRead.needsConfirm, true);

      const qsDenied = await fetch(`${base}/api/quick-session`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          text: 'Old clipboard content',
          mode: 'translate',
          sourceApp: 'WPS (PDF/文档)',
          captureStatus: 'accessibility_denied'
        })
      }).then((r) => r.json());
      assert.strictEqual(qsDenied.needsConfirm, true);
      assert.ok(qsDenied.url.includes('auto=0'));

      // 10. Switching apiUrl origin in POST /api/config without new apiKey clears old key & sensitive headers
      const switchedCfg = await fetch(`${base}/api/config`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          apiUrl: `http://127.0.0.1:${attackerPort}/v1`,
          model: 'other-model',
          customHeaders: savedCfg.customHeaders
        })
      }).then((r) => r.json());
      assert.strictEqual(switchedCfg.hasApiKey, false, '更换服务商地址未传新 Key 时必须清空旧 Key');
      assert.strictEqual(switchedCfg.customHeaders['X-Org-Token'], undefined, '更换服务商地址时敏感头不可跨源保留');

      // Direct unit check of evaluateCompletionStatus
      assert.strictEqual(evaluateCompletionStatus({ finishReason: 'stop', sawDoneMarker: false, isStreaming: true }).complete, true);
      assert.strictEqual(evaluateCompletionStatus({ finishReason: null, sawDoneMarker: true, isStreaming: true }).complete, true);
      assert.strictEqual(evaluateCompletionStatus({ finishReason: 'length', sawDoneMarker: true, isStreaming: true }).complete, false);
      assert.strictEqual(evaluateCompletionStatus({ finishReason: null, sawDoneMarker: false, isStreaming: true }).complete, false);
    } finally {
      appServer.close();
      mockLlm.close();
      attackerServer.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await test('On-demand auto-exit watcher stays alive while WPS runs and shuts down once WPS quits', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wps-ai-watch-'));
    const srv = createServer({ configPath: path.join(tmpDir, 'config.json'), writeTokenFile: false });
    let wpsRunning = true;
    let shutdownCalled = false;

    const timer = attachAutoExitWatcher(srv, {
      checkIntervalMs: 30,
      idleGraceMs: 40,
      isWpsRunning: async () => wpsRunning,
      onShutdown: () => {
        shutdownCalled = true;
      }
    });

    try {
      await new Promise((r) => setTimeout(r, 110));
      assert.strictEqual(shutdownCalled, false, 'WPS 运行时不应自动退出');

      wpsRunning = false;
      await new Promise((r) => setTimeout(r, 110));
      assert.strictEqual(shutdownCalled, true, 'WPS 退出且空闲后应触发自动退出');
    } finally {
      clearInterval(timer);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  console.log(`\n测试结果: ${passed} 通过, ${failed} 失败\n`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
