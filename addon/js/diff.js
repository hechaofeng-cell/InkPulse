(function (global) {
  'use strict';

  // Hard cap on DP matrix cells: 1,000,000 Uint32 entries ~= 4 MB max memory
  const MAX_DP_CELLS = 1000000;

  /**
   * Splits mixed Chinese/English text into natural diff tokens:
   * - English words & numbers stay together
   * - Consecutive horizontal spaces stay together
   * - Newlines are standalone tokens
   * - Chinese characters & punctuation are single-character tokens
   */
  function tokenize(text) {
    const str = String(text || '');
    if (!str) return [];
    const tokens = str.match(/[A-Za-z0-9_]+(?:['.-][A-Za-z0-9_]+)*|\r\n|\n|[ \t]+|[\s\S]/g);
    return tokens || [];
  }

  function mergeOps(ops) {
    const merged = [];
    for (const op of ops) {
      if (!op.text) continue;
      const last = merged[merged.length - 1];
      if (last && last.type === op.type) {
        last.text += op.text;
      } else {
        merged.push({ type: op.type, text: op.text });
      }
    }
    return merged;
  }

  function trimCommonEnds(aAll, bAll) {
    let prefix = 0;
    const minLen = Math.min(aAll.length, bAll.length);
    while (prefix < minLen && aAll[prefix] === bAll[prefix]) {
      prefix++;
    }

    let suffix = 0;
    while (
      suffix < minLen - prefix &&
      aAll[aAll.length - 1 - suffix] === bAll[bAll.length - 1 - suffix]
    ) {
      suffix++;
    }

    return {
      prefixText: aAll.slice(0, prefix).join(''),
      suffixText: suffix > 0 ? aAll.slice(aAll.length - suffix).join('') : '',
      a: aAll.slice(prefix, aAll.length - suffix),
      b: bAll.slice(prefix, bAll.length - suffix)
    };
  }

  /**
   * O(N + M) zero-matrix linear block diff used when even line-level LCS would exceed MAX_DP_CELLS.
   * Preserves exact lossless reconstruction of both originalText and revisedText.
   */
  function computeLinearLineDiff(aLines, bLines) {
    const ops = [];
    const bIndexMap = new Map();
    for (let j = 0; j < bLines.length; j++) {
      const line = bLines[j];
      if (line === '\n') continue;
      const bucket = bIndexMap.get(line);
      if (bucket) {
        if (bucket.length < 8) bucket.push(j);
      } else {
        bIndexMap.set(line, [j]);
      }
    }

    let i = 0;
    let j = 0;
    const lookaheadWindow = 40;

    while (i < aLines.length && j < bLines.length) {
      if (aLines[i] === bLines[j]) {
        ops.push({ type: 'equal', text: aLines[i] });
        i++;
        j++;
        continue;
      }

      // Check if aLines[i] appears soon in bLines
      const candidates = bIndexMap.get(aLines[i]);
      let matchedB = -1;
      if (candidates) {
        for (let k = 0; k < candidates.length; k++) {
          const idx = candidates[k];
          if (idx >= j && idx <= j + lookaheadWindow) {
            matchedB = idx;
            break;
          }
        }
      }

      if (matchedB !== -1) {
        while (j < matchedB) {
          ops.push({ type: 'insert', text: bLines[j++] });
        }
        ops.push({ type: 'equal', text: aLines[i] });
        i++;
        j++;
      } else {
        ops.push({ type: 'delete', text: aLines[i++] });
      }
    }

    while (i < aLines.length) {
      ops.push({ type: 'delete', text: aLines[i++] });
    }
    while (j < bLines.length) {
      ops.push({ type: 'insert', text: bLines[j++] });
    }
    return ops;
  }

  /**
   * Computes inline diff ops (`equal`, `delete`, `insert`) between original and revised text.
   * Uses common prefix/suffix trimming + bounded DP LCS (token-level -> line-level -> O(N+M) linear cap).
   */
  function computeDiffWithMeta(originalText, revisedText) {
    const aAll = tokenize(originalText);
    const bAll = tokenize(revisedText);
    const trimmed = trimCommonEnds(aAll, bAll);

    const ops = [];
    if (trimmed.prefixText) ops.push({ type: 'equal', text: trimmed.prefixText });

    const { a, b } = trimmed;

    if (a.length === 0 && b.length === 0) {
      if (trimmed.suffixText) ops.push({ type: 'equal', text: trimmed.suffixText });
      return { ops: mergeOps(ops), granularity: 'token', degraded: false };
    }

    if (a.length === 0) {
      ops.push({ type: 'insert', text: b.join('') });
      if (trimmed.suffixText) ops.push({ type: 'equal', text: trimmed.suffixText });
      return { ops: mergeOps(ops), granularity: 'token', degraded: false };
    }

    if (b.length === 0) {
      ops.push({ type: 'delete', text: a.join('') });
      if (trimmed.suffixText) ops.push({ type: 'equal', text: trimmed.suffixText });
      return { ops: mergeOps(ops), granularity: 'token', degraded: false };
    }

    if (a.length * b.length <= MAX_DP_CELLS) {
      ops.push(...computeLcsOps(a, b));
      if (trimmed.suffixText) ops.push({ type: 'equal', text: trimmed.suffixText });
      return { ops: mergeOps(ops), granularity: 'token', degraded: false };
    }

    // Fallback 1: Line-level DP LCS with common line trimming & the same hard memory cap
    const lineTrimmed = trimCommonEnds(a.join('').split(/(\n)/), b.join('').split(/(\n)/));
    if (lineTrimmed.prefixText) ops.push({ type: 'equal', text: lineTrimmed.prefixText });

    let granularity = 'line';
    if (lineTrimmed.a.length === 0 && lineTrimmed.b.length > 0) {
      ops.push({ type: 'insert', text: lineTrimmed.b.join('') });
    } else if (lineTrimmed.b.length === 0 && lineTrimmed.a.length > 0) {
      ops.push({ type: 'delete', text: lineTrimmed.a.join('') });
    } else if (lineTrimmed.a.length * lineTrimmed.b.length <= MAX_DP_CELLS) {
      ops.push(...computeLcsOps(lineTrimmed.a, lineTrimmed.b));
    } else {
      // Fallback 2: Hard-capped O(N+M) linear line diff (never allocates a huge matrix)
      granularity = 'linear';
      ops.push(...computeLinearLineDiff(lineTrimmed.a, lineTrimmed.b));
    }

    if (lineTrimmed.suffixText) ops.push({ type: 'equal', text: lineTrimmed.suffixText });
    if (trimmed.suffixText) ops.push({ type: 'equal', text: trimmed.suffixText });
    return { ops: mergeOps(ops), granularity, degraded: true };
  }

  function computeDiff(originalText, revisedText) {
    return computeDiffWithMeta(originalText, revisedText).ops;
  }

  function computeLcsOps(a, b) {
    const n = a.length;
    const m = b.length;
    const cols = m + 1;
    // Flat Uint32Array for speed and bounded memory (<= 4 MB under MAX_DP_CELLS)
    const dp = new Uint32Array((n + 1) * cols);

    for (let i = n - 1; i >= 0; i--) {
      const rowOffset = i * cols;
      const nextRowOffset = (i + 1) * cols;
      const ai = a[i];
      for (let j = m - 1; j >= 0; j--) {
        if (ai === b[j]) {
          dp[rowOffset + j] = dp[nextRowOffset + j + 1] + 1;
        } else {
          const down = dp[nextRowOffset + j];
          const right = dp[rowOffset + j + 1];
          dp[rowOffset + j] = down >= right ? down : right;
        }
      }
    }

    const result = [];
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (a[i] === b[j]) {
        result.push({ type: 'equal', text: a[i] });
        i++;
        j++;
      } else if (dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)]) {
        result.push({ type: 'delete', text: a[i] });
        i++;
      } else {
        result.push({ type: 'insert', text: b[j] });
        j++;
      }
    }
    while (i < n) {
      result.push({ type: 'delete', text: a[i++] });
    }
    while (j < m) {
      result.push({ type: 'insert', text: b[j++] });
    }
    return result;
  }

  function summarizeDiff(ops) {
    let added = 0;
    let removed = 0;
    for (const op of ops) {
      const len = op.text.replace(/\s+/g, '').length;
      if (op.type === 'insert') added += len;
      else if (op.type === 'delete') removed += len;
    }
    return { added, removed, changed: added > 0 || removed > 0 };
  }

  const exported = {
    MAX_DP_CELLS,
    tokenize,
    computeDiff,
    computeDiffWithMeta,
    summarizeDiff
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  } else {
    global.WpsAiDiff = exported;
  }
})(typeof window !== 'undefined' ? window : globalThis);
