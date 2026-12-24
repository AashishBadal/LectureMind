import React from 'react';

function renderInline(text, isUser = false) {
  if (!text) return null;
  // Split by **bold**, `code`, or *italic*
  const tokens = text.split(/(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g);
  return tokens.map((tok, i) => {
    if (tok.startsWith('**') && tok.endsWith('**') && tok.length > 4) {
      return (
        <strong key={i} className={`font-semibold ${isUser ? 'text-white' : 'text-gray-900 dark:text-white'}`}>
          {tok.slice(2, -2)}
        </strong>
      );
    }
    if (tok.startsWith('`') && tok.endsWith('`') && tok.length > 2) {
      return (
        <code
          key={i}
          className={`px-1.5 py-0.5 rounded text-[11px] font-mono ${
            isUser
              ? 'bg-teal-700 text-white'
              : 'bg-slate-100 dark:bg-[#252839] text-teal-700 dark:text-teal-300 border border-gray-200 dark:border-[#32364f]'
          }`}
        >
          {tok.slice(1, -1)}
        </code>
      );
    }
    if (tok.startsWith('*') && tok.endsWith('*') && tok.length > 2) {
      return (
        <em key={i} className="italic">
          {tok.slice(1, -1)}
        </em>
      );
    }
    return tok;
  });
}

function isTableRow(line) {
  return /^\|.*\|$/.test(line.trim());
}

function isTableSeparator(line) {
  return /^\|[\s:-]+(\|[\s:-]+)+\|?$/.test(line.trim());
}

export default function MarkdownMessage({ content, isUser = false }) {
  if (!content || typeof content !== 'string') return null;

  const lines = content.split(/\r?\n/);
  const elements = [];
  let key = 0;
  let i = 0;

  while (i < lines.length) {
    const trimmed = lines[i].trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // 1. Fenced code block ```...```
    if (trimmed.startsWith('```')) {
      const codeLines = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      i++; // skip closing ```
      elements.push(
        <pre
          key={key++}
          className="my-2 p-3 rounded-lg bg-slate-900 text-slate-100 text-[11px] font-mono overflow-x-auto border border-slate-700"
        >
          <code>{codeLines.join('\n')}</code>
        </pre>
      );
      continue;
    }

    // 2. Display math block \[ ... \] or $$ ... $$
    if (trimmed === '\\[' || trimmed === '$$') {
      const endMarker = trimmed === '\\[' ? '\\]' : '$$';
      const mathLines = [];
      i++;
      while (i < lines.length && lines[i].trim() !== endMarker) {
        mathLines.push(lines[i].trim());
        i++;
      }
      i++;
      elements.push(
        <div
          key={key++}
          className="my-2 px-3 py-2 rounded-lg bg-slate-100 dark:bg-[#252839] border border-gray-200 dark:border-[#32364f] font-mono text-xs text-center text-gray-800 dark:text-gray-200 overflow-x-auto"
        >
          {mathLines.join(' ')}
        </div>
      );
      continue;
    }

    // 3. Markdown Table
    if (isTableRow(trimmed) && i + 1 < lines.length && isTableSeparator(lines[i + 1].trim())) {
      const parseCells = (row) =>
        row
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());

      const headers = parseCells(trimmed);
      i += 2; // skip header and separator
      const rows = [];
      while (i < lines.length && isTableRow(lines[i].trim())) {
        rows.push(parseCells(lines[i]));
        i++;
      }

      elements.push(
        <div key={key++} className="my-2.5 overflow-x-auto rounded-lg border border-gray-200 dark:border-[#2f3248]">
          <table className="w-full text-left border-collapse text-xs">
            <thead className="bg-slate-100 dark:bg-[#252839] text-gray-800 dark:text-gray-200">
              <tr>
                {headers.map((h, hIdx) => (
                  <th key={hIdx} className="px-3 py-2 font-semibold border-b border-gray-200 dark:border-[#2f3248]">
                    {renderInline(h, isUser)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-200 dark:divide-[#2b2f48]">
              {rows.map((r, rIdx) => (
                <tr key={rIdx} className="bg-white dark:bg-[#1a1d2e]">
                  {r.map((cell, cIdx) => (
                    <td key={cIdx} className="px-3 py-2 text-gray-700 dark:text-gray-300 align-top">
                      {renderInline(cell, isUser)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    // 4. Horizontal divider
    if (/^[-*=_]{3,}$/.test(trimmed)) {
      elements.push(
        <hr key={key++} className={`my-2.5 ${isUser ? 'border-teal-500' : 'border-gray-200 dark:border-[#2e3248]'}`} />
      );
      i++;
      continue;
    }

    // 5. Headings
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      elements.push(
        <div
          key={key++}
          className={`font-bold tracking-tight ${
            level <= 2 ? 'text-sm mt-3 mb-1' : 'text-xs uppercase tracking-wider mt-2.5 mb-1'
          } ${isUser ? 'text-white' : 'text-gray-900 dark:text-white'}`}
        >
          {renderInline(headingMatch[2], isUser)}
        </div>
      );
      i++;
      continue;
    }

    // 6. Bullet list
    if (/^[\*\-+\u2022]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^[\*\-+\u2022]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[\*\-+\u2022]\s+/, ''));
        i++;
      }
      elements.push(
        <ul key={key++} className="space-y-1 my-1.5 pl-1">
          {items.map((item, idx) => (
            <li key={idx} className="flex items-start gap-2 leading-relaxed">
              <span className={`font-bold mt-0.5 shrink-0 ${isUser ? 'text-teal-200' : 'text-teal-600 dark:text-teal-400'}`}>
                •
              </span>
              <span className="flex-1">{renderInline(item, isUser)}</span>
            </li>
          ))}
        </ul>
      );
      continue;
    }

    // 7. Numbered list
    if (/^\d+[\.\)]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\d+[\.\)]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+[\.\)]\s+/, ''));
        i++;
      }
      elements.push(
        <ol key={key++} className="space-y-1 my-1.5 pl-1">
          {items.map((item, idx) => (
            <li key={idx} className="flex items-start gap-2 leading-relaxed">
              <span className={`font-semibold shrink-0 ${isUser ? 'text-teal-200' : 'text-teal-600 dark:text-teal-400'}`}>
                {idx + 1}.
              </span>
              <span className="flex-1">{renderInline(item, isUser)}</span>
            </li>
          ))}
        </ol>
      );
      continue;
    }

    // 8. Standard paragraph
    elements.push(
      <p key={key++} className="leading-relaxed my-1">
        {renderInline(trimmed, isUser)}
      </p>
    );
    i++;
  }

  return <div className="space-y-1">{elements}</div>;
}
