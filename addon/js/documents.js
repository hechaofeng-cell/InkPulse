(function (global) {
  'use strict';

  function identity(doc) {
    if (!doc || !(doc.FullName || doc.Name)) throw new Error('请先打开文档。');
    return [doc.FullName || '', doc.Name || ''].join('\n');
  }

  function readSlideShapes(shapes, parts) {
    for (let i = 1; i <= shapes.Count; i++) {
      const shape = shapes.Item(i);
      if (shape.HasTable) {
        const table = shape.Table;
        for (let r = 1; r <= table.Rows.Count; r++) {
          const cells = [];
          for (let c = 1; c <= table.Columns.Count; c++) {
            cells.push(table.Cell(r, c).Shape.TextFrame.TextRange.Text || '');
          }
          parts.push(cells.join('\t'));
        }
      } else if (shape.Type === 6 && shape.GroupItems) {
        readSlideShapes(shape.GroupItems, parts);
      } else if (shape.HasTextFrame && shape.TextFrame.HasText) {
        parts.push(shape.TextFrame.TextRange.Text);
      }
    }
  }

  function fullText(app, host) {
    if (host === 'wps') return String(app.ActiveDocument.Content.Text || '').replace(/\u0007/g, '\t').replace(/\r\n?/g, '\n');
    if (host !== 'wpp') throw new Error('请从 WPS 工具栏打开全文功能。');
    const slides = app.ActivePresentation.Slides;
    const pages = [];
    for (let i = 1; i <= slides.Count; i++) {
      const lines = [];
      readSlideShapes(slides.Item(i).Shapes, lines);
      if (lines.length) pages.push('【第 ' + i + ' 页】\n' + lines.join('\n'));
    }
    return pages.join('\n\n');
  }

  const styles = {
    paper: {
      title: ['黑体', 18, true, 1], heading: ['黑体', 16, true, 0], body: ['宋体', 12, false, 0]
    },
    official: {
      title: ['方正小标宋简体', 22, false, 1], heading: ['黑体', 16, false, 0], body: ['仿宋', 16, false, 0]
    }
  };

  function plan(app, kind, whole) {
    const doc = app.ActiveDocument;
    const id = identity(doc);
    const range = whole ? doc.Content : app.Selection.Range;
    if (range.StoryType != null && range.StoryType !== 1) throw new Error('请选择正文中的段落。');
    if (range.Start === range.End) throw new Error('请先选中要排版的段落。');
    const items = [];
    const paragraphs = range.Paragraphs;
    const count = paragraphs.Count;
    for (let i = 1; i <= count; i++) {
      const r = paragraphs.Item(i).Range;
      const text = String(r.Text || '');
      if (!text.trim() || text.includes('\u0007') || r.Tables?.Count || r.InlineShapes?.Count || r.Fields?.Count) continue;
      const short = text.trim().length <= 55;
      const heading = short && /^(第[一二三四五六七八九十百\d]+[章节]|[一二三四五六七八九十]+、|\d+(?:\.\d+)*[、.\s]|摘要|参考文献|结论)/.test(text.trim());
      const role = heading ? 'heading' : whole && !items.length && short ? 'title' : 'body';
      items.push({ start: r.Start, end: r.End, text, role });
    }
    if (!items.length) throw new Error('未找到可排版的普通段落。');
    return { id, kind, whole, items, start: range.Start, end: range.End };
  }

  function apply(app, preview) {
    const fresh = plan(app, preview.kind, preview.whole);
    if (JSON.stringify(fresh) !== JSON.stringify(preview)) throw new Error('文档或选区已改变，请重新预览。');
    const doc = app.ActiveDocument;
    let group;
    try {
      if (app.UndoRecord?.StartCustomRecord) {
        app.UndoRecord.StartCustomRecord('InkPulse 排版');
        group = app.UndoRecord;
      }
    } catch (_) { /* Undo grouping is optional. */ }
    try {
      for (const item of preview.items) {
        const r = doc.Range(item.start, item.end);
        const [name, size, bold, align] = styles[preview.kind][item.role];
        const font = r.Font;
        const paragraph = r.ParagraphFormat;
        font.Name = name;
        font.Size = size;
        if (item.role !== 'body') font.Bold = bold ? -1 : 0;
        paragraph.Alignment = align;
        paragraph.FirstLineIndent = item.role === 'body' ? 2 * size : 0;
        paragraph.SpaceBefore = item.role === 'heading' ? 10 : 0;
        paragraph.SpaceAfter = item.role === 'body' ? 0 : 8;
        paragraph.LineSpacingRule = preview.kind === 'official' ? 4 : 1;
        if (preview.kind === 'official') paragraph.LineSpacing = 28;
      }
    } catch (_) {
      throw new Error('WPS 未完成排版，部分格式可能已更改，请在文档中检查或撤销。');
    } finally {
      if (group) group.EndCustomRecord();
    }
  }

  const api = { fullText, plan, apply, styles };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.InkDocuments = api;
})(typeof window !== 'undefined' ? window : globalThis);
