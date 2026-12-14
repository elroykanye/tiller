// Test helpers for the themed choice menus (choice-menu.tsx): open the menu by its name and pick an option.
import { fireEvent, screen, within } from './test-render';

/** Opens the desk menu and picks a desk by its name. */
export function pickDesk(name: 'Developer' | 'Student' | 'Researcher') {
  fireEvent.click(screen.getByRole('button', { name: /^Workspace:/ }));
  fireEvent.click(screen.getByRole('menuitem', { name }));
}

/** The model menu's button (the closed chip names the model in force). */
export function modelButton(scope: HTMLElement = document.body) {
  return within(scope).getByRole('button', { name: /^Model:/ });
}

/** Opens the model menu and returns its groups as [group label, option labels]. */
export function modelGroups(scope: HTMLElement = document.body): [string, string[]][] {
  fireEvent.click(modelButton(scope));
  const groups = [...document.querySelectorAll('[role="menu"] [role="group"]')].map((g) => [g.getAttribute('aria-label') ?? '',
    [...g.querySelectorAll('[role="menuitem"]')].map((o) => o.textContent ?? '')] as [string, string[]]);
  fireEvent.keyDown(document.querySelector('[role="menu"]')!, { key: 'Escape' });
  return groups;
}

/** Opens the model menu and picks an option by its label, within a provider's group when one is named. */
export function pickModel(label: string, group?: string, scope: HTMLElement = document.body) {
  fireEvent.click(modelButton(scope));
  const menu = screen.getByRole('menu');
  const where = group ? within(menu).getByRole('group', { name: group }) : menu;
  fireEvent.click(within(where).getByRole('menuitem', { name: label }));
}
