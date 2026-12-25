import hljs from './reader-assets/highlight.min.js';
import temml from './reader-assets/temml.mjs';

function wrap(element, className, tag = 'div') {
  const box = element.ownerDocument.createElement(tag);
  box.className = className;
  element.before(box);
  box.append(element);
  return box;
}

function codeBlock(pre, observe) {
  const doc = pre.ownerDocument;
  const code = pre.querySelector(':scope > code:only-child') ?? pre;
  const source = code.textContent;
  const language = /(?:^|\s)lang(?:uage)?-([^\s,]+)/i.exec(code.className || pre.className)?.[1];
  const grammar = language && hljs.getLanguage(language);
  if (grammar && !code.children.length && source.length <= 50000) {
    observe(pre, () => {
      // Search may have inserted marks since the chapter loaded.
      if (code.children.length || code.textContent !== source) return;
      code.innerHTML = hljs.highlight(source, { language, ignoreIllegals: true }).value;
    });
  }
  const box = wrap(pre, 'rk-code');
  const bar = doc.createElement('div');
  bar.className = 'rk-code-bar';
  const label = doc.createElement('span');
  label.textContent = grammar?.name || language || 'Code';
  bar.append(label);
  box.prepend(bar);

  function action(name, path) {
    const button = doc.createElement('button');
    button.type = 'button';
    button.title = name;
    button.setAttribute('aria-label', name);
    button.innerHTML = '<svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + path + '"/></svg>';
    bar.append(button);
    return button;
  }
  const lines = action('Wrap lines', 'M2 4h16M2 9h12a3 3 0 0 1 0 6h-4m2.5-2.5L10 15l2.5 2.5M2 15h4');
  lines.setAttribute('aria-pressed', 'false');
  lines.onclick = () => lines.setAttribute('aria-pressed', String(pre.classList.toggle('rk-wrap')));
  const copy = action('Copy code', 'M7 7h10v11H7zM4 14H3V2h10v2');
  const status = doc.createElement('span');
  status.setAttribute('role', 'status');
  copy.prepend(status);
  let timer;
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(source);
      status.textContent = 'Copied';
    } catch {
      status.textContent = 'Copy failed';
    }
    clearTimeout(timer);
    timer = setTimeout(() => { status.textContent = ''; }, 1800);
  };
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
function numericValue(text) {
  const value = text.replace(/^[€£$]/, '').replace(/%$/, '').replace(/^−/, '-');
  return /^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(value) ? Number(value.replaceAll(',', '')) : NaN;
}

function dataTable(table) {
  wrap(table, 'rk-table');
  const [header, ...rows] = [...table.rows].filter((row) => row.parentElement !== table.tFoot);
  if (rows.length < 2 || table.tBodies.length !== 1 || !header.cells.length ||
      [...header.cells].some((cell) => cell.tagName !== 'TH' || !cell.textContent.trim()) ||
      rows.some((row) => row.parentElement !== table.tBodies[0] || row.cells.length !== header.cells.length ||
        [...row.cells].every((cell) => cell.tagName === 'TH')) ||
      table.querySelector('[colspan], [rowspan], table')) return;

  let active;
  for (const cell of header.cells) {
    if (cell.querySelector('a, button')) continue;
    const column = cell.cellIndex;
    const values = rows.map((row) => {
      const text = row.cells[column].textContent.trim();
      return { row, text, value: numericValue(text) };
    });
    const numeric = values.some(({ text }) => text) && values.every(({ text, value }) => !text || Number.isFinite(value));
    if (numeric) {
      cell.classList.add('rk-number');
      for (const row of rows) row.cells[column].classList.add('rk-number');
    }
    const button = table.ownerDocument.createElement('button');
    button.type = 'button';
    button.title = 'Sort ascending, descending, then restore original order';
    const label = table.ownerDocument.createElement('span');
    label.append(...cell.childNodes);
    button.append(label);
    cell.append(button);
    button.onclick = () => {
      const previous = cell.getAttribute('aria-sort');
      active?.removeAttribute('aria-sort');
      active = cell;
      let ordered = rows;
      if (previous !== 'descending') {
        const direction = previous === 'ascending' ? -1 : 1;
        cell.setAttribute('aria-sort', direction === 1 ? 'ascending' : 'descending');
        ordered = values.toSorted((a, b) => {
          if (!a.text || !b.text) return Number(!a.text) - Number(!b.text);
          return direction * (numeric ? a.value - b.value : collator.compare(a.text, b.text));
        }).map(({ row }) => row);
      }
      for (const row of ordered) table.tBodies[0].append(row);
    };
  }
}

function equations(doc, root) {
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts = [];
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (/[$\\]/.test(node.data) && !node.parentElement.closest('math, pre, code, kbd, samp, script, style, svg, textarea')) texts.push(node);
  }
  const pattern = /(?<!\\)(?:\$\$(.+?)\$\$|\\\[(.+?)\\\]|\\\((.+?)\\\)|\$(?![\s$])([^\n$]+?)(?<![\\\s])\$(?![\d$]))/gs;
  for (const node of texts) {
    const fragment = doc.createDocumentFragment();
    let start = 0;
    for (const match of node.data.matchAll(pattern)) {
      const tex = match.slice(1).find(Boolean);
      if (tex.length > 4096 || (match[4] && /^\d[\d,.]*\s+\p{L}/u.test(tex))) continue;
      const span = doc.createElement('span');
      try {
        temml.render(tex, span, {
          displayMode: Boolean(match[1] || match[2]), trust: false, throwOnError: true, maxExpand: 500, maxSize: [10, 100],
        });
      } catch {
        continue;
      }
      fragment.append(node.data.slice(start, match.index), span);
      start = match.index + match[0].length;
    }
    if (start) {
      fragment.append(node.data.slice(start));
      node.replaceWith(fragment);
    }
  }
  for (const math of root.querySelectorAll('math[display="block"]')) {
    wrap(math, 'rk-equation', 'span');
  }
}

export function enhanceChapter(doc, root = doc.body) {
  equations(doc, root);
  // Keep toolbar geometry in the initial layout, but tokenize only nearby listings.
  const pending = new WeakMap();
  let observer;
  function observe(pre, highlight) {
    observer ??= new doc.defaultView.IntersectionObserver((entries) => {
      for (const { target, isIntersecting } of entries) {
        if (!isIntersecting) continue;
        observer.unobserve(target);
        pending.get(target)?.();
        pending.delete(target);
      }
    }, { root: doc, rootMargin: '400px 0px' });
    pending.set(pre, highlight);
    observer.observe(pre);
  }
  root.querySelectorAll('pre').forEach((pre) => codeBlock(pre, observe));
  root.querySelectorAll('table').forEach(dataTable);
  return () => observer?.disconnect();
}
