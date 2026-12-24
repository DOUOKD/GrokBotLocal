import React, { useState } from 'react';
import { api } from '../api';

function renderInline(text: string, keyPrefix: string) {
  const parts: React.ReactNode[] = [];
  const regex = /(\*\*[^*\n]+\*\*|\*[^*\s][^*\n]*\*|`[^`\n]+`|\[[^\]]+\]\(https?:\/\/[^)\s]+\))/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = regex.exec(text))) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    const token = m[0];
    if (token.startsWith('**')) {
      parts.push(<strong key={`${keyPrefix}-b-${i}`}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('*')) {
      parts.push(<em key={`${keyPrefix}-i-${i}`}>{token.slice(1, -1)}</em>);
    } else if (token.startsWith('`')) {
      parts.push(<code key={`${keyPrefix}-c-${i}`}>{token.slice(1, -1)}</code>);
    } else if (token.startsWith('[')) {
      const close = token.indexOf('](');
      const label = token.slice(1, close);
      const url = token.slice(close + 2, -1);
      parts.push(
        <a
          key={`${keyPrefix}-a-${i}`}
          href={url}
          className="md-link"
          onClick={(e) => {
            e.preventDefault();
            api?.app?.openExternal?.(url);
          }}
        >
          {label}
        </a>
      );
    }
    last = m.index + token.length;
    i++;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    navigator.clipboard?.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <pre className="md-code">
      <div className="md-code-bar">
        <span className="md-code-lang">{lang || 'CODE'}</span>
        <button type="button" className="md-code-copy" onClick={copy}>
          {copied ? '已复制 ✓' : '复制'}
        </button>
      </div>
      <code>{code}</code>
    </pre>
  );
}

function renderProseBlock(block: string, blockIdx: number) {
  const lines = block.replace(/\r\n/g, '\n').split('\n');
  const elements: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const raw = lines[i];
    const trimmed = raw.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      elements.push(<hr key={`${blockIdx}-hr-${i}`} className="md-hr" />);
      i++;
      continue;
    }

    // Heading
    const hMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (hMatch) {
      const level = hMatch[1].length;
      const content = renderInline(hMatch[2], `${blockIdx}-h-${i}`);
      if (level === 1) elements.push(<h3 key={`${blockIdx}-h1-${i}`} className="md-h1">{content}</h3>);
      else if (level === 2) elements.push(<h4 key={`${blockIdx}-h2-${i}`} className="md-h2">{content}</h4>);
      else elements.push(<h5 key={`${blockIdx}-h3-${i}`} className="md-h3">{content}</h5>);
      i++;
      continue;
    }

    // Table
    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])
    ) {
      const parseCells = (row: string) =>
        row
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());
      const headers = parseCells(lines[i]);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().includes('|')) {
        rows.push(parseCells(lines[i]));
        i++;
      }
      elements.push(
        <div key={`${blockIdx}-tbl-${i}`} className="md-table-wrap">
          <table className="md-table">
            <thead>
              <tr>
                {headers.map((h, hi) => (
                  <th key={hi}>{renderInline(h, `${blockIdx}-th-${i}-${hi}`)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri}>
                  {headers.map((_, ci) => (
                    <td key={ci}>{renderInline(r[ci] || '', `${blockIdx}-td-${i}-${ri}-${ci}`)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    // Blockquote
    if (/^>\s?/.test(trimmed)) {
      const qLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        qLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      elements.push(
        <blockquote key={`${blockIdx}-bq-${i}`} className="md-quote">
          {qLines.map((ql, qi) => (
            <React.Fragment key={qi}>
              {renderInline(ql, `${blockIdx}-bq-${i}-${qi}`)}
              {qi < qLines.length - 1 ? <br /> : null}
            </React.Fragment>
          ))}
        </blockquote>
      );
      continue;
    }

    // Unordered list
    if (/^[-*•]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*•]\s+/, ''));
        i++;
      }
      elements.push(
        <ul key={`${blockIdx}-ul-${i}`} className="md-list">
          {items.map((it, ii) => (
            <li key={ii}>{renderInline(it, `${blockIdx}-ul-${i}-${ii}`)}</li>
          ))}
        </ul>
      );
      continue;
    }

    // Ordered list
    if (/^\d+[.)、]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+[.)、]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+[.)、]\s+/, ''));
        i++;
      }
      elements.push(
        <ol key={`${blockIdx}-ol-${i}`} className="md-list">
          {items.map((it, ii) => (
            <li key={ii}>{renderInline(it, `${blockIdx}-ol-${i}-${ii}`)}</li>
          ))}
        </ol>
      );
      continue;
    }

    // Normal paragraph (collect consecutive plain lines)
    const pLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,4}\s+|[-*•]\s+|\d+[.)、]\s+|>\s?|(-{3,}|\*{3,}|_{3,})$)/.test(lines[i].trim()) &&
      !(
        lines[i].trim().includes('|') &&
        i + 1 < lines.length &&
        /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])
      )
    ) {
      pLines.push(lines[i]);
      i++;
    }
    if (pLines.length) {
      elements.push(
        <p key={`${blockIdx}-p-${i}`}>
          {pLines.map((line, lIdx) => (
            <React.Fragment key={lIdx}>
              {renderInline(line, `${blockIdx}-p-${i}-${lIdx}`)}
              {lIdx < pLines.length - 1 ? <br /> : null}
            </React.Fragment>
          ))}
        </p>
      );
    }
  }

  return elements;
}

export function Markdown({ text }: { text: string }) {
  const safe = String(text || '');
  const blocks = safe.split(/```/);
  return (
    <div className="md">
      {blocks.map((block, idx) => {
        if (idx % 2 === 1) {
          const firstLineBreak = block.indexOf('\n');
          const lang = firstLineBreak >= 0 ? block.slice(0, firstLineBreak).trim() : '';
          const code = (firstLineBreak >= 0 ? block.slice(firstLineBreak + 1) : block).replace(/\n$/, '');
          return <CodeBlock key={idx} lang={lang} code={code} />;
        }
        return <React.Fragment key={idx}>{renderProseBlock(block, idx)}</React.Fragment>;
      })}
    </div>
  );
}
