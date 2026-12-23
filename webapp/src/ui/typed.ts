/**
 * Whether something was typed that nobody has saved, read off the fields themselves: every field remembers what it
 * held when it was entered, and says it was typed in while it stands and holds something else. A sheet asks by it
 * before it closes (`Sheet.tsx`), and a new release waits by it with its reload (`release-hold.ts`) - so a new form is
 * covered without a word of its own.
 *
 * A tick, a chip and a slider are no typing, and a search is none either. A field whose words are no draft - it saves by
 * itself as it is left, moves the view at once, or is a handle typed as a yes - says so with `data-no-draft`, on itself
 * or on its box.
 */
type Field = HTMLInputElement | HTMLTextAreaElement;

const NOT_TYPED = new Set(['checkbox', 'radio', 'range', 'file', 'color', 'search', 'button', 'submit', 'hidden']);

const isField = (target: EventTarget | null): target is Field =>
  target instanceof HTMLTextAreaElement || (target instanceof HTMLInputElement && !NOT_TYPED.has(target.type));

const entered = new WeakMap<Field, string>();
const touched = new Set<Field>();

const onEnter = ({ target }: Event) => isField(target) && !entered.has(target) && entered.set(target, target.value);
const onType = ({ target }: Event) => isField(target) && !target.closest('[data-no-draft]') && touched.add(target);

if (typeof document !== 'undefined') {
  // On the way down, so that no handler of a screen's keeps them from being heard.
  document.addEventListener('focusin', onEnter, true);
  document.addEventListener('input', onType, true);
  document.addEventListener('change', onType, true);
}

/** What stands in the fields inside `root` is saved, and they go on standing: only what is typed from here on is a draft. */
export const typingSaved = (root: Node | null): void =>
  touched.forEach(field => {
    if (!root?.contains(field)) return;
    touched.delete(field);
    entered.set(field, field.value);
  });

/** Whether a field inside `root` holds something typed since it was entered. */
export const typedIn = (root: Node): boolean =>
  [...touched].some(field => {
    if (!field.isConnected) touched.delete(field);
    return root.contains(field) && field.value !== entered.get(field);
  });
