import { describe, expect, it } from 'vitest';
import { buildDiff, collapseContext } from '../src/lib/diff';
import { revealHidden, stripAnsi } from '../src/lib/text';
import { collectAnswers, describeTool, parseQuestions, relativePath } from '../src/lib/tools';

describe('diff', () => {
  it('numbers both sides', () => {
    const { rows, added, removed } = buildDiff('a\nb\nc\n', 'a\nB\nc\n');
    expect(rows).toEqual([
      { type: 'ctx', text: 'a', oldLine: 1, newLine: 1 },
      { type: 'del', text: 'b', oldLine: 2 },
      { type: 'add', text: 'B', newLine: 2 },
      { type: 'ctx', text: 'c', oldLine: 3, newLine: 3 },
    ]);
    expect([added, removed]).toEqual([1, 1]);
  });
  it('mentions a change that is only the final newline', () => {
    expect(buildDiff('a', 'a\n').rows.at(-1)?.type).toBe('note');
  });
  it('shows whitespace-only lines and new files completely', () => {
    expect(buildDiff('', 'x\n\n y').rows.map((r) => r.text)).toEqual(['x', '', ' y']);
  });
  it('collapses only unchanged lines', () => {
    const before = Array.from({ length: 30 }, (_, i) => `l${i}`).join('\n');
    const rows = collapseContext(buildDiff(before, before.replace('l15', 'X')).rows, 2);
    expect(rows.map((r) => r.type)).toEqual(['skip', 'ctx', 'ctx', 'del', 'add', 'ctx', 'ctx', 'skip']);
    expect(rows[0]!.text).toBe('13 líneas sin cambios');
  });
});

describe('describeTool', () => {
  it('keeps every parameter that the command does not show', () => {
    const view = describeTool('Bash', { command: 'ls', run_in_background: true, dangerouslyDisableSandbox: true });
    expect(view.target).toBe('ls');
    expect(view.extras).toEqual({ run_in_background: true, dangerouslyDisableSandbox: true });
  });
  it('reports replace_all in edits', () => {
    const edit = { old_string: 'a', new_string: 'b' };
    expect(describeTool('Edit', { file_path: '/f', ...edit, replace_all: true }).extras).toEqual({ replace_all: true });
    expect(describeTool('Edit', { file_path: '/f', ...edit, replace_all: false }).extras).toEqual({});
    const multi = describeTool('MultiEdit', { file_path: '/f', edits: [edit, { ...edit, replace_all: true }] });
    expect(multi.meta).toBe('+2 −2');
    expect(multi.extras).toEqual({ replace_all: '1 de 2 ediciones' });
  });
  it.each([
    ['Bash', { command: 3 }], ['Edit', { file_path: '/f' }], ['MultiEdit', { file_path: '/f', edits: [null] }],
    ['TodoWrite', { todos: [{}] }], ['Read', null], ['Otra', {}],
  ])('falls back to JSON for unexpected input: %s', (name, input) => {
    expect(describeTool(name, input as never).body.kind).toBe('json');
  });
  it('names MCP tools', () => {
    expect(describeTool('mcp__db__run_query', { sql: 'select 1' })).toMatchObject({ label: 'db · run_query', target: 'select 1' });
  });
});

it('reveals characters that disguise a command', () => {
  expect(revealHidden('rm \u202Etxt\u200b\r\n\tok ñ')).toBe('rm ⟨U+202E⟩txt⟨U+200B⟩⟨U+000D⟩\n\tok ñ');
  expect(revealHidden('a\u{e0041}')).toBe('a⟨U+E0041⟩');
});
it('strips terminal colours', () => expect(stripAnsi('\u001b[1;32mok\u001b[0m')).toBe('ok'));
it('shortens only paths inside the project', () => {
  expect(relativePath('/p/a.ts', '/p')).toBe('a.ts');
  expect(relativePath('/pp/a.ts', '/p')).toBe('/pp/a.ts');
});

describe('answers', () => {
  const questions = parseQuestions({ questions: [{ question: '¿Uno?', options: [{ label: 'A' }] }, { question: '¿Varios?', multiSelect: true, options: [] }] });
  it('is keyed by question, with a list only for multi select', () => {
    expect(collectAnswers(questions, {
      '¿Uno?': { selected: [], other: ' libre ', useOther: true },
      '¿Varios?': { selected: ['A', 'B'], other: 'C', useOther: true },
    })).toEqual({ '¿Uno?': 'libre', '¿Varios?': ['A', 'B', 'C'] });
  });
  it('waits for every question and for the free text', () => {
    const one = { selected: ['A'], other: '', useOther: false };
    expect(collectAnswers(questions, { '¿Uno?': one })).toBeNull();
    expect(collectAnswers(questions, { '¿Uno?': one, '¿Varios?': { ...one, useOther: true } })).toBeNull();
  });
});
