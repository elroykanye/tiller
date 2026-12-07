import '@mantine/core/styles.css';
import type { Metadata } from 'next';
import { ColorSchemeScript, mantineHtmlProps } from '@mantine/core';
import { TillerProvider } from './ui/tiller-provider';
import { COLOR_SCHEME_KEY } from './ui/color-scheme-key';

export const metadata: Metadata = {
  title: 'Tiller · Local',
  description: 'Your local coding workspace',
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" {...mantineHtmlProps}>
      <head><ColorSchemeScript defaultColorScheme="light" localStorageKey={COLOR_SCHEME_KEY} /></head>
      <body><TillerProvider>{children}</TillerProvider></body>
    </html>
  );
}
