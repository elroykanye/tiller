'use client';

import { useState } from 'react';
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

function remoteImage(source: string): { origin: string; url: string } | null {
  try {
    const url = new URL(source);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    const origin = url.origin;
    url.username = '';
    url.password = '';
    return { origin, url: url.href };
  } catch {
    return null;
  }
}

function MarkdownImage({ src, alt, project, sourcePath }: {
  src?: string;
  alt?: string;
  project?: string;
  sourcePath?: string;
}) {
  const isRemote = typeof src === 'string' && /^https?:\/\//i.test(src);
  const remote = isRemote && typeof src === 'string' ? remoteImage(src) : null;
  const [allowedRemote, setAllowedRemote] = useState<string | null>(null);
  if (isRemote && remote === null) return <span>{alt || 'Image unavailable'}</span>;
  if (remote !== null && allowedRemote !== src) {
    const label = `Load external image from ${remote.origin}`;
    return <button className="c-markdown-image-load" type="button" aria-label={label} onClick={() => setAllowedRemote(src ?? null)}>{label}</button>;
  }
  const path = remote?.url ?? (typeof src === 'string' ? projectImage(src, project, sourcePath) : null);
  return path
    ? <img src={path} alt={alt ?? ''} loading="lazy" referrerPolicy={remote ? 'no-referrer' : undefined} />
    : <span>{alt || 'Image unavailable'}</span>;
}

/** Displays conversation and file Markdown with project images served by the local engine. */
export function MessageMarkdown({ text, project, sourcePath }: { text: string; project?: string; sourcePath?: string }) {
  return <div className="c-markdown"><ReactMarkdown remarkPlugins={[remarkGfm]} components={{
    img: ({ src, alt }) => <MarkdownImage src={typeof src === 'string' ? src : undefined} alt={alt} project={project} sourcePath={sourcePath} />,
    a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer">{children}</a>,
  }}>{text}</ReactMarkdown></div>;
}
