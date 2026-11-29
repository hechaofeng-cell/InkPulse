(function (global) {
  'use strict';

  /**
   * Normalizes WPS text (which uses \r for paragraph breaks, \x0b for soft breaks in PPT,
   * and \u0007 for Word table cell marks) while tracking trailing structural control characters.
   */
  function analyzeWpsRawText(rawText) {
    const raw = String(rawText || '');
    const trailingMatch = raw.match(/[\r\u0007\x0b\f]+$/);
    const trailingSuffix = trailingMatch ? trailingMatch[0] : '';
    const trimRightCount = trailingSuffix.length;
    const coreRaw = trimRightCount > 0 ? raw.slice(0, raw.length - trimRightCount) : raw;
    const cleanText = coreRaw
      .replace(/\u0007/g, '')
      .replace(/\r\n/g, '\n')
      .replace(/[\r\x0b]/g, '\n');

    return {
      raw,
      coreRaw,
      cleanText,
      trimRightCount,
      trailingSuffix
    };
  }

  function toWpsWriteText(text) {
    return String(text || '')
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .replace(/\n/g, '\r');
  }

  function getApp(overrideApp) {
    if (overrideApp) return overrideApp;
    if (global.WpsAiUtil && typeof global.WpsAiUtil.getWpsApp === 'function') {
      return global.WpsAiUtil.getWpsApp();
    }
    return global.Application || null;
  }

  function detectHostType(app) {
    if (!app) return 'standalone';
    try {
      if (app.ActivePresentation) return 'wpp';
    } catch (_) {
      // ignore
    }
    try {
      if (app.ActiveDocument) return 'wps';
    } catch (_) {
      // ignore
    }
    try {
      const name = String(app.Name || '');
      if (/wpp|presentation|演示/i.test(name)) return 'wpp';
    } catch (_) {
      // ignore
    }
    return 'wps';
  }

  // ==================== WPS Writer (wps) ====================

  function captureWriterSelection(app) {
    const doc = app.ActiveDocument;
    if (!doc) {
      return { ok: false, reason: 'NO_DOC', message: '请先打开一个 WPS 文字文档' };
    }

    const sel = app.Selection;
    if (!sel || !sel.Range) {
      return { ok: false, reason: 'NO_SELECTION', message: '无法读取当前光标选区' };
    }

    let sourceType = 'selection';
    let range = sel.Range;
    let start = range.Start;
    let end = range.End;

    if (start === end) {
      try {
        if (sel.Paragraphs && sel.Paragraphs.Count >= 1) {
          const paraRange = sel.Paragraphs.Item(1).Range;
          if (paraRange && paraRange.End > paraRange.Start) {
            range = paraRange;
            start = paraRange.Start;
            end = paraRange.End;
            sourceType = 'paragraph';
          }
        }
      } catch (_) {
        // ignore
      }
    }

    const analyzed = analyzeWpsRawText(range.Text);
    const targetEnd = Math.max(start, end - analyzed.trimRightCount);

    if (!analyzed.cleanText.trim() || targetEnd <= start) {
      return {
        ok: false,
        reason: 'EMPTY',
        message: '请先在文档中选中需要修改的文字（或将光标放在有内容的段落中）'
      };
    }

    let contextBefore = '';
    let contextAfter = '';
    try {
      const docEnd = doc.Content ? doc.Content.End : targetEnd;
      const beforeStart = Math.max(0, start - 140);
      if (beforeStart < start) {
        contextBefore = analyzeWpsRawText(doc.Range(beforeStart, start).Text).cleanText.trim();
      }
      const afterEnd = Math.min(docEnd, end + 140);
      if (afterEnd > end) {
        contextAfter = analyzeWpsRawText(doc.Range(end, afterEnd).Text).cleanText.trim();
      }
    } catch (_) {
      // optional
    }

    return {
      ok: true,
      hostType: 'wps',
      sourceType,
      start,
      end: targetEnd,
      originalEnd: end,
      trimRightCount: analyzed.trimRightCount,
      trailingSuffix: analyzed.trailingSuffix,
      text: analyzed.cleanText,
      coreRaw: analyzed.coreRaw,
      contextBefore,
      contextAfter,
      docName: doc.Name || ''
    };
  }

  function applyWriterReplacement(snapshot, newText, options, app) {
    const opts = options || {};
    const doc = app.ActiveDocument;
    if (!doc) {
      return { ok: false, message: '未找到活动的 WPS 文档，无法写回' };
    }

    const wpsText = toWpsWriteText(newText);

    try {
      let targetRange = null;

      if (snapshot && typeof snapshot.start === 'number' && typeof snapshot.end === 'number') {
        const candidate = doc.Range(snapshot.start, snapshot.end);
        const currentClean = analyzeWpsRawText(candidate.Text).cleanText;
        if (currentClean === snapshot.text || candidate.Text === snapshot.coreRaw) {
          targetRange = candidate;
        }
      }

      if (!targetRange && app.Selection && app.Selection.Range) {
        const selRange = app.Selection.Range;
        const analyzed = analyzeWpsRawText(selRange.Text);
        if (selRange.End - analyzed.trimRightCount > selRange.Start) {
          targetRange = doc.Range(selRange.Start, selRange.End - analyzed.trimRightCount);
        }
      }

      if (!targetRange) {
        return { ok: false, message: '原选区位置已发生变化，请重新选中文本后再试' };
      }

      const replaceStart = targetRange.Start;
      const prevTrack = Boolean(doc.TrackRevisions);
      const wantTrack = Boolean(opts.useTrackRevisions);

      if (wantTrack && !prevTrack) {
        doc.TrackRevisions = true;
      }

      try {
        targetRange.Text = wpsText;
      } finally {
        if (wantTrack && !prevTrack) {
          doc.TrackRevisions = prevTrack;
        }
      }

      if (!wantTrack) {
        try {
          const newEnd = replaceStart + wpsText.length;
          doc.Range(replaceStart, newEnd).Select();
        } catch (_) {
          // non-critical
        }
      }

      return { ok: true, mode: wantTrack ? 'track_revisions' : 'replace' };
    } catch (err) {
      return { ok: false, message: `写入文档失败：${err && err.message ? err.message : String(err)}` };
    }
  }

  function insertWriterBelow(snapshot, newText, app) {
    const doc = app.ActiveDocument;
    if (!doc) {
      return { ok: false, message: '未找到活动的 WPS 文档，无法插入' };
    }

    const wpsText = toWpsWriteText(newText);

    try {
      const insertPos =
        snapshot && typeof snapshot.end === 'number'
          ? snapshot.end
          : app.Selection && app.Selection.Range
          ? app.Selection.Range.End
          : 0;

      const anchor = doc.Range(insertPos, insertPos);
      anchor.InsertAfter('\r' + wpsText);

      try {
        doc.Range(insertPos + 1, insertPos + 1 + wpsText.length).Select();
      } catch (_) {
        // non-critical
      }

      return { ok: true, mode: 'insert_below' };
    } catch (err) {
      return { ok: false, message: `插入到下方失败：${err && err.message ? err.message : String(err)}` };
    }
  }

  // ==================== WPS Presentation (wpp / PPT) ====================

  function getFirstShapeFromSelection(sel) {
    try {
      if (sel.HasChildShapeRange && sel.ChildShapeRange && sel.ChildShapeRange.Count >= 1) {
        return sel.ChildShapeRange.Item(1);
      }
    } catch (_) {
      // ignore
    }
    try {
      if (sel.ShapeRange && sel.ShapeRange.Count >= 1) {
        return sel.ShapeRange.Item(1);
      }
    } catch (_) {
      // ignore
    }
    return null;
  }

  function findSelectedTableCell(shape) {
    try {
      if (!shape || !shape.HasTable || !shape.Table) return null;
      const tbl = shape.Table;
      const rows = tbl.Rows ? tbl.Rows.Count : 0;
      const cols = tbl.Columns ? tbl.Columns.Count : 0;
      for (let r = 1; r <= rows; r++) {
        for (let c = 1; c <= cols; c++) {
          const cell = tbl.Cell(r, c);
          if (cell && cell.Selected) {
            return { row: r, col: c, cell };
          }
        }
      }
    } catch (_) {
      // ignore
    }
    return null;
  }

  function getSlideIndex(sel, pres) {
    try {
      if (sel.SlideRange && sel.SlideRange.Count >= 1) {
        return sel.SlideRange.Item(1).SlideIndex;
      }
    } catch (_) {
      // ignore
    }
    try {
      if (pres && pres.Windows && pres.Windows.Count >= 1) {
        const view = pres.Windows.Item(1).View;
        if (view && view.Slide) return view.Slide.SlideIndex;
      }
    } catch (_) {
      // ignore
    }
    return 1;
  }

  function resolveWppShape(app, snapshot) {
    const win = app.ActiveWindow;
    const sel = win && win.Selection;
    const liveShape = sel ? getFirstShapeFromSelection(sel) : null;
    if (liveShape && (!snapshot.shapeName || liveShape.Name === snapshot.shapeName)) {
      return liveShape;
    }
    try {
      const pres = app.ActivePresentation;
      if (pres && pres.Slides && snapshot.slideIndex) {
        const slide = pres.Slides.Item(snapshot.slideIndex);
        if (slide && slide.Shapes) {
          if (snapshot.shapeName) {
            try {
              return slide.Shapes.Item(snapshot.shapeName);
            } catch (_) {
              // iterate by name
            }
          }
          for (let i = 1; i <= slide.Shapes.Count; i++) {
            const candidate = slide.Shapes.Item(i);
            if (candidate && candidate.Name === snapshot.shapeName) return candidate;
          }
        }
      }
    } catch (_) {
      // ignore
    }
    return liveShape;
  }

  function captureWppSelection(app) {
    const pres = app.ActivePresentation;
    if (!pres) {
      return { ok: false, reason: 'NO_DOC', message: '请先打开一个 WPS 演示（PPT）文件' };
    }

    const win = app.ActiveWindow;
    const sel = win && win.Selection;
    if (!sel) {
      return { ok: false, reason: 'NO_SELECTION', message: '无法读取当前幻灯片选区' };
    }

    const selType = sel.Type;
    const slideIndex = getSlideIndex(sel, pres);
    const shape = getFirstShapeFromSelection(sel);
    const shapeName = shape && shape.Name ? String(shape.Name) : '';

    // Type 3 (ppSelectionText): editing text inside a textbox / table cell
    if (selType === 3) {
      let tr = null;
      try {
        tr = sel.TextRange;
      } catch (_) {
        tr = null;
      }

      if (tr && tr.Length > 0) {
        const analyzed = analyzeWpsRawText(tr.Text);
        if (analyzed.cleanText.trim()) {
          let shapeContext = '';
          try {
            if (shape && shape.HasTextFrame && shape.TextFrame && shape.TextFrame.TextRange) {
              shapeContext = analyzeWpsRawText(shape.TextFrame.TextRange.Text).cleanText.trim();
            }
          } catch (_) {
            // optional
          }

          return {
            ok: true,
            hostType: 'wpp',
            sourceType: 'ppt_text',
            start: tr.Start,
            length: tr.Length,
            slideIndex,
            shapeName,
            trimRightCount: analyzed.trimRightCount,
            trailingSuffix: analyzed.trailingSuffix,
            text: analyzed.cleanText,
            coreRaw: analyzed.coreRaw,
            contextBefore: shapeContext && shapeContext !== analyzed.cleanText ? shapeContext.slice(0, 140) : '',
            contextAfter: '',
            docName: pres.Name || ''
          };
        }
      }

      // Collapsed cursor inside a textbox -> fallback to entire textbox content
      if (shape && shape.HasTextFrame && shape.TextFrame && shape.TextFrame.HasText) {
        const fullTr = shape.TextFrame.TextRange;
        const analyzed = analyzeWpsRawText(fullTr.Text);
        if (analyzed.cleanText.trim()) {
          return {
            ok: true,
            hostType: 'wpp',
            sourceType: 'ppt_shape',
            slideIndex,
            shapeName,
            trimRightCount: analyzed.trimRightCount,
            trailingSuffix: analyzed.trailingSuffix,
            text: analyzed.cleanText,
            coreRaw: analyzed.coreRaw,
            contextBefore: '',
            contextAfter: '',
            docName: pres.Name || ''
          };
        }
      }
    }

    // Type 2 (ppSelectionShapes): whole textbox/shape or table cell selected
    if (selType === 2 && shape) {
      if (shape.HasTable) {
        const found = findSelectedTableCell(shape);
        if (found && found.cell.Shape && found.cell.Shape.HasTextFrame) {
          const cellTr = found.cell.Shape.TextFrame.TextRange;
          const analyzed = analyzeWpsRawText(cellTr.Text);
          if (analyzed.cleanText.trim()) {
            return {
              ok: true,
              hostType: 'wpp',
              sourceType: 'ppt_table_cell',
              slideIndex,
              shapeName,
              tableRow: found.row,
              tableCol: found.col,
              trimRightCount: analyzed.trimRightCount,
              trailingSuffix: analyzed.trailingSuffix,
              text: analyzed.cleanText,
              coreRaw: analyzed.coreRaw,
              contextBefore: '',
              contextAfter: '',
              docName: pres.Name || ''
            };
          }
        }
      }

      if (shape.HasTextFrame && shape.TextFrame && shape.TextFrame.HasText) {
        const shapeTr = shape.TextFrame.TextRange;
        const analyzed = analyzeWpsRawText(shapeTr.Text);
        if (analyzed.cleanText.trim()) {
          return {
            ok: true,
            hostType: 'wpp',
            sourceType: 'ppt_shape',
            slideIndex,
            shapeName,
            trimRightCount: analyzed.trimRightCount,
            trailingSuffix: analyzed.trailingSuffix,
            text: analyzed.cleanText,
            coreRaw: analyzed.coreRaw,
            contextBefore: '',
            contextAfter: '',
            docName: pres.Name || ''
          };
        }
      }

      return {
        ok: false,
        reason: 'EMPTY_SHAPE',
        message: '当前选中的形状中没有文字，请选中包含文字的文本框或框选文字后再试'
      };
    }

    return {
      ok: false,
      reason: 'EMPTY',
      message: '请先在 PPT 中选中文本框或框选要修改/翻译的文字'
    };
  }

  function applyWppReplacement(snapshot, newText, app) {
    if (!app.ActivePresentation) {
      return { ok: false, message: '未找到活动的 WPS 演示文稿，无法写回' };
    }

    const wpsText = toWpsWriteText(newText);
    const suffix = snapshot && snapshot.trailingSuffix ? snapshot.trailingSuffix : '';
    const win = app.ActiveWindow;
    const sel = win && win.Selection;

    try {
      if (snapshot && snapshot.sourceType === 'ppt_text') {
        if (sel && sel.Type === 3 && sel.TextRange && sel.TextRange.Length > 0) {
          sel.TextRange.Text = wpsText + suffix;
          return { ok: true, mode: 'ppt_text_replace' };
        }
        const shape = resolveWppShape(app, snapshot);
        if (shape && shape.HasTextFrame && shape.TextFrame.TextRange && snapshot.start && snapshot.length) {
          const chars = shape.TextFrame.TextRange.Characters(snapshot.start, snapshot.length);
          chars.Text = wpsText + suffix;
          return { ok: true, mode: 'ppt_text_replace' };
        }
      }

      if (snapshot && snapshot.sourceType === 'ppt_table_cell') {
        const shape = resolveWppShape(app, snapshot);
        if (shape && shape.HasTable && snapshot.tableRow && snapshot.tableCol) {
          const cell = shape.Table.Cell(snapshot.tableRow, snapshot.tableCol);
          cell.Shape.TextFrame.TextRange.Text = wpsText + suffix;
          return { ok: true, mode: 'ppt_table_replace' };
        }
      }

      const shape = resolveWppShape(app, snapshot || {});
      if (shape && shape.HasTextFrame && shape.TextFrame && shape.TextFrame.TextRange) {
        shape.TextFrame.TextRange.Text = wpsText + suffix;
        return { ok: true, mode: 'ppt_shape_replace' };
      }

      return { ok: false, message: '未能定位原 PPT 文本框，请重新选中文字后再试' };
    } catch (err) {
      return { ok: false, message: `写入 PPT 失败：${err && err.message ? err.message : String(err)}` };
    }
  }

  function insertWppBelow(snapshot, newText, app) {
    if (!app.ActivePresentation) {
      return { ok: false, message: '未找到活动的 WPS 演示文稿，无法插入' };
    }

    const wpsText = toWpsWriteText(newText);
    const win = app.ActiveWindow;
    const sel = win && win.Selection;

    try {
      if (snapshot && snapshot.sourceType === 'ppt_text' && sel && sel.Type === 3 && sel.TextRange) {
        const tr = sel.TextRange;
        if (typeof tr.InsertAfter === 'function') {
          const prefix = tr.Text && tr.Text.endsWith('\r') ? '' : '\r';
          tr.InsertAfter(prefix + wpsText);
        } else {
          const analyzed = analyzeWpsRawText(tr.Text);
          tr.Text = analyzed.coreRaw + '\r' + wpsText + analyzed.trailingSuffix;
        }
        return { ok: true, mode: 'ppt_insert_below' };
      }

      if (snapshot && snapshot.sourceType === 'ppt_table_cell') {
        const shape = resolveWppShape(app, snapshot);
        if (shape && shape.HasTable && snapshot.tableRow && snapshot.tableCol) {
          const tr = shape.Table.Cell(snapshot.tableRow, snapshot.tableCol).Shape.TextFrame.TextRange;
          const analyzed = analyzeWpsRawText(tr.Text);
          tr.Text = analyzed.coreRaw + '\r' + wpsText + analyzed.trailingSuffix;
          return { ok: true, mode: 'ppt_table_insert_below' };
        }
      }

      const shape = resolveWppShape(app, snapshot || {});
      if (shape && shape.HasTextFrame && shape.TextFrame && shape.TextFrame.TextRange) {
        const tr = shape.TextFrame.TextRange;
        if (typeof tr.InsertAfter === 'function') {
          const prefix = tr.Text && tr.Text.endsWith('\r') ? '' : '\r';
          tr.InsertAfter(prefix + wpsText);
        } else {
          const analyzed = analyzeWpsRawText(tr.Text);
          tr.Text = analyzed.coreRaw + '\r' + wpsText + analyzed.trailingSuffix;
        }
        return { ok: true, mode: 'ppt_shape_insert_below' };
      }

      return { ok: false, message: '未能定位原 PPT 文本框，无法插入到下方' };
    } catch (err) {
      return { ok: false, message: `PPT 插入下方失败：${err && err.message ? err.message : String(err)}` };
    }
  }

  // ==================== Unified Public API ====================

  function captureSelection(overrideApp) {
    const app = getApp(overrideApp);
    if (!app) {
      return { ok: false, reason: 'NO_WPS', message: '未检测到 WPS 宿主环境' };
    }
    const hostType = detectHostType(app);
    if (hostType === 'wpp') {
      return captureWppSelection(app);
    }
    return captureWriterSelection(app);
  }

  function applyReplacement(snapshot, newText, options, overrideApp) {
    const app = getApp(overrideApp);
    if (!app) {
      return { ok: false, message: '未检测到 WPS 宿主环境，无法写回' };
    }
    const hostType = (snapshot && snapshot.hostType) || detectHostType(app);
    if (hostType === 'wpp') {
      return applyWppReplacement(snapshot, newText, app);
    }
    return applyWriterReplacement(snapshot, newText, options, app);
  }

  function insertBelow(snapshot, newText, overrideApp) {
    const app = getApp(overrideApp);
    if (!app) {
      return { ok: false, message: '未检测到 WPS 宿主环境，无法插入' };
    }
    const hostType = (snapshot && snapshot.hostType) || detectHostType(app);
    if (hostType === 'wpp') {
      return insertWppBelow(snapshot, newText, app);
    }
    return insertWriterBelow(snapshot, newText, app);
  }

  const exported = {
    analyzeWpsRawText,
    toWpsWriteText,
    detectHostType,
    captureSelection,
    applyReplacement,
    insertBelow
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  } else {
    global.WpsAiBridge = exported;
  }
})(typeof window !== 'undefined' ? window : globalThis);
