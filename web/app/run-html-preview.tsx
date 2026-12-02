'use client';

import { useEffect, useState } from 'react';
import { Code, Flex, Text } from '@radix-ui/themes';
import { Dialog, request } from './workspace';

const staticTags = new Set(`
  a abbr address article aside b blockquote br caption cite code col colgroup dd del details
  dfn div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hgroup hr i ins kbd
  li main mark menu nav ol p pre q rp rt ruby s samp section small span strong style sub
  summary sup table tbody td tfoot th thead time tr u ul var wbr
`.trim().split(/\s+/));
const staticAttributes = new Set(`
  class colspan dir hidden id lang open role rowspan scope style title
`.trim().split(/\s+/));

function renderStaticHtml(frame: HTMLIFrameElement, html: string) {
  const page = frame.contentDocument;
  if (!page?.body || !page.head.querySelector('meta[name="tiller-html-preview"]')) {
    throw new Error('The browser preview could not be opened.');
  }
  const template = page.createElement('template');
  template.innerHTML = html;
  const title = template.content.querySelector('title')?.textContent?.trim();
  for (const element of template.content.querySelectorAll('*')) {
    if (element.namespaceURI !== 'http://www.w3.org/1999/xhtml' || !staticTags.has(element.localName)) {
      element.remove();
      continue;
    }
    for (const attribute of Array.from(element.attributes)) {
      if (!staticAttributes.has(attribute.name)) element.removeAttributeNode(attribute);
    }
  }
  page.body.replaceChildren(template.content);
  if (title) page.title = title;
  const style = page.defaultView?.getComputedStyle(page.body);
  const laidOut = page.body.getClientRects().length > 0 && style?.visibility === 'visible' && style.opacity !== '0';
  return laidOut && page.body.innerText.trim()
    ? 'Browser rendered the static HTML.'
    : 'Browser loaded the static HTML. No visible body text was detected.';
}

export function RunHtmlPreview({ projectId, runId, path, working, onClose }: {
  projectId: string; runId: string; path: string; working: boolean; onClose: () => void;
}) {
  const [source, setSource] = useState<string>();
  const [result, setResult] = useState('');
  const [problem, setProblem] = useState('');

  useEffect(() => {
    let active = true;
    const query = new URLSearchParams({ path });
    if (!working) query.set('run_id', runId);
    void request<{text: string}>(`projects/${projectId}/files?${query}`).then(file => {
      if (active) setSource(file.text);
    }).catch((error: Error) => {
      if (active) setProblem(error.message);
    });
    return () => { active = false; };
  }, [projectId, runId, path, working]);

  useEffect(() => {
    if (source === undefined || result || problem) return;
    const timer = window.setTimeout(() => setProblem('The browser preview did not load.'), 8000);
    return () => window.clearTimeout(timer);
  }, [source, result, problem]);

  return <Dialog title="HTML render check" subtitle="Static HTML and inline styles" maxWidth="780px" onClose={onClose}>
    <Flex direction="column" gap="2">
      <Text size="2">{working ? 'Working project' : 'Run checkout'} · <Code style={{ overflowWrap: 'anywhere' }}>{path}</Code></Text>
      <Text size="2" aria-label="HTML render result" role="status" color={problem ? 'red' : result ? 'green' : 'gray'}>
        {problem || result || 'Opening in the browser…'}
      </Text>
      {source !== undefined && !problem && <iframe
        title={`Static preview of ${path}`}
        src="/html-preview.html"
        sandbox="allow-same-origin"
        style={{ width: '100%', height: 'min(52vh, 440px)', border: 0, borderRadius: 6, background: 'white' }}
        onLoad={event => {
          try {
            setResult(renderStaticHtml(event.currentTarget, source));
          } catch (error) {
            setProblem((error as Error).message);
          }
        }}
      />}
    </Flex>
  </Dialog>;
}
