// Testing Library with the app's MantineProvider around every render (plan section 2a: "wrap renders in a test
// MantineProvider"). Tests import from here instead of '@testing-library/react'.
import { render as rtlRender, type RenderOptions } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { TillerProvider } from './tiller-provider';

export * from '@testing-library/react';

const Wrapper = ({ children }: { children: ReactNode }) => <TillerProvider env="test">{children}</TillerProvider>;

export function render(ui: ReactElement, options?: Omit<RenderOptions, 'wrapper'>) {
  return rtlRender(ui, { wrapper: Wrapper, ...options });
}
