import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { MessageMarkdown } from './message-markdown';
it('renders markdown and resolves a project-relative image', () => {
  render(<MessageMarkdown text={'**Hello**\n\n![diagram](../images/a.png)'} project="p1" sourcePath="docs/readme.md" />);
  expect(screen.getByText('Hello').tagName).toBe('STRONG');
  expect(screen.getByRole('img', { name: 'diagram' })).toHaveAttribute('src', '/api/projects/p1/image?path=images%2Fa.png');
});
it('does not resolve an image outside the project', () => {
  render(<MessageMarkdown text="![outside](../../secret.png)" project="p1" sourcePath="docs/readme.md" />);
  expect(screen.queryByRole('img', { name: 'outside' })).not.toBeInTheDocument();
});
