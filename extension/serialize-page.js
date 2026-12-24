(() => {
  if (typeof globalThis.__readknitSerializeHtml === 'function') {
    return;
  }

  const VOID = new Set([
    'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
    'link', 'meta', 'param', 'source', 'track', 'wbr',
  ]);
  const escapeText = (value) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const escapeAttribute = (value) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

  function serializeHtml(root) {
    if (!root) return '';
    const expand = new Set();
    const markAncestors = (element) => {
      for (let current = element; current; current = current.parentElement) {
        if (expand.has(current)) break;
        expand.add(current);
      }
    };
    const scan = (container, inShadow = false) => {
      let found = false;
      const elements = container.nodeType === 1
        ? [container, ...container.querySelectorAll('*')]
        : [...container.querySelectorAll('*')];
      for (const element of elements) {
        if (inShadow && element.localName === 'slot') {
          markAncestors(element);
        }
        if (!element.shadowRoot) continue;
        found = true;
        scan(element.shadowRoot, true);
        markAncestors(element);
      }
      return found;
    };
    if (!scan(root)) {
      return root.outerHTML;
    }
    const serializeNode = (node) => {
      if (node.nodeType === 3) return escapeText(node.nodeValue ?? '');
      if (node.nodeType !== 1) return '';
      const tag = node.localName;
      if (tag === 'slot' && typeof node.assignedNodes === 'function') {
        const assigned = node.assignedNodes({ flatten: true });
        const content = assigned.length ? assigned : [...node.childNodes];
        return content.map(serializeNode).join('');
      }
      if (!expand.has(node)) {
        return node.outerHTML;
      }
      let attributes = '';
      for (const { name, value } of node.attributes) {
        attributes += ` ${name}="${escapeAttribute(value)}"`;
      }
      if (VOID.has(tag)) {
        return `<${tag}${attributes}>`;
      }
      const children = node.shadowRoot ? [...node.shadowRoot.childNodes] : [...node.childNodes];
      const inner = children
        .filter((child) => !(node.shadowRoot && child.nodeType === 1
          && (child.localName === 'style' || (child.localName === 'link' && child.rel === 'stylesheet'))))
        .map(serializeNode)
        .join('');
      return `<${tag}${attributes}>${inner}</${tag}>`;
    };
    return serializeNode(root);
  }

  globalThis.__readknitSerializeHtml = serializeHtml;
})();
