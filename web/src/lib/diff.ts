import { diffArrays } from 'diff';

export interface DiffRow {
  type: 'add' | 'del' | 'ctx' | 'skip' | 'note';
  text: string;
  oldLine?: number;
  newLine?: number;
}

export interface FileDiff {
  rows: DiffRow[];
  added: number;
  removed: number;
}

function toLines(text: string): { lines: string[]; endsWithNewline: boolean } {
  if (text === '') return { lines: [], endsWithNewline: true };
  const endsWithNewline = text.endsWith('\n');
  return { lines: (endsWithNewline ? text.slice(0, -1) : text).split('\n'), endsWithNewline };
}

/** Full unified diff between two texts. Nothing is left out. */
export function buildDiff(before: string, after: string): FileDiff {
  const a = toLines(before);
  const b = toLines(after);
  // On huge inputs the library gives up after the timeout: show it as a full replacement.
  const parts = diffArrays(a.lines, b.lines, { timeout: 800 }) ?? [
    { value: a.lines, added: false, removed: true, count: a.lines.length },
    { value: b.lines, added: true, removed: false, count: b.lines.length },
  ];
  const rows: DiffRow[] = [];
  let oldLine = 1;
  let newLine = 1;
  let added = 0;
  let removed = 0;
  for (const part of parts) {
    for (const text of part.value) {
      if (part.added) {
        rows.push({ type: 'add', text, newLine: newLine++ });
        added++;
      } else if (part.removed) {
        rows.push({ type: 'del', text, oldLine: oldLine++ });
        removed++;
      } else {
        rows.push({ type: 'ctx', text, oldLine: oldLine++, newLine: newLine++ });
      }
    }
  }
  if (a.lines.length && b.lines.length && a.endsWithNewline !== b.endsWithNewline) {
    rows.push({
      type: 'note',
      text: b.endsWithNewline ? 'Agrega un salto de línea al final' : 'Quita el salto de línea del final',
    });
  }
  return { rows, added, removed };
}

/** Replaces long unchanged stretches with a "skip" row. For reading past edits, not for approving them. */
export function collapseContext(rows: DiffRow[], context = 3): DiffRow[] {
  const keep = rows.map(() => false);
  rows.forEach((row, index) => {
    if (row.type === 'ctx') return;
    for (let i = Math.max(0, index - context); i <= Math.min(rows.length - 1, index + context); i++) keep[i] = true;
  });
  const result: DiffRow[] = [];
  let hidden: DiffRow[] = [];
  const flush = () => {
    if (hidden.length === 1) result.push(...hidden);
    else if (hidden.length) result.push({ type: 'skip', text: `${hidden.length} líneas sin cambios` });
    hidden = [];
  };
  rows.forEach((row, index) => {
    if (keep[index]) {
      flush();
      result.push(row);
    } else hidden.push(row);
  });
  flush();
  return result;
}
