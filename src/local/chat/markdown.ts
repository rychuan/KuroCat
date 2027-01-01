export type MdInline =
  | { type: 'text'; text: string }
  | {type: 'code'; text: string }
  | { type: 'strong'; text: string };

export type MdNode =
  | { type: 'p'; children: MdInline[] }
  | { type: 'ul'; items: MdInline[][] }
  | { type: 'code'; lang: string; text: string };

const INLINE = /(`[^`]+`|\*\*[^*]+\*\*)/g;
const FENCE = /```([\w-]*)[^\n]*\n?/g;

export function parseInline(text: string): MdInline[] {
  const out: MdInline[] = [];
  let last = 0;
  for (const match of text.matchAll(INLINE)) {
    const token = match[0];
    const at = match.index ?? 0;
    if (at > last) out.push({ type: 'text', text: text.slice(last, at) });
    if (token.startsWith('`')) out.push({ type: 'code', text: token.slice(1, -1) });
    else out.push({ type: 'strong', text: token.slice(2, -2) });
    last = at + token.length;
  }
  if (last < text.length) out.push({ type: 'text', text: text.slice(last) });
  return out;
}

function parseText(block: string, out: MdNode[]): void {
  let list: MdInline[][] | null = null;
  const flush = (): void => {
    if (list) out.push({ type: 'ul', items: list });
    list = null;
  };
  for (const raw of block.split('\n')) {
    const line = raw.trim();
    if (!line) {
      flush();
      continue;
    }
    const item = /^[-*]\s+(.*)$/.exec(line);
    if (item) {
      (list ??= []).push(parseInline(item[1]));
      continue;
    }
    flush();
    out.push({ type: 'p', children: parseInline(line) });
  }
  flush();
}

/**
 * Paragraphs, `- ` lists, fenced code, inline code and `**bold**`. An unclosed fence (a reply
 * still streaming its code block) renders as code from the opening fence to the end.
 */
export function parseMarkdown(source: string): MdNode[] {
  const out: MdNode[] = [];
  const parts = source.split(FENCE);
  // parts: text, lang, code, "", text, lang, code, "", text… — every closing fence is an empty lang.
  parseText(parts[0], out);
  for (let fence = 1; fence < parts.length; fence += 4) {
    const closed = fence + 2 < parts.length;
    const body = parts[fence + 1] ?? '';
    out.push({ type: 'code', lang: parts[fence] || 'text', text: closed ? body.replace(/\n$/, '') : body });
    if (closed) parseText(parts[fence + 3] ?? '', out);
  }
  return out;
}

function inlineInto(parent: Node, children: MdInline[]): void {
  for (const child of children) {
    if (child.type === 'text') parent.appendChild(document.createTextNode(child.text));
    else {
      const el = document.createElement(child.type === 'code' ? 'code' : 'strong');
      el.className = child.type === 'code' ? 'kc-inline-code' : '';
      el.textContent = child.text;
      parent.appendChild(el);
    }
  }
}

export interface MarkdownRenderOptions {
  caret: boolean;
  copyLabel: string;
  onCopy?: ((text: string, button: HTMLButtonElement) => void) | null;
}

/** Builds the nodes with text content only; nothing from the reply is ever parsed as HTML. */
export function renderMarkdown(container: HTMLElement, nodes: MdNode[], options: MarkdownRenderOptions): void {
  while (container.firstChild) container.removeChild(container.firstChild);
  for (const node of nodes) {
    if (node.type === 'code') {
      const wrap = document.createElement('div');
      wrap.className = 'kc-code';
      const head = document.createElement('div');
      head.className = 'kc-code-head';
      const lang = document.createElement('span');
      lang.textContent = node.lang;
      const copy = document.createElement('button');
      copy.type = 'button';
      copy.className = 'kc-copy';
      copy.textContent = options.copyLabel;
      if (options.onCopy) copy.addEventListener('click', () => options.onCopy?.(node.text, copy));
      head.append(lang, copy);
      const pre = document.createElement('pre');
      pre.className = 'kc-code-body';
      pre.textContent = node.text;
      wrap.append(head, pre);
      container.appendChild(wrap);
      continue;
    }
    if (node.type === 'ul') {
      const list = document.createElement('ul');
      for (const item of node.items) {
        const li = document.createElement('li');
        inlineInto(li, item);
        list.appendChild(li);
      }
      container.appendChild(list);
      continue;
    }
    const p = document.createElement('p');
    inlineInto(p, node.children);
    container.appendChild(p);
  }
  if (options.caret) {
    const caret = document.createElement('span');
    caret.className = 'kc-caret';
    const last = container.lastElementChild;
    (last && last.tagName === 'P' ? last : container).appendChild(caret);
  }
}
