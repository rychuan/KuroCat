export type MdInline =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'strong'; text: string }
  | { type: 'em'; text: string }
  | { type: 'del'; text: string }
  | { type: 'link'; text: string; href: string };

export type MdNode =
  | { type: 'p'; children: MdInline[] }
  | { type: 'heading'; level: number; children: MdInline[] }
  | { type: 'ul'; items: MdInline[][] }
  | { type: 'ol'; items: MdInline[][] }
  | { type: 'quote'; children: MdInline[] }
  | { type: 'table'; headers: MdInline[][]; rows: MdInline[][][] }
  | { type: 'code'; lang: string; text: string };

const INLINE = /(`[^`]+`|\*\*[^*]+\*\*|~~[^~]+~~|\[[^\]\n]+\]\(([^)\s]+)\)|(?<!\*)\*[^*\n]+\*(?!\*))/g;
const FENCE = /```([\w-]*)[^\n]*\n?/g;

function safeHref(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : null;
  } catch {
    return null;
  }
}

export function parseInline(text: string): MdInline[] {
  const out: MdInline[] = [];
  const pushText = (chunk: string): void => {
    if (!chunk) return;
    const prev = out[out.length - 1];
    if (prev && prev.type === 'text') prev.text += chunk;
    else out.push({ type: 'text', text: chunk });
  };
  let last = 0;
  for (const match of text.matchAll(INLINE)) {
    const token = match[0];
    const at = match.index ?? 0;
    if (at > last) pushText(text.slice(last, at));
    if (token.startsWith('`')) out.push({ type: 'code', text: token.slice(1, -1) });
    else if (token.startsWith('**')) out.push({ type: 'strong', text: token.slice(2, -2) });
    else if (token.startsWith('~~')) out.push({ type: 'del', text: token.slice(2, -2) });
    else if (token.startsWith('[')) {
      const labelEnd = token.indexOf('](');
      const label = labelEnd > 1 ? token.slice(1, labelEnd) : '';
      const href = safeHref(match[2] ?? '');
      if (href && label) out.push({ type: 'link', text: label, href });
      else pushText(token);
    } else out.push({ type: 'em', text: token.slice(1, -1) });
    last = at + token.length;
  }
  if (last < text.length) pushText(text.slice(last));
  return out;
}

function splitTableRow(line: string): string[] {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('-')) return false;
  return /^\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?$/.test(trimmed) || /^\s*:?-{3,}:?\s*\|/.test(trimmed);
}

function parseText(block: string, out: MdNode[]): void {
  const lines = block.split('\n');
  let ul: MdInline[][] | null = null;
  let ol: MdInline[][] | null = null;
  const flush = (): void => {
    if (ul) out.push({ type: 'ul', items: ul });
    if (ol) out.push({ type: 'ol', items: ol });
    ul = null;
    ol = null;
  };
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) {
      flush();
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      flush();
      const headers = splitTableRow(line).map(parseInline);
      const rows: MdInline[][][] = [];
      i += 1;
      while (i + 1 < lines.length && lines[i + 1].trim().includes('|') && lines[i + 1].trim().length > 0) {
        i += 1;
        rows.push(splitTableRow(lines[i]).map(parseInline));
      }
      out.push({ type: 'table', headers, rows });
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      out.push({ type: 'heading', level: heading[1].length, children: parseInline(heading[2]) });
      continue;
    }
    const quote = /^>\s?(.*)$/.exec(line);
    if (quote) {
      flush();
      out.push({ type: 'quote', children: parseInline(quote[1]) });
      continue;
    }
    const bullet = /^[-*]\s+(.*)$/.exec(line);
    if (bullet) {
      if (ol) {
        out.push({ type: 'ol', items: ol });
        ol = null;
      }
      (ul ??= []).push(parseInline(bullet[1]));
      continue;
    }
    const ordered = /^\d+\.\s+(.*)$/.exec(line);
    if (ordered) {
      if (ul) {
        out.push({ type: 'ul', items: ul });
        ul = null;
      }
      (ol ??= []).push(parseInline(ordered[1]));
      continue;
    }
    flush();
    out.push({ type: 'p', children: parseInline(line) });
  }
  flush();
}

/**
 * Paragraphs, headings, `- ` / `1. ` lists, blockquotes, tables, fenced code, inline code,
 * `**bold**`, `*italic*`, `~~strike~~`, and safe http(s) links. An unclosed fence (a reply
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

const LOCAL_PATH_IN_TEXT = /(^|[\s(（\[{，,；;：:])((?:~\/|\/)[^\s<>"'，。；：！？）、】》」』]+)/g;
const LOCAL_ROOT = /^\/(?:Users|tmp|var|opt|home|Applications|Volumes|etc|usr|bin|sbin)(?:\/|$)/;

export function isLocalPathToken(raw: string): boolean {
  const text = raw.trim();
  if (!text || /[\r\n\0]/.test(text) || text.includes('/*') || text.includes('//')) return false;
  if (LOCAL_ROOT.test(text) || /^~\/.+/.test(text)) return true;
  if (/^\/[^/\s]+\.[A-Za-z0-9]+$/.test(text)) return true;
  if (!/^\/[^/\s]+\/[^/\s]+/.test(text)) return false;
  return text.endsWith('/') || /\/[^/\s]+\.[A-Za-z0-9]+$/.test(text);
}

export interface LocalPathSpan { path: string; start: number; end: number }

export function localPathSpans(text: string): LocalPathSpan[] {
  const trimmed = text.trim();
  if (trimmed && isLocalPathToken(trimmed)) {
    const start = text.indexOf(trimmed);
    return [{ path: trimmed, start, end: start + trimmed.length }];
  }
  const spans: LocalPathSpan[] = [];
  for (const match of text.matchAll(LOCAL_PATH_IN_TEXT)) {
    const raw = match[2];
    const path = raw.replace(/[.,;:!?)\]}，。；：！？）、】》」』]+$/, '');
    if (!isLocalPathToken(path)) continue;
    const start = (match.index ?? 0) + match[1].length;
    spans.push({ path, start, end: start + path.length });
  }
  return spans;
}

function appendPathButton(parent: Node, raw: string, onPath: ((path: string) => void) | null | undefined): void {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'kc-path';
  button.textContent = raw;
  button.title = raw;
  if (onPath) button.addEventListener('click', () => onPath(raw));
  parent.appendChild(button);
}

function appendTextWithPaths(parent: Node, text: string, onPath: ((path: string) => void) | null | undefined): void {
  if (!onPath) { parent.appendChild(document.createTextNode(text)); return; }
  let last = 0;
  for (const span of localPathSpans(text)) {
    if (span.start > last) parent.appendChild(document.createTextNode(text.slice(last, span.start)));
    appendPathButton(parent, span.path, onPath);
    last = span.end;
  }
  if (last < text.length) parent.appendChild(document.createTextNode(text.slice(last)));
}

function inlineInto(parent: Node, children: MdInline[], onPath: ((path: string) => void) | null | undefined): void {
  for (const child of children) {
    if (child.type === 'text') appendTextWithPaths(parent, child.text, onPath);
    else if (child.type === 'link') {
      const a = document.createElement('a');
      a.className = 'kc-link';
      a.href = child.href;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = child.text;
      parent.appendChild(a);
    } else if (child.type === 'code' && onPath && isLocalPathToken(child.text)) {
      appendPathButton(parent, child.text.trim(), onPath);
    } else {
      const tag = child.type === 'code' ? 'code' : child.type === 'strong' ? 'strong' : child.type === 'em' ? 'em' : 'del';
      const el = document.createElement(tag);
      if (child.type === 'code') el.className = 'kc-inline-code';
      el.textContent = child.text;
      parent.appendChild(el);
    }
  }
}

export interface MarkdownRenderOptions {
  caret: boolean;
  copyLabel: string;
  onCopy?: ((text: string, button: HTMLButtonElement) => void) | null;
  onPath?: ((path: string) => void) | null;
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
      appendTextWithPaths(pre, node.text, options.onPath);
      wrap.append(head, pre);
      container.appendChild(wrap);
      continue;
    }
    if (node.type === 'ul' || node.type === 'ol') {
      const list = document.createElement(node.type);
      for (const item of node.items) {
        const li = document.createElement('li');
        inlineInto(li, item, options.onPath);
        list.appendChild(li);
      }
      container.appendChild(list);
      continue;
    }
    if (node.type === 'heading') {
      const h = document.createElement(`h${Math.min(6, Math.max(1, node.level))}`);
      h.className = 'kc-h';
      inlineInto(h, node.children, options.onPath);
      container.appendChild(h);
      continue;
    }
    if (node.type === 'quote') {
      const q = document.createElement('blockquote');
      q.className = 'kc-quote';
      inlineInto(q, node.children, options.onPath);
      container.appendChild(q);
      continue;
    }
    if (node.type === 'table') {
      const wrap = document.createElement('div');
      wrap.className = 'kc-table-wrap';
      const table = document.createElement('table');
      table.className = 'kc-table';
      const thead = document.createElement('thead');
      const hr = document.createElement('tr');
      for (const cell of node.headers) {
        const th = document.createElement('th');
        inlineInto(th, cell, options.onPath);
        hr.appendChild(th);
      }
      thead.appendChild(hr);
      const tbody = document.createElement('tbody');
      for (const row of node.rows) {
        const tr = document.createElement('tr');
        for (const cell of row) {
          const td = document.createElement('td');
          inlineInto(td, cell, options.onPath);
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      }
      table.append(thead, tbody);
      wrap.appendChild(table);
      container.appendChild(wrap);
      continue;
    }
    const p = document.createElement('p');
    inlineInto(p, node.children, options.onPath);
    container.appendChild(p);
  }
  if (options.caret) {
    const caret = document.createElement('span');
    caret.className = 'kc-caret';
    const last = container.lastElementChild;
    (last && last.tagName === 'P' ? last : container).appendChild(caret);
  }
}
