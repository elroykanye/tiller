// Test helper: pick an option in a Settings Choice (a Mantine Select) by its label, as a person would.
import { fireEvent, screen, within } from '@testing-library/react';

export function choose(label: string, option: string, root: HTMLElement = document.body) {
  const input = within(root).getByLabelText(label, { selector: 'input' });
  fireEvent.click(input);
  fireEvent.click(screen.getByRole('option', { name: option }));
}

/** The same, once the options have arrived from the engine. */
export async function chooseListed(label: string, option: string) {
  const input = await screen.findByLabelText(label, { selector: 'input' });
  fireEvent.click(input);
  fireEvent.click(await screen.findByRole('option', { name: option }));
}
