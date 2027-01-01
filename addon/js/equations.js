(function (global) {
  'use strict';

  const util = global.WpsAiUtil;
  async function request(body) {
    const response = await util.apiFetch('/api/vision/equations', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || '请更新 InkPulse 本地服务。');
    return data;
  }

  // Use WPS's own clipboard format. RTF paste flattens fractions on macOS.
  function copyDocument(docx) {
    const app = util.getWpsApp();
    const fs = global.wps.FileSystem;
    const name = 'inkpulse-' + crypto.randomUUID() + '.docx';
    const file = global.wps.Env.GetTempPath() + '/' + name;
    try {
      if (fs.writeAsBinaryString(file, atob(docx)) === false) throw new Error();
      // Read-only, excluded from recent files, hidden.
      const doc = app.Documents.Open(file, false, true, false, undefined, undefined,
        undefined, undefined, undefined, undefined, undefined, false);
      if (doc?.Name !== name) throw new Error();
      try {
        const end = doc.Content.End - 1;
        if (end < 1 || doc.Range(0, end).Copy() === false) throw new Error();
      } finally {
        doc.Close(0);
      }
    } catch {
      throw new Error('WPS 无法复制公式，请确认已打开文字文档。');
    } finally {
      try { fs.Remove(file); } catch (_) { /* WPS temporary directory */ }
    }
  }

  async function listen() {
    while (true) {
      try {
        const job = await request({ action: 'listen' });
        if (!job.id) continue;
        let copied = false;
        try {
          if (Date.now() < job.expires) {
            copyDocument(job.docx);
            copied = true;
          }
        } finally {
          await request({ action: 'finish', id: job.id, copied });
        }
      } catch (_) {
        await new Promise(resolve => setTimeout(resolve, 5000));
      }
    }
  }

  const writer = () => util.getHostType() === 'wps' && !!global.wps?.FileSystem;
  global.InkEquations = {
    async copy(formulas) {
      if (writer()) {
        const { docx } = await request({ action: 'document', formulas });
        copyDocument(docx);
      } else {
        const result = await request({ action: 'copy', formulas });
        if (!result.copied) throw new Error('WPS 未确认复制。');
      }
    }
  };
  if (global === global.parent && writer()) listen();
})(window);
