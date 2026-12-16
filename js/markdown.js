/**
 * markdown.js — Safe, dependency-free Markdown subset renderer for AI replies.
 * Escapes all raw HTML first, then rebuilds a fixed set of tags
 * (bold/italic/code/links/headings/lists/quotes/tables) so model output
 * can never inject markup into the app.
 */

const esc = (value) => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

function inline(text) {
  const codes = [];
  let s = String(text).replace(/`([^`\n]+)`/g, (_, code) => {
    codes.push(esc(code));
    return `\uE000${codes.length - 1}\uE001`;
  });
  s = esc(s);
  s = s.replace(/\[([^\]]+)\]\((https?:[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  s = s.replace(/\*\*\*([\s\S]+?)\*\*\*/g, '<strong><em>$1</em></strong>');
  s = s.replace(/\*\*([\s\S]+?)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(?<![\w])__([\s\S]+?)__(?![\w])/g, '<strong>$1</strong>');
  s = s.replace(/~~([\s\S]+?)~~/g, '<del>$1</del>');
  s = s.replace(/(?<!\*)\*([^*\n]+?)\*(?!\*)/g, '<em>$1</em>');
  s = s.replace(/(^|[^\w])_([^_\n]+?)_(?![\w])/g, '$1<em>$2</em>');
  s = s.replace(/\*\*/g, '');
  return s.replace(/\uE000(\d+)\uE001/g, (_, i) => `<code>${codes[Number(i)]}</code>`);
}

function splitRow(line) {
  let s = String(line).trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, '|'));
}

const isTableLine = (line) => {
  const t = String(line).trim();
  return t.includes('|') && (t.startsWith('|') || t.endsWith('|'));
};

const isSeparatorRow = (line) => {
  if (!isTableLine(line)) return false;
  const cells = splitRow(line);
  return cells.length > 0 && cells.every((cell) => /^:?-{2,}:?$/.test(cell));
};

const HEADING = /^(#{1,6})\s+(.+)$/;
const UL_ITEM = /^\s*[-*+]\s+(.+)$/;
const OL_ITEM = /^\s*(\d+)[.)]\s+(.+)$/;
const QUOTE = /^\s*>\s?(.*)$/;
const HR = /^\s*([-*_])(\s*\1\s*){2,}$/;
const FENCE = /^\s*```/;

function startsBlock(lines, i) {
  const line = lines[i];
  if (FENCE.test(line) || HEADING.test(line.trim()) || HR.test(line) || QUOTE.test(line)) return true;
  if (UL_ITEM.test(line) || OL_ITEM.test(line)) return true;
  if (isTableLine(line) && (isSeparatorRow(lines[i + 1] || '') || isTableLine(lines[i + 1] || ''))) return true;
  return false;
}

function renderTable(header, rows) {
  const cols = header.length;
  const cell = (tag, value) => `<${tag}>${inline(value)}</${tag}>`;
  const head = `<thead><tr>${header.map((c) => cell('th', c)).join('')}</tr></thead>`;
  const body = rows.map((row) => {
    const padded = row.slice(0, cols);
    while (padded.length < cols) padded.push('');
    return `<tr>${padded.map((c) => cell('td', c)).join('')}</tr>`;
  }).join('');
  return `<div class="chat-table-wrap"><table class="chat-table">${head}<tbody>${body}</tbody></table></div>`;
}

/** Render model PlainText/Markdown to safe HTML. Empty input -> ''. */
export function renderMarkdown(input) {
  const lines = String(input ?? '').replace(/\r\n?/g, '\n').split('\n');
  const html = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i += 1; continue; }

    if (FENCE.test(line)) {
      const buf = [];
      i += 1;
      while (i < lines.length && !FENCE.test(lines[i])) { buf.push(lines[i]); i += 1; }
      i += 1;
      html.push(`<pre class="chat-pre"><code>${esc(buf.join('\n'))}</code></pre>`);
      continue;
    }

    const heading = line.trim().match(HEADING);
    if (heading) {
      const level = Math.min(6, heading[1].length + 2);
      html.push(`<h${level} class="chat-h">${inline(heading[2].trim())}</h${level}>`);
      i += 1;
      continue;
    }

    if (HR.test(line)) {
      html.push('<hr class="chat-hr">');
      i += 1;
      continue;
    }

    if (isTableLine(line)) {
      const hasSeparator = isSeparatorRow(lines[i + 1] || '');
      const header = splitRow(line);
      let j = i + 1 + (hasSeparator ? 1 : 0);
      const rows = [];
      while (j < lines.length && lines[j].trim() && isTableLine(lines[j])) {
        rows.push(splitRow(lines[j]));
        j += 1;
      }
      if (hasSeparator || rows.length > 0) {
        html.push(renderTable(header, rows));
        i = j;
        continue;
      }
    }

    if (QUOTE.test(line) && !HEADING.test(line.trim())) {
      const buf = [];
      while (i < lines.length && QUOTE.test(lines[i])) {
        buf.push(lines[i].replace(QUOTE, '$1'));
        i += 1;
      }
      html.push(`<blockquote class="chat-quote">${inline(buf.join(' '))}</blockquote>`);
      continue;
    }

    if (UL_ITEM.test(line)) {
      const items = [];
      while (i < lines.length && UL_ITEM.test(lines[i])) {
        items.push(lines[i].match(UL_ITEM)[1]);
        i += 1;
      }
      html.push(`<ul class="chat-ul">${items.map((item) => `<li>${inline(item)}</li>`).join('')}</ul>`);
      continue;
    }

    const olFirst = line.match(OL_ITEM);
    if (olFirst) {
      const start = Number(olFirst[1]);
      const items = [];
      while (i < lines.length && OL_ITEM.test(lines[i])) {
        items.push(lines[i].match(OL_ITEM)[2]);
        i += 1;
      }
      html.push(`<ol class="chat-ol"${start !== 1 ? ` start="${start}"` : ''}>${items.map((item) => `<li>${inline(item)}</li>`).join('')}</ol>`);
      continue;
    }

    const buf = [line];
    i += 1;
    while (i < lines.length && lines[i].trim() && !startsBlock(lines, i)) {
      buf.push(lines[i]);
      i += 1;
    }
    html.push(`<p class="chat-p">${inline(buf.join('\n')).replace(/\n/g, '<br>')}</p>`);
  }

  return html.join('');
}
