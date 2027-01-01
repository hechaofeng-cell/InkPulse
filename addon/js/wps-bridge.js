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

  function safeStrProp(obj, prop) {
    try {
      if (obj && obj[prop] !== undefined && obj[prop] !== null) {
        return String(obj[prop]);
      }
    } catch (_) {
      // ignore
    }
    return '';
  }

  function safeIdProp(obj, prop) {
    try {
      if (obj && obj[prop] !== undefined && obj[prop] !== null) {
        return obj[prop];
      }
    } catch (_) {
      // ignore
    }
    return null;
  }

  function matchesSnapshotText(rawText, snapshot) {
    if (!snapshot) return false;
    const analyzed = analyzeWpsRawText(rawText);
    return analyzed.cleanText === snapshot.text || analyzed.coreRaw === snapshot.coreRaw;
  }

  // ==================== WPS Writer (wps) ====================

  function isSameWriterDocument(doc, snapshot) {
    if (!doc || !snapshot) return false;
    const curFull = safeStrProp(doc, 'FullName');
    const curName = safeStrProp(doc, 'Name');
    const curPath = safeStrProp(doc, 'Path');

    if (snapshot.docFullName && curFull && curFull !== snapshot.docFullName) {
      return false;
    }
    if (snapshot.docPath && curPath && curPath !== snapshot.docPath) {
      return false;
    }
    if (snapshot.docName && curName && curName !== snapshot.docName) {
      return false;
    }
    // If snapshot captured a FullName/Name, current doc must not have vanished identity
    if (snapshot.docFullName && !curFull && curName && snapshot.docName && curName !== snapshot.docName) {
      return false;
    }
    return true;
  }

  function resolveWriterRangeStrict(doc, snapshot) {
    if (!isSameWriterDocument(doc, snapshot)) {
      return {
        ok: false,
        reason: 'DOC_CHANGED',
        message: '当前活动 WPS 文档已切换（与最初选中文本的文档不一致），已停止写回以防误改。请切回原文档后再试。'
      };
    }

    if (!snapshot || typeof snapshot.start !== 'number' || typeof snapshot.end !== 'number') {
      return {
        ok: false,
        reason: 'INVALID_SNAPSHOT',
        message: '缺少原始选区定位信息，已取消写回，请重新选中文本后再试。'
      };
    }

    let candidate = null;
    try {
      const docEnd = doc.Content && typeof doc.Content.End === 'number' ? doc.Content.End : Infinity;
      if (snapshot.start < 0 || snapshot.end > docEnd || snapshot.end < snapshot.start) {
        return {
          ok: false,
          reason: 'SELECTION_CHANGED',
          message: '原选区位置已超出当前文档范围，已停止写回以防替换错误内容，请重新选中文本后再试。'
        };
      }
      candidate = doc.Range(snapshot.start, snapshot.end);
    } catch (_) {
      candidate = null;
    }

    if (!candidate || !matchesSnapshotText(candidate.Text, snapshot)) {
      return {
        ok: false,
        reason: 'SELECTION_CHANGED',
        message: '原选区位置或原文内容已发生变化，已停止写回以防替换错误内容，请重新选中文本后再试。'
      };
    }

    return { ok: true, range: candidate };
  }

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
      docName: safeStrProp(doc, 'Name'),
      docFullName: safeStrProp(doc, 'FullName'),
      docPath: safeStrProp(doc, 'Path')
    };
  }

  function applyWriterReplacement(snapshot, newText, options, app) {
    const opts = options || {};
    const doc = app.ActiveDocument;
    if (!doc) {
      return { ok: false, reason: 'NO_DOC', message: '未找到活动的 WPS 文档，无法写回' };
    }

    const verified = resolveWriterRangeStrict(doc, snapshot);
    if (!verified.ok) {
      return verified;
    }

    const targetRange = verified.range;
    const wpsText = toWpsWriteText(newText);

    try {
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
      return { ok: false, reason: 'NO_DOC', message: '未找到活动的 WPS 文档，无法插入' };
    }

    const verified = resolveWriterRangeStrict(doc, snapshot);
    if (!verified.ok) {
      return verified;
    }

    const wpsText = toWpsWriteText(newText);

    try {
      const insertPos = verified.range.End;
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

  function getActiveSlideInfo(sel, pres) {
    try {
      if (sel && sel.SlideRange && sel.SlideRange.Count >= 1) {
        const slide = sel.SlideRange.Item(1);
        return {
          slide,
          slideIndex: safeIdProp(slide, 'SlideIndex') || 1,
          slideId: safeIdProp(slide, 'SlideID')
        };
      }
    } catch (_) {
      // ignore
    }
    try {
      if (pres && pres.Windows && pres.Windows.Count >= 1) {
        const view = pres.Windows.Item(1).View;
        if (view && view.Slide) {
          return {
            slide: view.Slide,
            slideIndex: safeIdProp(view.Slide, 'SlideIndex') || 1,
            slideId: safeIdProp(view.Slide, 'SlideID')
          };
        }
      }
    } catch (_) {
      // ignore
    }
    return { slide: null, slideIndex: 1, slideId: null };
  }

  function isSameWppPresentation(pres, snapshot) {
    if (!pres || !snapshot) return false;
    const curFull = safeStrProp(pres, 'FullName');
    const curName = safeStrProp(pres, 'Name');
    if (snapshot.docFullName && curFull && curFull !== snapshot.docFullName) {
      return false;
    }
    if (snapshot.docName && curName && curName !== snapshot.docName) {
      return false;
    }
    return true;
  }

  function doesSlideMatch(slideInfo, snapshot) {
    if (!slideInfo || !snapshot) return false;
    if (snapshot.slideId !== null && snapshot.slideId !== undefined) {
      if (slideInfo.slideId !== null && slideInfo.slideId !== undefined) {
        return slideInfo.slideId === snapshot.slideId;
      }
    }
    if (snapshot.slideIndex && slideInfo.slideIndex) {
      return slideInfo.slideIndex === snapshot.slideIndex;
    }
    return false;
  }

  function doesShapeMatch(shape, snapshot) {
    if (!shape || !snapshot) return false;
    const curId = safeIdProp(shape, 'Id');
    const curName = safeStrProp(shape, 'Name');
    if (snapshot.shapeId !== null && snapshot.shapeId !== undefined && curId !== null) {
      if (curId !== snapshot.shapeId) return false;
    }
    if (snapshot.shapeName && curName !== snapshot.shapeName) {
      return false;
    }
    return Boolean(snapshot.shapeName || (snapshot.shapeId !== null && snapshot.shapeId !== undefined));
  }

  function resolveWppSlideStrict(pres, snapshot) {
    if (!pres || !pres.Slides) return null;

    // 1. Prefer lookup by immutable SlideID if available
    if (snapshot.slideId !== null && snapshot.slideId !== undefined) {
      try {
        if (typeof pres.Slides.FindBySlideID === 'function') {
          const found = pres.Slides.FindBySlideID(snapshot.slideId);
          if (found) return found;
        }
      } catch (_) {
        // fallback to linear scan
      }
      try {
        const count = typeof pres.Slides.Count === 'number' ? pres.Slides.Count : 0;
        for (let i = 1; i <= count; i++) {
          const s = pres.Slides.Item(i);
          if (s && safeIdProp(s, 'SlideID') === snapshot.slideId) {
            return s;
          }
        }
        if (count > 0) return null;
      } catch (_) {
        // fallback to index lookup below
      }
    }

    // 2. Fallback to SlideIndex with identity check
    if (snapshot.slideIndex) {
      try {
        const slide = pres.Slides.Item(snapshot.slideIndex);
        if (!slide) return null;
        const foundId = safeIdProp(slide, 'SlideID');
        if (snapshot.slideId !== null && snapshot.slideId !== undefined && foundId !== null && foundId !== snapshot.slideId) {
          return null;
        }
        const foundIdx = safeIdProp(slide, 'SlideIndex');
        if (foundIdx !== null && foundIdx !== snapshot.slideIndex) {
          return null;
        }
        return slide;
      } catch (_) {
        return null;
      }
    }

    return null;
  }

  function resolveWppShapeStrict(app, snapshot) {
    const pres = app.ActivePresentation;
    if (!pres) {
      return { ok: false, reason: 'NO_DOC', message: '未找到活动的 WPS 演示文稿，无法写回' };
    }
    if (!isSameWppPresentation(pres, snapshot)) {
      return {
        ok: false,
        reason: 'DOC_CHANGED',
        message: '当前活动的 PPT 文稿已切换，已停止写回以防覆盖错误幻灯片。请切回原 PPT 后再试。'
      };
    }

    const win = app.ActiveWindow;
    const sel = win && win.Selection;
    const activeSlideInfo = getActiveSlideInfo(sel, pres);
    const onOriginalSlide = doesSlideMatch(activeSlideInfo, snapshot);

    // Only accept live selection shape if it is confirmed to be on the EXACT same slide & shape
    const liveShape = sel ? getFirstShapeFromSelection(sel) : null;
    if (onOriginalSlide && liveShape && doesShapeMatch(liveShape, snapshot)) {
      return { ok: true, shape: liveShape, onOriginalSlide: true };
    }

    // Strictly resolve from the captured slide (never accept a same-named shape on another slide)
    const slide = resolveWppSlideStrict(pres, snapshot);
    if (!slide || !slide.Shapes) {
      return {
        ok: false,
        reason: 'SLIDE_CHANGED',
        message: '未能定位最初选中的幻灯片（可能已切换或删除），已停止写回，请重新选中后再试。'
      };
    }

    const shapes = slide.Shapes;
    const count = typeof shapes.Count === 'number' ? shapes.Count : 0;

    // 1. Prefer exact shapeId match when available
    if (snapshot.shapeId !== null && snapshot.shapeId !== undefined && count > 0) {
      for (let i = 1; i <= count; i++) {
        try {
          const candidate = shapes.Item(i);
          if (candidate && safeIdProp(candidate, 'Id') === snapshot.shapeId) {
            return { ok: true, shape: candidate, onOriginalSlide };
          }
        } catch (_) {
          // continue
        }
      }
      return {
        ok: false,
        reason: 'SHAPE_CHANGED',
        message: '未能定位原 PPT 文本框（对象 ID 已变化或被删除），已停止写回，请重新选中后再试。'
      };
    }

    // 2. Match by shapeName on the verified slide only
    if (snapshot.shapeName) {
      if (count > 0) {
        for (let i = 1; i <= count; i++) {
          try {
            const candidate = shapes.Item(i);
            if (candidate && safeStrProp(candidate, 'Name') === snapshot.shapeName) {
              return { ok: true, shape: candidate, onOriginalSlide };
            }
          } catch (_) {
            // continue
          }
        }
      } else {
        try {
          const byName = shapes.Item(snapshot.shapeName);
          if (byName && safeStrProp(byName, 'Name') === snapshot.shapeName) {
            return { ok: true, shape: byName, onOriginalSlide };
          }
        } catch (_) {
          // ignore
        }
      }
    }

    return {
      ok: false,
      reason: 'SHAPE_CHANGED',
      message: '未能定位原幻灯片中的目标文本框，已停止写回以防误改，请重新选中后再试。'
    };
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
    const { slideIndex, slideId } = getActiveSlideInfo(sel, pres);
    const shape = getFirstShapeFromSelection(sel);
    const shapeName = safeStrProp(shape, 'Name');
    const shapeId = safeIdProp(shape, 'Id');
    const docName = safeStrProp(pres, 'Name');
    const docFullName = safeStrProp(pres, 'FullName');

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
            slideId,
            shapeName,
            shapeId,
            trimRightCount: analyzed.trimRightCount,
            trailingSuffix: analyzed.trailingSuffix,
            text: analyzed.cleanText,
            coreRaw: analyzed.coreRaw,
            contextBefore: shapeContext && shapeContext !== analyzed.cleanText ? shapeContext.slice(0, 140) : '',
            contextAfter: '',
            docName,
            docFullName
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
            slideId,
            shapeName,
            shapeId,
            trimRightCount: analyzed.trimRightCount,
            trailingSuffix: analyzed.trailingSuffix,
            text: analyzed.cleanText,
            coreRaw: analyzed.coreRaw,
            contextBefore: '',
            contextAfter: '',
            docName,
            docFullName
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
              slideId,
              shapeName,
              shapeId,
              tableRow: found.row,
              tableCol: found.col,
              trimRightCount: analyzed.trimRightCount,
              trailingSuffix: analyzed.trailingSuffix,
              text: analyzed.cleanText,
              coreRaw: analyzed.coreRaw,
              contextBefore: '',
              contextAfter: '',
              docName,
              docFullName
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
            slideId,
            shapeName,
            shapeId,
            trimRightCount: analyzed.trimRightCount,
            trailingSuffix: analyzed.trailingSuffix,
            text: analyzed.cleanText,
            coreRaw: analyzed.coreRaw,
            contextBefore: '',
            contextAfter: '',
            docName,
            docFullName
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

  function resolveWppTargetTextRange(app, snapshot) {
    const resolved = resolveWppShapeStrict(app, snapshot);
    if (!resolved.ok) return resolved;

    const { shape, onOriginalSlide } = resolved;
    const win = app.ActiveWindow;
    const sel = win && win.Selection;

    if (snapshot.sourceType === 'ppt_text') {
      // Prefer live TextRange ONLY when still on the verified slide & shape AND text matches
      if (onOriginalSlide && sel && sel.Type === 3 && sel.TextRange && sel.TextRange.Length > 0) {
        const liveShape = getFirstShapeFromSelection(sel);
        if (liveShape && doesShapeMatch(liveShape, snapshot) && matchesSnapshotText(sel.TextRange.Text, snapshot)) {
          return { ok: true, mode: 'ppt_text_replace', insertMode: 'ppt_insert_below', textRange: sel.TextRange };
        }
      }
      // Fallback strictly to captured character slice inside the verified shape
      if (
        shape &&
        shape.HasTextFrame &&
        shape.TextFrame &&
        shape.TextFrame.TextRange &&
        typeof shape.TextFrame.TextRange.Characters === 'function' &&
        snapshot.start &&
        snapshot.length
      ) {
        const chars = shape.TextFrame.TextRange.Characters(snapshot.start, snapshot.length);
        if (chars && matchesSnapshotText(chars.Text, snapshot)) {
          return { ok: true, mode: 'ppt_text_replace', insertMode: 'ppt_insert_below', textRange: chars };
        }
      }
      return {
        ok: false,
        reason: 'SELECTION_CHANGED',
        message: '原 PPT 选中文字位置或内容已发生变化，已停止写回以防误改，请重新选中文字后再试。'
      };
    }

    if (snapshot.sourceType === 'ppt_table_cell') {
      if (shape && shape.HasTable && snapshot.tableRow && snapshot.tableCol) {
        const cell = shape.Table.Cell(snapshot.tableRow, snapshot.tableCol);
        const tr = cell && cell.Shape && cell.Shape.TextFrame ? cell.Shape.TextFrame.TextRange : null;
        if (tr && matchesSnapshotText(tr.Text, snapshot)) {
          return { ok: true, mode: 'ppt_table_replace', insertMode: 'ppt_table_insert_below', textRange: tr, useDirectConcat: true };
        }
      }
      return {
        ok: false,
        reason: 'SELECTION_CHANGED',
        message: '原 PPT 表格单元格内容已发生变化，已停止写回以防误改，请重新选中后再试。'
      };
    }

    if (shape && shape.HasTextFrame && shape.TextFrame && shape.TextFrame.TextRange) {
      const tr = shape.TextFrame.TextRange;
      if (matchesSnapshotText(tr.Text, snapshot)) {
        return { ok: true, mode: 'ppt_shape_replace', insertMode: 'ppt_shape_insert_below', textRange: tr };
      }
      return {
        ok: false,
        reason: 'SELECTION_CHANGED',
        message: '原 PPT 文本框内容已发生变化，已停止写回以防覆盖错误内容，请重新选中后再试。'
      };
    }

    return {
      ok: false,
      reason: 'SHAPE_CHANGED',
      message: '未能定位原 PPT 文本框，请重新选中文字后再试'
    };
  }

  function applyWppReplacement(snapshot, newText, app) {
    if (!app.ActivePresentation) {
      return { ok: false, reason: 'NO_DOC', message: '未找到活动的 WPS 演示文稿，无法写回' };
    }

    const target = resolveWppTargetTextRange(app, snapshot);
    if (!target.ok) return target;

    const wpsText = toWpsWriteText(newText);
    const suffix = snapshot && snapshot.trailingSuffix ? snapshot.trailingSuffix : '';

    try {
      target.textRange.Text = wpsText + suffix;
      return { ok: true, mode: target.mode };
    } catch (err) {
      return { ok: false, message: `写入 PPT 失败：${err && err.message ? err.message : String(err)}` };
    }
  }

  function insertWppBelow(snapshot, newText, app) {
    if (!app.ActivePresentation) {
      return { ok: false, reason: 'NO_DOC', message: '未找到活动的 WPS 演示文稿，无法插入' };
    }

    const target = resolveWppTargetTextRange(app, snapshot);
    if (!target.ok) return target;

    const wpsText = toWpsWriteText(newText);
    const tr = target.textRange;

    try {
      if (!target.useDirectConcat && typeof tr.InsertAfter === 'function') {
        const prefix = tr.Text && tr.Text.endsWith('\r') ? '' : '\r';
        tr.InsertAfter(prefix + wpsText);
      } else {
        const analyzed = analyzeWpsRawText(tr.Text);
        tr.Text = analyzed.coreRaw + '\r' + wpsText + analyzed.trailingSuffix;
      }
      return { ok: true, mode: target.insertMode };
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
      return { ok: false, reason: 'NO_WPS', message: '未检测到 WPS 宿主环境，无法写回' };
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
      return { ok: false, reason: 'NO_WPS', message: '未检测到 WPS 宿主环境，无法插入' };
    }
    const hostType = (snapshot && snapshot.hostType) || detectHostType(app);
    if (hostType === 'wpp') {
      return insertWppBelow(snapshot, newText, app);
    }
    return insertWriterBelow(snapshot, newText, app);
  }

  function captureVisionTarget(overrideApp) {
    try {
      const app = getApp(overrideApp);
      if (!app) return null;
      if (detectHostType(app) === 'wpp') {
        const snapshot = captureWppSelection(app);
        return snapshot.ok ? snapshot : null;
      }
      const doc = app.ActiveDocument;
      const range = app.Selection.Range;
      const docFullName = safeStrProp(doc, 'FullName');
      const docName = safeStrProp(doc, 'Name');
      if ((!docName && !docFullName) || !Number.isInteger(range.End)) return null;
      return { hostType: 'wps', docFullName, docName, start: range.Start, end: range.End,
        story: safeIdProp(range, 'StoryType'), text: safeStrProp(range, 'Text') };
    } catch (_) {
      return null;
    }
  }

  function insertVisionResult(target, text, overrideApp) {
    const app = getApp(overrideApp);
    if (!target || !app || !text.trim()) return { ok: false, message: '请复制后手动粘贴' };
    if (target.hostType === 'wpp') return insertBelow(target, text, app);
    const current = captureVisionTarget(app);
    if (!current || Object.keys(target).some(key => target[key] !== current[key])) {
      return { ok: false, message: '文档或光标已改变，已停止插入。请复制结果。' };
    }
    try {
      const range = app.Selection.Range;
      if (range.Start !== target.start || range.End !== target.end) throw new Error();
      range.InsertAfter(toWpsWriteText(text));
      return { ok: true };
    } catch (_) {
      return { ok: false, message: '当前位置无法插入，请复制后粘贴。' };
    }
  }

  function insertVisionParts(target, parts, overrideApp) {
    const app = getApp(overrideApp);
    const current = captureVisionTarget(app);
    if (!target || target.hostType !== 'wps' || !current || Object.keys(target).some(key => target[key] !== current[key])) {
      return { ok: false, message: '插入位置已变化，请再次点击插入。' };
    }
    if (target.story !== null && target.story !== 1) {
      return { ok: false, message: '请在正文中插入，或复制公式图片后粘贴。' };
    }
    let inserted = 0;
    try {
      const doc = app.ActiveDocument;
      const shapes = doc.InlineShapes;
      if (!shapes || typeof shapes.AddPicture !== 'function') throw new Error();
      // Work backwards from one collapsed anchor, preserving the selected text.
      for (const part of parts.slice().reverse()) {
        const anchor = doc.Range(target.end, target.end);
        if (anchor.Start !== target.end || anchor.End !== target.end) throw new Error();
        if (part.file) {
          const shape = shapes.AddPicture(part.file, false, true, anchor);
          inserted++;
          if (shape) {
            try {
              shape.Width = part.width;
              shape.Height = part.height;
              shape.AlternativeText = part.formula;
            } catch (_) { /* Some hosts only support the original image size. */ }
          }
        } else if (part.text) {
          anchor.InsertAfter(toWpsWriteText(part.text));
          inserted++;
        } else {
          throw new Error();
        }
      }
      return { ok: true };
    } catch (_) {
      return { ok: false, message: inserted ? '只插入了部分内容，请在 WPS 中撤销后重试。' : '无法嵌入公式，请复制公式图片并粘贴。' };
    }
  }

  const exported = {
    insertVisionParts,
    captureVisionTarget,
    insertVisionResult,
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
