// An open project with no tasks says so and offers New task, instead of a blank main pane.
import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CalmFrame } from './frame';
import { sampleWorkspace } from './sample';

describe('an open project with no tasks', () => {
  it('shows No tasks yet with New task, which opens the New task sheet', async () => {
    const user = userEvent.setup();
    render(<CalmFrame workspace={{ ...sampleWorkspace, sample: false, tasks: [] }} />);
    const main = screen.getByRole('main');
    expect(within(main).getByRole('heading', { name: 'No tasks yet' })).toBeInTheDocument();
    await user.click(within(main).getByRole('button', { name: 'New task' }));
    expect(screen.getByRole('dialog', { name: 'New task' })).toBeInTheDocument();
  });
});
