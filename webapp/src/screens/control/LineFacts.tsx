import { unbroken } from '@/ui/fact-text';
import { Facts } from '@/ui/Facts';
import { lineFacts, type RowLine } from './rows';

/** The line of a row under Steuerung as its facts, those that need a person in amber: all of them, unless the line says which. */
export function LineFacts({ line }: { line: RowLine }) {
  const amber = (fact: string) => (line.needs ? line.needs.includes(fact) : line.warn === true);

  return (
    <Facts
      facts={lineFacts(line).map(fact =>
        amber(fact) ? (
          <span key={fact} data-tone="warn">
            {unbroken(fact)}
          </span>
        ) : (
          fact
        ),
      )}
    />
  );
}
