// The same Marked release as Hestia, bundled locally for the private reader.
import { Marked } from './vendor/marked.esm.js';

const escape = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const parser = new Marked({ renderer: {
  html: token => escape(token.text),
  image: token => escape(token.text),
} });

export function address(path, section = '') {
  return '#' + path.split('/').map(encodeURIComponent).join('/') + (section ? '#' + encodeURIComponent(section) : '');
}

export function linkAddress(raw, current, files) {
  if (/^https?:\/\//i.test(raw)) {
    try { return new URL(raw).href; } catch { return null; }
  }
  if (/^[a-z][\w+.-]*:|^\/\/|[\\\x00-\x1f]/i.test(raw)) return null;
  try {
    const split = raw.indexOf('#');
    const path = decodeURIComponent(split < 0 ? raw : raw.slice(0, split));
    const section = split < 0 ? '' : decodeURIComponent(raw.slice(split + 1));
    const parts = path.startsWith('/') ? [] : current.split('/').slice(0, -1);
    for (const part of path.split('/')) {
      if (!part || part === '.') continue;
      if (part === '..') { if (!parts.length) return null; parts.pop(); }
      else parts.push(part);
    }
    const target = path ? parts.join('/') : current;
    if (files.has(target)) return address(target, section);
    if (files.has(target + '/README.md')) return address(target + '/README.md', section);
  } catch { /* malformed URL escapes */ }
  return null;
}

const allowed = new Set('h1 h2 h3 h4 h5 h6 p br hr ul ol li pre code blockquote strong em del table thead tbody tr th td a'.split(' '));
export function renderMarkdown(text, path, files, wikiLinks = []) {
  const targets = new Map((wikiLinks || []).map(link => [link.target, link.path]));
  const template = document.createElement('template');
  template.innerHTML = parser.parse(text);
  const headings = new Set();
  function clean(node) {
    if (node.nodeType === Node.TEXT_NODE) {
      if (!targets.size || !node.data.includes('[[') || node.parentElement?.closest('pre,code,a')) {
        return document.createTextNode(node.data);
      }
      const fragment = document.createDocumentFragment();
      let end = 0;
      for (const match of node.data.matchAll(/\[\[([^\]\n]+)\]\]/g)) {
        const [ref, alias] = match[1].split('|');
        const [name, section] = ref.split('#');
        const target = targets.get(name.trim());
        if (!target) continue;
        const a = document.createElement('a');
        a.href = address(target, section?.trim().toLowerCase().replace(/\s+/g, '-'));
        a.textContent = alias || ref;
        fragment.append(node.data.slice(end, match.index), a);
        end = match.index + match[0].length;
      }
      fragment.append(node.data.slice(end));
      return fragment;
    }
    const tag = node.localName;
    if (!allowed.has(tag)) return document.createTextNode(node.textContent || '');
    const element = document.createElement(tag);
    if (tag === 'a') {
      const href = linkAddress(node.getAttribute('href') || '', path, files);
      if (href) {
        element.href = href;
        if (!href.startsWith('#')) { element.target = '_blank'; element.rel = 'noopener noreferrer'; }
      }
    }
    if (tag === 'ol' && /^\d+$/.test(node.getAttribute('start'))) element.start = Number(node.getAttribute('start'));
    if (/^h[1-6]$/.test(tag)) {
      const base = node.textContent.toLowerCase().trim().replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '').replace(/\s+/g, '-');
      let slug = base;
      let i = 0;
      while (headings.has(slug)) slug = base + '-' + ++i;
      headings.add(slug);
      element.id = 'section-' + slug;
    }
    for (const child of node.childNodes) element.append(clean(child));
    if (tag === 'table') {
      const wrapper = document.createElement('div');
      wrapper.className = 'table'; wrapper.append(element); return wrapper;
    }
    return element;
  }
  const body = document.createDocumentFragment();
  for (const child of template.content.childNodes) body.append(clean(child));
  return body;
}
