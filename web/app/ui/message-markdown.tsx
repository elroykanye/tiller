'use client';

import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

function projectImage(source: string, project: string | undefined, sourcePath: string | undefined): string | null {
  if (/^https?:\/\//i.test(source) || source.startsWith('data:image/')) return source;
  if (!project || /^[a-z][a-z0-9+.-]*:/i.test(source) || source.startsWith('//')) return null;
  const raw = source.split(/[?#]/, 1)[0];
  let decoded: string;
  try { decoded = decodeURIComponent(raw); } catch { return null; }
  const parts = decoded.startsWith('/') ? [] : (sourcePath?.split('/').slice(0, -1) ?? []);
  for (const part of decoded.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') { if (!parts.length) return null; parts.pop(); }
    else if (part.includes('\\') || part.includes('\0')) return null;
    else parts.push(part);
  }
  if (!parts.length) return null;
  return `/api/projects/${encodeURIComponent(project)}/image?${new URLSearchParams({ path: parts.join('/') })}`;
}

/** Displays conversation and file Markdown with project images served by the local engine. */
export function MessageMarkdown({ text, project, sourcePath }: { text: string; project?: string; sourcePath?: string }) {
  return <div className="c-markdown"><ReactMarkdown remarkPlugins={[remarkGfm]} components={{
    img: ({ src, alt }) => {
      const path = typeof src === 'string' ? projectImage(src, project, sourcePath) : null;
      return path ? <img src={path} alt={alt ?? ''} loading="lazy" /> : <span>{alt || 'Image unavailable'}</span>;
    },
    a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer">{children}</a>,
  }}>{text}</ReactMarkdown></div>;
}
