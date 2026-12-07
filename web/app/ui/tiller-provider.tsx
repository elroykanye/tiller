'use client';
// The one MantineProvider (plan section 2a): the Calm theme, its tokens per colour scheme, and the scheme kept under the
// key the app has always used, so a saved Light or Dark choice still applies.
import { MantineProvider } from '@mantine/core';
import type { ReactNode } from 'react';
import { colorSchemeManager, resolver, theme } from './theme';

export function TillerProvider({ children, env }: { children: ReactNode; env?: 'default' | 'test' }) {
  return (
    <MantineProvider theme={theme} cssVariablesResolver={resolver} colorSchemeManager={colorSchemeManager} defaultColorScheme="light" env={env}>
      {children}
    </MantineProvider>
  );
}
