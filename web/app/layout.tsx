import type { Metadata } from 'next';
import '@radix-ui/themes/styles.css';
import '@xterm/xterm/css/xterm.css';
import './globals.css';

export const metadata: Metadata = {
  title: 'Tiller · Local',
  description: 'Your local coding workspace',
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
