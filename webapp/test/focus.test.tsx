import { act, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import { Asking as Question } from '@/ui/Asking';
import { useFocusRescue } from '@/ui/focus-rescue';
import { PictureViewer } from '@/ui/PictureViewer';
import { Sheet } from '@/ui/Sheet';
import { translate } from './translations';

function Swapping() {
  useFocusRescue();
  const [paused, setPaused] = useState(false);
  return (
    <section>
      {paused ? (
        <button type="button" onClick={() => setPaused(false)}>
          Start
        </button>
      ) : (
        <button type="button" onClick={() => setPaused(true)}>
          Pause
        </button>
      )}
    </section>
  );
}

/** A screen reader whose focus falls to the body starts again from the top of the page. */
describe('the focus of a control that goes away', () => {
  it('lands on the control that took its place', async () => {
    render(
      <MemoryRouter>
        <Swapping />
      </MemoryRouter>,
    );
    const pause = screen.getByRole('button', { name: 'Pause' });
    pause.focus();
    fireEvent.click(pause);

    await waitFor(() => expect(screen.getByRole('button', { name: 'Start' })).toHaveFocus());
  });
});

/** A card that is taken away, between a control in front of it and one after it. */
function Declining() {
  useFocusRescue();
  const [offered, setOffered] = useState(true);
  return (
    <section>
      <button type="button">First on the page</button>
      <p>Readings</p>
      {offered ? (
        <div>
          <button type="button" onClick={() => setOffered(false)}>
            No thanks
          </button>
        </div>
      ) : null}
      <a href="/add">Add a place</a>
    </section>
  );
}

describe('the focus of a card that is taken away', () => {
  it('stays where the card stood - on the control after it - rather than going to the top of the page', async () => {
    render(<Declining />);
    const no = screen.getByRole('button', { name: 'No thanks' });
    no.focus();
    fireEvent.click(no);

    await waitFor(() => expect(screen.getByRole('link', { name: 'Add a place' })).toHaveFocus());
  });
});

describe('a sheet', () => {
  // The sheet names its close button from the catalogue.
  beforeAll(() => translate());

  /**
   * On a phone Back is how anything opened is put away, and a Back that took
   * the page with the sheet took the reader out of the app from Start.
   */
  describe('and the browser´s Back', () => {
    const back = async () => {
      await act(async () => {
        window.history.back();
        await new Promise(resolve => window.addEventListener('popstate', resolve, { once: true }));
      });
    };

    function Page({ noEntry = false }: { noEntry?: boolean }) {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Ask
          </button>
          {open ? (
            <Sheet title="Question" noEntry={noEntry} onClose={() => setOpen(false)}>
              <p>Inside</p>
            </Sheet>
          ) : null}
        </>
      );
    }

    it('closes the sheet and leaves the page where it is', async () => {
      render(<Page />);
      const entries = window.history.length;
      fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
      // The open sheet stands on an entry of its own.
      expect(window.history.length).toBe(entries + 1);

      await back();

      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Ask' })).toBeInTheDocument();
    });

    it('gathers one entry however many sheets a page opens and closes without it', async () => {
      render(<Page />);
      const open = () => fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
      const close = () => act(() => void fireEvent.keyDown(document, { key: 'Escape' }));

      open();
      const entries = window.history.length;
      close();
      open();
      close();
      open();

      expect(window.history.length).toBe(entries);
      await back();
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('leads out of the page in one press, however often a picture was opened over a sheet', async () => {
      function Line() {
        const [open, setOpen] = useState<'line' | 'picture' | null>(null);
        return (
          <>
            <button type="button" onClick={() => setOpen('line')}>
              Line
            </button>
            {open ? (
              <Sheet title="Line" onClose={() => setOpen(null)}>
                <button type="button" onClick={() => setOpen('picture')}>
                  Picture
                </button>
                {open === 'picture' ? <PictureViewer pictures={['/media/1']} from={0} onClose={() => setOpen('line')} /> : null}
              </Sheet>
            ) : null}
          </>
        );
      }
      window.history.pushState({ key: 'page' }, '');
      render(<Line />);
      const viewer = () => screen.queryByRole('dialog', { name: 'Picture 1 of 1' });
      const close = (dialog: HTMLElement) => fireEvent.click(within(dialog).getAllByRole('button', { name: 'Close' })[0]);
      for (let times = 0; times < 3; times++) {
        fireEvent.click(screen.getByRole('button', { name: 'Line' }));
        fireEvent.click(screen.getByRole('button', { name: 'Picture' }));
        if (times < 2) close(viewer()!);
        // Back closes the picture first, and the sheet with the next press.
        else await back();
        expect(viewer()).not.toBeInTheDocument();
        close(screen.getByRole('dialog', { name: 'Line' }));
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      }

      act(() => window.history.back());
      await waitFor(() => expect((window.history.state as { key?: string } | null)?.key).not.toBe('page'));
    });

    it('takes no entry for a sheet that is an address of its own, or the question a held-back navigation asks', () => {
      render(<Page noEntry />);
      const entries = window.history.length;
      fireEvent.click(screen.getByRole('button', { name: 'Ask' }));

      expect(window.history.length).toBe(entries);
    });
  });

  /** Escape pressed over a question is the question's way back: the sheet under it stays, with what was typed into it. */
  it('leaves Escape to a question asked inside it, and takes the next one itself', () => {
    function Page() {
      const [open, setOpen] = useState(true);
      const [asking, setAsking] = useState(false);
      return open ? (
        <Sheet title="Scheme" onClose={() => setOpen(false)}>
          <input aria-label="Name" defaultValue="" />
          {asking ? (
            <Question note="Delete it?" yes="Yes" busy={false} onYes={() => undefined} onCancel={() => setAsking(false)} />
          ) : (
            <button type="button" onClick={() => setAsking(true)}>
              Delete
            </button>
          )}
        </Sheet>
      ) : null;
    }
    render(<Page />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'typed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    // The question holds the focus, so it is what a screen reader reads.
    expect(screen.getByText('Delete it?')).toHaveFocus();

    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByText('Delete it?')).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('typed');

    // The next one is the sheet's, which asks before it throws away what was typed.
    fireEvent.keyDown(document.body, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('makes the page behind it unreachable while it is open, and gives it back as it closes', () => {
    function Page() {
      const [open, setOpen] = useState(true);
      return (
        <>
          <p>The page</p>
          <div>
            {open ? (
              <Sheet title="Question" onClose={() => setOpen(false)}>
                <p>Inside</p>
              </Sheet>
            ) : null}
          </div>
        </>
      );
    }
    render(<Page />);

    expect(screen.getByText('The page')).toHaveAttribute('inert');
    // Out of the tree too, for a tool that reads the markup and does not know `inert`.
    expect(screen.getByText('The page')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByText('Inside').closest('[inert], [aria-hidden]')).toBeNull();

    act(() => void fireEvent.keyDown(document, { key: 'Escape' }));
    expect(screen.getByText('The page')).not.toHaveAttribute('inert');
    expect(screen.getByText('The page')).not.toHaveAttribute('aria-hidden');
  });

  /** A page with one button, which opens a sheet with one field in it. */
  function Asking() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          Ask
        </button>
        {open ? (
          <Sheet title="Question" note="for the whole tent" onClose={() => setOpen(false)}>
            <input aria-label="Answer" />
          </Sheet>
        ) : null}
      </>
    );
  }

  const ask = () => {
    render(<Asking />);
    const opener = screen.getByRole('button', { name: 'Ask' });
    opener.focus();
    fireEvent.click(opener);
    const sheet = screen.getByRole('dialog', { name: 'Question' });
    return { opener, sheet, backdrop: sheet.parentElement!, handle: sheet.firstElementChild as HTMLElement };
  };

  it('closes on a tap beside it, and gives the focus back to what opened it', () => {
    const { opener, backdrop } = ask();

    fireEvent.pointerDown(backdrop);
    // What a browser does with a press on something that takes no focus.
    act(() => (document.activeElement as HTMLElement).blur());
    fireEvent.click(backdrop);

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });

  it('stays open where a press that began inside it is let go beside it', () => {
    const { backdrop } = ask();

    fireEvent.pointerDown(screen.getByRole('textbox', { name: 'Answer' }));
    fireEvent.click(backdrop);

    expect(screen.getByRole('dialog', { name: 'Question' })).toBeInTheDocument();
  });

  it('follows its handle down, springs back from a short pull and is put away by a long one', () => {
    const { sheet, handle } = ask();

    fireEvent.pointerDown(handle, { clientY: 100 });
    fireEvent.pointerMove(handle, { clientY: 140 });
    expect(sheet.style.transform).toBe('translateY(40px)');
    fireEvent.pointerUp(handle, { clientY: 140 });
    expect(sheet.style.transform).toBe('');
    expect(screen.getByRole('dialog', { name: 'Question' })).toBeInTheDocument();

    fireEvent.pointerDown(handle, { clientY: 100 });
    fireEvent.pointerMove(handle, { clientY: 260 });
    fireEvent.pointerUp(handle, { clientY: 260 });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  /**
   * The page behind an open sheet does not scroll (`data-held` in global.css),
   * and scrolls again the moment the last sheet is gone - in Safari it stayed
   * still after a sheet was closed (#210).
   */
  describe('and the page behind it', () => {
    const held = () => document.documentElement.hasAttribute('data-held');
    const reachable = () => expect(document.querySelector('[inert], [aria-hidden]')).toBeNull();

    const closers: [string, (parts: ReturnType<typeof ask>) => void | Promise<void>][] = [
      ['its cross', () => fireEvent.click(screen.getByRole('button', { name: 'Close' }))],
      ['Escape', () => act(() => void fireEvent.keyDown(document, { key: 'Escape' }))],
      [
        'a tap beside it',
        ({ backdrop }) => {
          fireEvent.pointerDown(backdrop);
          fireEvent.click(backdrop);
        },
      ],
      [
        'its handle',
        ({ handle }) => {
          fireEvent.pointerDown(handle, { clientY: 100 });
          fireEvent.pointerMove(handle, { clientY: 260 });
          fireEvent.pointerUp(handle, { clientY: 260 });
        },
      ],
      [
        'the browser´s Back',
        async () => {
          await act(async () => {
            window.history.back();
            await new Promise(resolve => window.addEventListener('popstate', resolve, { once: true }));
          });
        },
      ],
    ];

    it.each(closers)('is held still while it is open, and let go as it is closed by %s', async (_, close) => {
      const parts = ask();
      expect(held()).toBe(true);

      await close(parts);

      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(held()).toBe(false);
      reachable();
    });

    /** A sheet that closes on the server's answer does so from a promise, outside `act`. */
    it('is given back in the same moment the sheet goes, also when an answer that arrives later closes it', async () => {
      function Page() {
        const [open, setOpen] = useState(true);
        return (
          <>
            <p>The page</p>
            {open ? (
              <Sheet title="Pair" onClose={() => setOpen(false)}>
                <button type="button" onClick={() => void Promise.resolve().then(() => setOpen(false))}>
                  Send
                </button>
              </Sheet>
            ) : null}
          </>
        );
      }
      render(<Page />);
      let stillInert: Element | null | undefined;
      const watch = new MutationObserver(() => {
        if (stillInert === undefined && !document.querySelector('[role="dialog"]')) {
          stillInert = document.querySelector('[inert], [aria-hidden]');
        }
      });
      watch.observe(document.body, { childList: true, subtree: true });
      onTestFinished(() => watch.disconnect());

      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

      expect(stillInert).toBeNull();
      reachable();
    });

    it('stays held until the last of the sheets over it is closed', () => {
      function Page() {
        const [outer, setOuter] = useState(true);
        const [inner, setInner] = useState(false);
        return outer ? (
          <Sheet title="Scheme" onClose={() => setOuter(false)}>
            <button type="button" onClick={() => setInner(true)}>
              Pick
            </button>
            {inner ? (
              <Sheet title="Pick one" onClose={() => setInner(false)}>
                <p>Choices</p>
              </Sheet>
            ) : null}
          </Sheet>
        ) : null;
      }
      render(<Page />);
      fireEvent.click(screen.getByRole('button', { name: 'Pick' }));
      expect(screen.getByRole('dialog', { name: 'Pick one' })).toBeInTheDocument();

      fireEvent.click(within(screen.getByRole('dialog', { name: 'Pick one' })).getByRole('button', { name: 'Close' }));
      expect(screen.queryByRole('dialog', { name: 'Pick one' })).not.toBeInTheDocument();
      expect(screen.getByRole('dialog', { name: 'Scheme' })).toBeInTheDocument();
      expect(held()).toBe(true);

      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(held()).toBe(false);
      reachable();
    });

    it('is let go after a sheet that took the place of another is closed', () => {
      function Page() {
        const [open, setOpen] = useState<'first' | 'second' | null>('first');
        return open === 'first' ? (
          <Sheet title="First" onClose={() => setOpen(null)}>
            <button type="button" onClick={() => setOpen('second')}>
              Next
            </button>
          </Sheet>
        ) : open === 'second' ? (
          <Sheet title="Second" onClose={() => setOpen(null)}>
            <p>Last</p>
          </Sheet>
        ) : null;
      }
      render(<Page />);
      fireEvent.click(screen.getByRole('button', { name: 'Next' }));
      expect(screen.getByRole('dialog', { name: 'Second' })).toBeInTheDocument();
      expect(held()).toBe(true);

      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(held()).toBe(false);
      reachable();
    });
  });

  it('marks its backdrop, and says under its title what its answer is for', () => {
    const { sheet, backdrop } = ask();

    // The toasts look for the sheet on top by its backdrop.
    expect(backdrop).toHaveAttribute('data-scrim');
    expect(sheet).toHaveAccessibleName('Question');
    expect(sheet).toHaveTextContent('for the whole tent');
  });
});

/** A page whose action stands where the sheet's Save stood, as the bar's "Eintrag" does on a phone. */
function SavingOver({ onUnder }: { onUnder: () => void }) {
  const [open, setOpen] = useState(true);
  return (
    <MemoryRouter>
      <button type="button" onClick={onUnder}>
        Under the sheet
      </button>
      {open ? (
        <Sheet title="Note" onClose={() => setOpen(false)}>
          <button type="button" onClick={() => setOpen(false)}>
            Save
          </button>
        </Sheet>
      ) : null}
    </MemoryRouter>
  );
}

/** A tap on an element, dated by the finger: a busy page hands it on later than that. */
const tapAt = (element: Element, timeStamp: number, over: MouseEventInit = {}) => {
  const event = createEvent.click(element, { detail: 1, clientX: 200, clientY: 700, ...over });
  Object.defineProperty(event, 'timeStamp', { value: timeStamp });
  fireEvent(element, event);
};

/** A double tap on "Speichern" saved, and its second tap opened an empty Eintrag from the bar under the sheet. */
describe('a second tap on a sheet´s Save', () => {
  /** Each test on a clock of its own: the wait for a second tap outlives the one before. */
  const save = (timeStamp: number) => {
    const onUnder = vi.fn();
    render(<SavingOver onUnder={onUnder} />);
    tapAt(screen.getByRole('button', { name: 'Save' }), timeStamp);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    return { onUnder, under: screen.getByRole('button', { name: 'Under the sheet' }) };
  };

  it('does nothing to the page the first tap uncovered', () => {
    const { onUnder, under } = save(1000);
    tapAt(under, 1300, { detail: 2, clientY: 706 });
    expect(onUnder).not.toHaveBeenCalled();
  });

  it('holds back neither a tap somewhere else, nor a key, nor one at that spot a moment later', () => {
    const { onUnder, under } = save(10000);
    tapAt(under, 10300, { clientY: 640 });
    fireEvent.click(under);
    expect(onUnder).toHaveBeenCalledTimes(2);
    tapAt(under, 10450);
    expect(onUnder).toHaveBeenCalledTimes(3);
  });

  it('goes by when the finger came down, not by when a busy page got round to it', () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const { onUnder, under } = save(20000);
    vi.advanceTimersByTime(900);
    tapAt(under, 20300);
    expect(onUnder).not.toHaveBeenCalled();
  });
});
