/**
 * What changed between one prompt and the next.
 *
 * Iterating on a prompt means changing a clause and leaving the rest alone, and
 * two paragraphs of near-identical prose are genuinely hard to compare by eye —
 * which is how you end up regenerating something you meant to change and not
 * noticing. Marking the difference turns that into a glance.
 *
 * Word-level rather than character-level: a character diff on prose produces
 * highlighted fragments inside words, which is noise. Whitespace rides along
 * with the word before it, so concatenating the `same` and `added` parts gives
 * back the new prompt exactly. The `removed` parts are context rather than a
 * second document — where the two prompts differ only in spacing or case, the
 * new spelling is what is kept, so the old side does not round-trip.
 */

export type DiffKind = 'same' | 'added' | 'removed';

export interface DiffPart {
  kind: DiffKind;
  text: string;
}

/**
 * Split into words, each carrying the whitespace that follows it.
 *
 * Keeping the trailing space attached is what lets the parts be concatenated
 * back into the original — a renderer that had to re-insert spaces would get
 * the ones around punctuation wrong.
 */
function tokenise(text: string): string[] {
  return text.match(/\S+\s*/g) ?? [];
}

/** The word a token is, for comparison: no surrounding space, no case. */
function key(token: string): string {
  return token.trim().toLowerCase();
}

/** The same in sentences, for two texts too different to compare word by word. */
function sentences(text: string): string[] {
  return text.match(/[^.!?\n]*[.!?\n]+\s*|[^.!?\n]+$/g) ?? [];
}

/**
 * How large a table may get. A prompt of a few hundred words is nowhere near
 * it; a video's text is thousands, and the table grows with the square.
 */
const TABLE_LIMIT = 1_000_000;

/**
 * The longest common subsequence of two lists, as a table of lengths, row by
 * row with one more of each than there are entries.
 */
function lcsTable(a: string[], b: string[]): Uint16Array {
  const width = b.length + 1;
  const table = new Uint16Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      const at = i * width + j;
      table[at] =
        a[i] === b[j] ? table[at + width + 1]! + 1 : Math.max(table[at + width]!, table[at + 1]!);
    }
  }
  return table;
}

/**
 * How `next` differs from `previous`.
 *
 * Adjacent parts of the same kind are merged, so a run of new words is one
 * highlight rather than six. With no previous prompt everything is `same`:
 * a first prompt has not changed from anything, and marking all of it would
 * say nothing.
 */
export function diffPrompts(previous: string, next: string): DiffPart[] {
  if (previous.trim() === '') return next === '' ? [] : [{ kind: 'same', text: next }];

  let before = tokenise(previous);
  let after = tokenise(next);
  const parts: DiffPart[] = [];
  const push = (kind: DiffKind, text: string) => {
    if (text === '') return;
    const last = parts[parts.length - 1];
    if (last?.kind === kind) last.text += text;
    else parts.push({ kind, text });
  };

  // What both begin and end with needs no comparing, and after a change to a
  // sentence or two that is nearly all of it.
  let start = 0;
  while (
    start < before.length &&
    start < after.length &&
    key(before[start]!) === key(after[start]!)
  )
    start += 1;
  let end = 0;
  while (
    end < before.length - start &&
    end < after.length - start &&
    key(before[before.length - 1 - end]!) === key(after[after.length - 1 - end]!)
  )
    end += 1;
  push('same', after.slice(0, start).join(''));
  const tail = after.slice(after.length - end).join('');
  before = before.slice(start, before.length - end);
  after = after.slice(start, after.length - end);
  if (before.length * after.length > TABLE_LIMIT) {
    before = sentences(before.join(''));
    after = sentences(after.join(''));
  }

  const a = before.map(key);
  const b = after.map(key);
  const width = b.length + 1;
  const table = lcsTable(a, b);

  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      // The *new* spelling wins on a case-only difference: this describes what
      // the next prompt says, not what the last one did.
      push('same', after[j]!);
      i += 1;
      j += 1;
    } else if (table[(i + 1) * width + j]! >= table[i * width + j + 1]!) {
      push('removed', before[i]!);
      i += 1;
    } else {
      push('added', after[j]!);
      j += 1;
    }
  }

  while (i < before.length) push('removed', before[i++]!);
  while (j < after.length) push('added', after[j++]!);
  push('same', tail);

  return parts;
}

/**
 * Whether two prompts differ in their words, without working out where.
 *
 * What a screen asks to decide whether to offer the comparison, and it asks on
 * every draw.
 */
export function promptsDiffer(previous: string, next: string): boolean {
  if (previous === next) return false;
  const words = (text: string) => text.trim().toLowerCase().replace(/\s+/g, ' ');
  return words(previous) !== words(next);
}

/** True when anything at all is different. Cheaper to read than a length check. */
export function hasChanges(parts: DiffPart[]): boolean {
  return parts.some((part) => part.kind !== 'same');
}
