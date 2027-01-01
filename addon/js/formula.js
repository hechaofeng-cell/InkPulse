(function (global) {
  'use strict';

  // Use local, self-contained SVG paths. Do not load packages requested by model output.
  global.MathJax = {
    startup: { typeset: false },
    options: { enableMenu: false },
    tex: { packages: ['base', 'ams', 'boldsymbol', 'newcommand'], maxMacros: 500, maxBuffer: 16384 },
    svg: { fontCache: 'none' }
  };

  function splitResult(text, mode) {
    if (mode === 'text' || mode === 'table') return [{ text }];
    const delimiters = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|(?<!\\)\$([^\n$]+?)\$|\\begin\{(aligned|align\*?|equation\*?|gather\*?|cases|[bpvV]?matrix)\}[\s\S]*?\\end\{\5\}/g;
    const parts = [];
    let start = 0;
    for (const match of text.matchAll(delimiters)) {
      if (match.index > start) parts.push({ text: text.slice(start, match.index) });
      parts.push({ formula: (match[1] || match[2] || match[3] || match[4] || match[0]).trim() });
      start = match.index + match[0].length;
    }
    if (start < text.length) parts.push({ text: text.slice(start) });
    if (mode === 'formula' && text.trim() && (!start || parts.some(p => p.text?.trim()))) {
      return [{ formula: text.trim() }];
    }
    return parts;
  }

  // MathJax rejects \tag inside aligned. Typeset labels inline so the
  // exported SVG stays tightly cropped, while leaving the OCR source intact.
  function displaySource(source) {
    return source.replace(/\\tag(\*?)\s*\{([^{}]*)\}/g, (_, star, label) =>
      '\\qquad ' + (star ? '{' + label + '}' : '(' + label + ')'));
  }

  function render(formula) {
    const node = global.MathJax.tex2svg(displaySource(formula), { display: true });
    const svg = node.querySelector('svg');
    if (!svg || node.querySelector('[data-mjx-error], [data-mml-node="merror"], [fill="red"], a, image, foreignObject')) {
      throw new Error('公式无法排版，请检查 LaTeX 源码。');
    }
    return svg;
  }

  async function rasterize(formula) {
    const svg = render(formula);
    const view = svg.viewBox.baseVal;
    if (!(view.width > 0 && view.height > 0)) throw new Error('请检查公式尺寸。');
    const scale = Math.min(0.012, 410 / view.width, 560 / view.height);
    const width = Math.ceil(view.width * scale) + 4;
    const height = Math.ceil(view.height * scale) + 4;
    const canvas = document.createElement('canvas');
    canvas.width = width * 4;
    canvas.height = height * 4;
    svg.setAttribute('width', canvas.width - 16);
    svg.setAttribute('height', canvas.height - 16);
    svg.style.color = 'black';
    const img = new Image();
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(svg));
    await img.decode();
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 8, 8);
    return { png: canvas.toDataURL('image/png'), width, height };
  }

  const api = { splitResult, displaySource, render, rasterize };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.InkFormula = api;
})(typeof window !== 'undefined' ? window : globalThis);
