import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Sheet } from '@/ui/Sheet';
import { translate } from './translations';

/** A slip - a tap beside the sheet, Escape, Back - threw away whatever had been typed into it, without a word. */

const onClose = vi.fn();
const onBack = vi.fn();
const ASKED = 'What you entered here is not saved yet.';

function Form({ dirty }: { dirty?: boolean }) {
  const [name, setName] = useState('Tent');
  const [on, setOn] = useState(false);
  return (
    <Sheet title="Form" dirty={dirty} onBack={onBack} onClose={onClose} actions={<button type="button">Save</button>}>
      <input aria-label="Name" value={name} onChange={event => setName(event.target.value)} />
      <input type="checkbox" aria-label="On" checked={on} onChange={() => setOn(!on)} />
      <div data-no-draft>
        <input aria-label="Handle" defaultValue="" />
      </div>
    </Sheet>
  );
}

const type = (name: string, value: string) => {
  const field = screen.getByRole('textbox', { name });
  field.focus();
  fireEvent.input(field, { target: { value } });
};

const scrim = () => document.querySelector('[data-scrim]')!;
const WAYS: [string, () => void][] = [
  ['the cross', () => fireEvent.click(screen.getByRole('button', { name: 'Close' }))],
  ['a tap beside it', () => (fireEvent.pointerDown(scrim()), fireEvent.click(scrim()))],
  ['Escape', () => fireEvent.keyDown(document, { key: 'Escape' })],
];

beforeAll(() => translate());
beforeEach(() => vi.clearAllMocks());

describe('a sheet that was typed in', () => {
  it.each(WAYS)('asks before %s throws it away, and goes once told to', (_, leave) => {
    render(<Form />);
    type('Name', 'Tent by the window');
    leave();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByText(ASKED)).toHaveFocus();
    // The question stands in the place of the buttons, and the yes is the one that cannot be taken back.
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('asks on the browser´s Back, and stands on with what was typed where the answer is no', async () => {
    render(<Form />);
    type('Name', 'Tent by the window');
    await act(async () => {
      window.history.back();
      await new Promise(resolve => window.addEventListener('popstate', resolve, { once: true }));
    });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText(ASKED)).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Tent by the window');
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
  });

  it('asks before the way back to what it was chosen from, which then leads there', () => {
    render(<Form />);
    type('Name', 'Tent by the window');
    fireEvent.click(screen.getByRole('button', { name: /^Back/ }));
    expect(onBack).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('a sheet nothing was typed in', () => {
  it.each(WAYS)('goes at once on %s', (_, leave) => {
    render(<Form />);
    fireEvent.click(screen.getByRole('checkbox'));
    leave();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('goes at once where the words were put back, or are no draft', () => {
    render(<Form />);
    type('Name', 'Tent by');
    type('Name', 'Tent');
    type('Handle', 'grower');
    WAYS[0][1]();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

it('asks for what only the sheet knows of, where it says so', () => {
  render(<Form dirty />);
  WAYS[0][1]();
  expect(screen.getByText(ASKED)).toBeInTheDocument();
});
