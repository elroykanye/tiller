import { fireEvent, render, screen } from './test-render';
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
it('waits for an explicit click before loading a remote image', () => {
  const source = 'https://fixture:secret@images.example.test:8443/diagram.png?token=synthetic';
  const origin = 'https://images.example.test:8443';
  const { rerender } = render(<MessageMarkdown text={`![private diagram](${source})`} project="p1" />);
  expect(screen.queryByRole('img', { name: 'private diagram' })).not.toBeInTheDocument();
  const prompt = screen.getByRole('button', { name: `Load external image from ${origin}` });
  expect(prompt).toHaveTextContent(`Load external image from ${origin}`);
  expect(prompt).not.toHaveTextContent(/fixture|secret|diagram\.png|token=/);
  fireEvent.click(prompt);
  expect(screen.getByRole('img', { name: 'private diagram' })).toHaveAttribute('src', 'https://images.example.test:8443/diagram.png?token=synthetic');
  expect(screen.getByRole('img', { name: 'private diagram' })).toHaveAttribute('referrerpolicy', 'no-referrer');
  const updatedSource = 'https://images.example.test/updated.png?token=second-synthetic';
  rerender(<MessageMarkdown text={`![private diagram](${updatedSource})`} project="p1" />);
  expect(screen.queryByRole('img', { name: 'private diagram' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Load external image from https://images.example.test' })).toBeInTheDocument();
});
it('does not offer malformed remote image URLs for loading', () => {
  render(<MessageMarkdown text="![malformed](https://%zz/image.png)" project="p1" />);
  expect(screen.queryByRole('img')).not.toBeInTheDocument();
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
  expect(screen.getByText('malformed')).toBeInTheDocument();
});
