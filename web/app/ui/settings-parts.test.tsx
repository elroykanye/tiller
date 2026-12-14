import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from './test-render';
import { Choice, HALF_HOURS, modelName, Num, providerName, when } from './settings-parts';
import { choose } from './settings-pick';

describe('settings parts', () => {
  it('names each subscription one way', () => {
    expect(['GPT', 'openai-codex', 'gpt'].map(providerName)).toEqual(['ChatGPT', 'ChatGPT', 'ChatGPT']);
    expect(['Claude', 'claude-code-cli'].map(providerName)).toEqual(['Claude', 'Claude']);
  });
  it("uses Pi's display name for a model and its id when Pi gives none", () => {
    const catalog = { gpt: ['gpt-5.6-luna'], claude: ['fable'], available: [{ provider: 'openai-codex', id: 'gpt-5.6-luna', name: 'GPT-5.6 Luna' }] };
    expect(modelName(catalog, 'gpt', 'gpt-5.6-luna')).toBe('GPT-5.6 Luna');
    expect(modelName(catalog, 'claude', 'fable')).toBe('fable');
  });
  it('writes a date with the month in words, never 12/9/2026', () => {
    const text = when(Date.UTC(2026, 11, 9, 13, 49, 51));
    expect(text).not.toMatch(/\d{1,2}\/\d{1,2}\/\d{4}/);
    expect(text).toContain('2026');
  });
  it('offers 48 half hours valued as HH:MM', () => {
    expect(HALF_HOURS).toHaveLength(48);
    expect(HALF_HOURS[27].value).toBe('13:30');
  });
  it('picks from a themed select, not a native one', () => {
    const onChange = vi.fn();
    render(<Choice label="Transport" value="" onChange={onChange} data={[{ value: 'sse', label: 'Server-sent events' }]} />);
    expect(document.querySelector('select')).toBeNull();
    choose('Transport', 'Server-sent events');
    expect(onChange).toHaveBeenCalledWith('sse');
  });
  it('reads a number without native spinners and shows the unit beside it', () => {
    const onChange = vi.fn();
    render(<Num label="Provider timeout" unit="ms" value={undefined} onChange={onChange} />);
    const input = screen.getByRole('textbox', { name: 'Provider timeout' });
    expect(input).not.toHaveAttribute('type', 'number');
    fireEvent.change(input, { target: { value: '1500' } });
    expect(onChange).toHaveBeenLastCalledWith(1500);
    expect(screen.getByText('ms')).toBeInTheDocument();
  });
});
