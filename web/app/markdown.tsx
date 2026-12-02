'use client';

import { useState } from 'react';
import { Box, Button, Code, Heading, Link, Table, Text } from '@radix-ui/themes';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

const blocks: Components = {
  h1: ({children}) => <Heading as="h1" size="5" mt="3" mb="2">{children}</Heading>,
  h2: ({children}) => <Heading as="h2" size="4" mt="3" mb="2">{children}</Heading>,
  h3: ({children}) => <Heading as="h3" size="3" mt="3" mb="2">{children}</Heading>,
  p: ({children}) => <Text as="p" my="1">{children}</Text>,
  code: ({children, className}) => <Code className={className} variant="ghost">{children}</Code>,
  pre: ({children}) => <Box p="2" my="2" className="tiller-markdown-code" style={{background:'var(--gray-a3)',borderRadius:'var(--radius-2)'}}><pre>{children}</pre></Box>,
  table: ({children}) => <Box className="tiller-markdown-table" my="2"><Table.Root size="1" variant="surface">{children}</Table.Root></Box>,
  thead: ({children}) => <Table.Header>{children}</Table.Header>,
  tbody: ({children}) => <Table.Body>{children}</Table.Body>,
  tr: ({children}) => <Table.Row>{children}</Table.Row>,
  th: ({children, style}) => <Table.ColumnHeaderCell style={style}>{children}</Table.ColumnHeaderCell>,
  td: ({children, style}) => <Table.Cell style={style}>{children}</Table.Cell>,
};

export function PreviewImage({src, alt, title, remote=false}:{
  src?: string; alt?: string; title?: string; remote?: boolean;
}) {
  const [loaded,setLoaded]=useState(!remote);
  const [failed,setFailed]=useState(false);
  const description=alt||'Image';
  if(!src||failed)return <Text color="gray">{description} · image unavailable</Text>;
  if(!loaded)return <Button type="button" size="1" variant="soft" title={src} onClick={()=>setLoaded(true)}>Load image · {description}</Button>;
  return <Box asChild maxWidth="100%" maxHeight="65vh" style={{objectFit:'contain',verticalAlign:'middle',borderRadius:'var(--radius-2)'}}>
    {/* Browser image decoding supports the private project endpoint and respects its MIME type. */}
    {/* eslint-disable-next-line @next/next/no-img-element */}
    <img src={src} alt={alt||''} title={title} loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={()=>setFailed(true)}/>
  </Box>;
}

export function FormattedMarkdown({text, size, onFileLink, resolveImage}:{
  text: string; size: number; onFileLink?: (link:string) => void; resolveImage?: (link:string) => string | undefined;
}) {
  return <Box width="100%" style={{fontSize:size, lineHeight:1.55, overflowWrap:'anywhere'}}>
    <Markdown skipHtml remarkPlugins={[remarkGfm]} components={{
      ...blocks,
      img: ({alt,src,title}) => {
        const link=typeof src==='string'?src:undefined;
        const remote=!!link&&/^https:\/\//i.test(link);
        const image=remote?link:link?resolveImage?.(link):undefined;
        return <PreviewImage key={image} src={image} alt={alt} title={title} remote={remote}/>;
      },
      a: ({href,children,id}) => {
        if (!href) return <>{children}</>;
        if (/^https?:\/\//i.test(href)) return <Link href={href} id={id} target="_blank" rel="noreferrer">{children}</Link>;
        if (href.startsWith('#')) return <Link href={href} id={id}>{children}</Link>;
        if (onFileLink && !href.startsWith('//') && !/^[a-z][a-z0-9+.-]*:/i.test(href)) {
          return <Link href="#" onClick={(event)=>{event.preventDefault();onFileLink(href);}}>{children}</Link>;
        }
        return <>{children}</>;
      },
    }}>{text}</Markdown>
  </Box>;
}
