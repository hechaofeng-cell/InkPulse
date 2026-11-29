(function (global) {
  'use strict';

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

  /**
   * Computes inline diff ops (`equal`, `delete`, `insert`) between original and revised text.
   * Uses common prefix/suffix trimming + DP LCS (with automatic sentence-level fallback for very large texts).
   */
  function computeDiff(originalText, revisedText) {
    const aAll = tokenize(originalText);
    const bAll = tokenize(revisedText);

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

    const prefixText = aAll.slice(0, prefix).join('');
    const suffixText = suffix > 0 ? aAll.slice(aAll.length - suffix).join('') : '';

    const a = aAll.slice(prefix, aAll.length - suffix);
    const b = bAll.slice(prefix, bAll.length - suffix);

    const ops = [];
    if (prefixText) ops.push({ type: 'equal', text: prefixText });

    if (a.length === 0 && b.length === 0) {
      if (suffixText) ops.push({ type: 'equal', text: suffixText });
      return mergeOps(ops);
    }

    if (a.length === 0) {
      ops.push({ type: 'insert', text: b.join('') });
      if (suffixText) ops.push({ type: 'equal', text: suffixText });
      return mergeOps(ops);
    }

    if (b.length === 0) {
      ops.push({ type: 'delete', text: a.join('') });
      if (suffixText) ops.push({ type: 'equal', text: suffixText });
      return mergeOps(ops);
    }

    // Guard against O(N*M) blowup on extremely long selections (> 1800 tokens each)
    if (a.length * b.length > 2500000) {
      const aLines = a.join('').split(/(\n)/);
      const bLines = b.join('').split(/(\n)/);
      const midOps = computeLcsOps(aLines, bLines);
      ops.push(...midOps);
      if (suffixText) ops.push({ type: 'equal', text: suffixText });
      return mergeOps(ops);
    }

    ops.push(...computeLcsOps(a, b));
    if (suffixText) ops.push({ type: 'equal', text: suffixText });
    return mergeOps(ops);
  }

  function computeLcsOps(a, b) {
    const n = a.length;
    const m = b.length;
    const cols = m + 1;
    // Flat Uint32Array for speed and low memory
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
    tokenize,
    computeDiff,
    summarizeDiff
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  } else {
    global.WpsAiDiff = exported;
  }
})(typeof window !== 'undefined' ? window : globalThis);
