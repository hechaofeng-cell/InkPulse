'use strict';

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const {
  normalizeChatEndpoint,
  normalizeModelsEndpoint,
  loadConfig,
  saveConfig,
  toPublicConfig
} = require('../server/config-store');
const { createServer, attachAutoExitWatcher } = require('../server/index');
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

function createMockWpsApp(docText, selStart, selEnd) {
  let content = docText;
  let lastSelected = null;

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
    Name: '测试文档.docx',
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

  // Paragraph lookup around selStart
  const paraStart = content.lastIndexOf('\r', Math.max(0, selStart - 1)) + 1;
  const nextCr = content.indexOf('\r', selStart);
  const paraEnd = nextCr >= 0 ? nextCr + 1 : content.length;

  return {
    ActiveDocument: doc,
    Selection: {
      Range: makeRange(selStart, selEnd),
      Paragraphs: {
        Count: 1,
        Item() {
          return { Range: makeRange(paraStart, paraEnd) };
        }
      }
    }
  };
}

async function run() {
  console.log('\n[1/5] URL 规范化与配置存储测试');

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
  });

  await test('config-store persists config with 0600 permissions and redacts apiKey on public view', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wps-ai-test-'));
    const cfgPath = path.join(tmpDir, 'config.json');

    const saved = saveConfig(
      {
        apiUrl: 'https://custom.llm.local/v1',
        apiKey: 'sk-secret-1234567890abcd',
        model: 'my-custom-model',
        temperature: 0.3
      },
      cfgPath
    );
    assert.strictEqual(saved.model, 'my-custom-model');

    const loaded = loadConfig(cfgPath);
    assert.strictEqual(loaded.apiKey, 'sk-secret-1234567890abcd');

    const pub = toPublicConfig(loaded);
    assert.strictEqual(pub.apiKey, '');
    assert.strictEqual(pub.hasApiKey, true);
    assert.strictEqual(pub.maskedApiKey, 'sk-s••••abcd');
    assert.strictEqual(pub.resolvedEndpoint, 'https://custom.llm.local/v1/chat/completions');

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

  console.log('\n[2/5] 中英文 Diff 对比引擎测试');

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

  console.log('\n[3/5] WPS 选区读取与安全写回桥接测试');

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

  await test('captureSelection trims trailing \\r and applyReplacement preserves following paragraph', () => {
    const docText = '前文介绍。\r这段话写得不太通顺。\r后文总结。\r';
    const start = docText.indexOf('这段话');
    const end = docText.indexOf('后文总结'); // includes trailing \r!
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
    // TrackRevisions was turned on for write and restored to false afterwards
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

  await test('WPP (PPT) bridge captures and replaces text selection, whole textbox, and bilingual insert', () => {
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
        }
      };
    }

    // Case 1: Whole textbox selected (Selection.Type === 2)
    const shapeTr = createMockTextRange('本季度业绩增长显著');
    const mockShape = {
      Name: 'TextBox 1',
      HasTextFrame: true,
      HasTable: false,
      TextFrame: { HasText: true, TextRange: shapeTr }
    };
    const mockPptApp = {
      ActivePresentation: {
        Name: '汇报.pptx',
        Slides: { Item: () => ({ Shapes: { Count: 1, Item: () => mockShape } }) }
      },
      ActiveWindow: {
        Selection: {
          Type: 2,
          SlideRange: { Count: 1, Item: () => ({ SlideIndex: 2 }) },
          ShapeRange: { Count: 1, Item: () => mockShape }
        }
      }
    };

    assert.strictEqual(Bridge.detectHostType(mockPptApp), 'wpp');
    const shapeSnap = Bridge.captureSelection(mockPptApp);
    assert.strictEqual(shapeSnap.ok, true);
    assert.strictEqual(shapeSnap.hostType, 'wpp');
    assert.strictEqual(shapeSnap.sourceType, 'ppt_shape');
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

  console.log('\n[4/5] ribbon.xml、publish.xml 与静态图标资源完整性校验');

  await test('ribbon.xml supports Writer+PPT context menus, unique IDs, publish.xml has wps+wpp, and all 11 PNG icons exist', () => {
    const xml = fs.readFileSync(path.join(ROOT, 'addon', 'ribbon.xml'), 'utf8');
    assert.ok(xml.includes('http://schemas.microsoft.com/office/2009/07/customui'));
    assert.ok(xml.includes('idMso="ContextMenuText"'));
    assert.ok(xml.includes('idMso="ContextMenuTextTable"'));
    assert.ok(xml.includes('idMso="ContextMenuList"'));
    assert.ok(xml.includes('idMso="ContextMenuTextEdit"'));
    assert.ok(xml.includes('idMso="ContextMenuShape"'));
    assert.ok(xml.includes('id="btnTranslate"'));

    const ids = [...xml.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
    const unique = new Set(ids);
    assert.strictEqual(ids.length, unique.size, 'ribbon.xml 存在重复的控件 id');

    const publishXml = fs.readFileSync(path.join(ROOT, 'publish.xml'), 'utf8');
    assert.ok(publishXml.includes('type="wps"'), 'publish.xml 缺少 type="wps"');
    assert.ok(publishXml.includes('type="wpp"'), 'publish.xml 缺少 type="wpp"');

    const expectedIcons = [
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

    // Validate macOS Quick Action workflow generation in temp directory
    const tmpSvc = fs.mkdtempSync(path.join(os.tmpdir(), 'wps-ai-svc-'));
    try {
      const installed = QuickActions.install(tmpSvc);
      assert.strictEqual(installed.length, 2);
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

  console.log('\n[5/5] 本地 HTTP 服务与自定义大模型 SSE 流式代理端到端测试');

  await test('End-to-end static assets, config save, test connection, SSE stream, and JSON fallback', async () => {
    let lastAuthHeader = '';
    let lastCustomHeader = '';
    let mode = 'sse';

    // Mock upstream custom LLM server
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

        if (!body.stream || mode === 'json') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              model: body.model,
              choices: [{ message: { content: body.stream ? '非流式润色结果。' : 'OK' } }]
            })
          );
          return;
        }

        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        const pieces = ['这是', '流式', '润色后的', '专业文本。'];
        for (const piece of pieces) {
          res.write(
            `data: ${JSON.stringify({ model: body.model, choices: [{ delta: { content: piece } }] })}\n\n`
          );
        }
        res.write('data: [DONE]\n\n');
        res.end();
      });
    });

    await new Promise((resolve) => mockLlm.listen(0, '127.0.0.1', resolve));
    const llmPort = mockLlm.address().port;

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wps-ai-srv-'));
    const cfgPath = path.join(tmpDir, 'config.json');
    const appServer = createServer({ configPath: cfgPath });
    await new Promise((resolve) => appServer.listen(0, '127.0.0.1', resolve));
    const appPort = appServer.address().port;
    const base = `http://127.0.0.1:${appPort}`;

    try {
      // Static XML & PNG & Health
      const health = await fetch(`${base}/api/health`).then((r) => r.json());
      assert.strictEqual(health.ok, true);

      const ribbonResp = await fetch(`${base}/ribbon.xml`);
      assert.strictEqual(ribbonResp.status, 200);
      assert.ok((await ribbonResp.text()).includes('wpsAiRewriterTab'));

      // Save custom URL & Key
      const savedCfg = await fetch(`${base}/api/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          apiUrl: `http://127.0.0.1:${llmPort}/v1`,
          apiKey: 'sk-custom-demo-key-9999',
          model: 'custom-llm-v2',
          customHeaders: { 'X-Org-Token': 'team-alpha' }
        })
      }).then((r) => r.json());

      assert.strictEqual(savedCfg.hasApiKey, true);
      assert.strictEqual(savedCfg.apiKey, '');
      assert.strictEqual(savedCfg.resolvedEndpoint, `http://127.0.0.1:${llmPort}/v1/chat/completions`);

      // Test connection using saved key (without resending key)
      const testRes = await fetch(`${base}/api/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          apiUrl: `http://127.0.0.1:${llmPort}/v1`,
          model: 'custom-llm-v2'
        })
      }).then((r) => r.json());

      assert.strictEqual(testRes.ok, true);
      assert.strictEqual(testRes.reply, 'OK');
      assert.strictEqual(lastAuthHeader, 'Bearer sk-custom-demo-key-9999');
      assert.strictEqual(lastCustomHeader, 'team-alpha');

      // Fetch model list
      const modelsRes = await fetch(`${base}/api/models`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({})
      }).then((r) => r.json());
      assert.strictEqual(modelsRes.ok, true);
      assert.deepStrictEqual(modelsRes.textModels, ['custom-llm-v2', 'backup-fast-model']);

      // 429 on inference still verifies auth via /models and suggests available models
      mode = 'error429';
      const rateLimited = await fetch(`${base}/api/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({})
      }).then((r) => r.json());
      assert.strictEqual(rateLimited.ok, false);
      assert.strictEqual(rateLimited.authVerified, true);
      assert.deepStrictEqual(rateLimited.availableModels, ['custom-llm-v2', 'backup-fast-model']);
      assert.ok(rateLimited.error.includes('认证已通过'));

      // SSE Streaming rewrite
      mode = 'sse';
      const sseText = await fetch(`${base}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '原始文本', instruction: '润色一下' })
      }).then((r) => r.text());

      assert.ok(sseText.includes('event: meta'));
      assert.ok(sseText.includes('event: delta'));
      assert.ok(sseText.includes('event: done'));
      assert.ok(sseText.includes('这是流式润色后的专业文本。'));

      // Non-streaming JSON upstream fallback
      mode = 'json';
      const jsonFallbackSse = await fetch(`${base}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '原始文本', instruction: '润色一下' })
      }).then((r) => r.text());
      assert.ok(jsonFallbackSse.includes('非流式润色结果。'));

      // Quick session API for WPS PDF / macOS global hotkey popup
      const qsCreate = await fetch(`${base}/api/quick-session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: 'Attention is all you need.',
          mode: 'translate',
          sourceApp: 'WPS (PDF/文档)'
        })
      }).then((r) => r.json());
      assert.strictEqual(qsCreate.ok, true);
      assert.ok(qsCreate.id && qsCreate.url.includes(`quick=${qsCreate.id}`));

      const qsRead = await fetch(`${base}/api/quick-session/${qsCreate.id}`).then((r) => r.json());
      assert.strictEqual(qsRead.ok, true);
      assert.strictEqual(qsRead.text, 'Attention is all you need.');
      assert.strictEqual(qsRead.mode, 'translate');

      // Upstream 401 error propagation
      mode = 'error401';
      const errSse = await fetch(`${base}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '原始文本', instruction: '润色一下' })
      }).then((r) => r.text());
      assert.ok(errSse.includes('event: error'));
      assert.ok(errSse.includes('Invalid API Key'));
    } finally {
      appServer.close();
      mockLlm.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await test('On-demand auto-exit watcher stays alive while WPS runs and shuts down once WPS quits', async () => {
    const srv = createServer();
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
    }
  });

  console.log(`\n测试结果: ${passed} 通过, ${failed} 失败\n`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
