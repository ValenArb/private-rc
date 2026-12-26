import type { IconName } from '../components/Icon';
import type { Question, ToolInput } from '../types';
import { buildDiff, type FileDiff } from './diff';
import { countLines, plural } from './text';

export interface Todo {
  content: string;
  status: 'pending' | 'in_progress' | 'completed';
}

export type ToolBody =
  | { kind: 'command'; command: string }
  | { kind: 'diff'; path: string; diffs: FileDiff[]; overwrites: boolean }
  | { kind: 'todos'; todos: Todo[] }
  | { kind: 'prompt'; text: string }
  | { kind: 'target' }
  | { kind: 'json' };

export interface ToolView {
  icon: IconName;
  label: string;
  /** What the call acts on: a command, path, pattern or address. */
  target: string;
  meta: string;
  body: ToolBody;
  /** Parameters that `target` and `body` do not show. */
  extras: ToolInput;
}

const str = (value: unknown): string | null => (typeof value === 'string' ? value : null);

function without(input: ToolInput, ...keys: string[]): ToolInput {
  return Object.fromEntries(Object.entries(input).filter(([key]) => !keys.includes(key)));
}

function parseTodos(value: unknown): Todo[] | null {
  if (!Array.isArray(value)) return null;
  const todos: Todo[] = [];
  for (const item of value as unknown[]) {
    const todo = item as Partial<Todo> | null;
    if (typeof todo?.content !== 'string') return null;
    const status = todo.status === 'completed' || todo.status === 'in_progress' ? todo.status : 'pending';
    todos.push({ content: todo.content, status });
  }
  return todos;
}

function parseEdits(value: unknown): { diffs: FileDiff[]; replaceAll: number } | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const diffs: FileDiff[] = [];
  let replaceAll = 0;
  for (const item of value as unknown[]) {
    const edit = item as ToolInput | null;
    const before = str(edit?.old_string);
    const after = str(edit?.new_string);
    if (before === null || after === null) return null;
    if (edit?.replace_all) replaceAll++;
    diffs.push(buildDiff(before, after));
  }
  return { diffs, replaceAll };
}

const changes = (diffs: FileDiff[]) =>
  `+${diffs.reduce((n, d) => n + d.added, 0)} −${diffs.reduce((n, d) => n + d.removed, 0)}`;

export function toolLabel(name: string): string {
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
  return mcp ? `${mcp[1]} · ${mcp[2]}` : name;
}

export function describeTool(name: string, rawInput: ToolInput | null | undefined): ToolView {
  const input = rawInput && typeof rawInput === 'object' ? rawInput : {};
  const path = str(input.file_path);

  switch (name) {
    case 'Bash': {
      const command = str(input.command);
      if (command === null) break;
      return {
        icon: 'terminal', label: 'Comando', target: command, meta: '',
        body: { kind: 'command', command }, extras: without(input, 'command'),
      };
    }
    case 'Edit': {
      const edits = parseEdits([input]);
      if (path === null || !edits) break;
      return {
        icon: 'edit', label: 'Editar', target: path, meta: changes(edits.diffs),
        body: { kind: 'diff', path, diffs: edits.diffs, overwrites: false },
        extras: without(input, 'file_path', 'old_string', 'new_string', ...(input.replace_all ? [] : ['replace_all'])),
      };
    }
    case 'MultiEdit': {
      const edits = parseEdits(input.edits);
      if (path === null || !edits) break;
      const extras = without(input, 'file_path', 'edits');
      if (edits.replaceAll) extras.replace_all = `${edits.replaceAll} de ${edits.diffs.length} ediciones`;
      return {
        icon: 'edit', label: 'Editar', target: path, meta: changes(edits.diffs),
        body: { kind: 'diff', path, diffs: edits.diffs, overwrites: false }, extras,
      };
    }
    case 'Write': {
      const content = str(input.content);
      if (path === null || content === null) break;
      return {
        icon: 'file', label: 'Escribir', target: path, meta: plural(countLines(content), 'línea', 'líneas'),
        body: { kind: 'diff', path, diffs: [buildDiff('', content)], overwrites: true },
        extras: without(input, 'file_path', 'content'),
      };
    }
    case 'Read': {
      if (path === null) break;
      return { icon: 'file', label: 'Leer', target: path, meta: '', body: { kind: 'target' }, extras: without(input, 'file_path') };
    }
    case 'Grep':
    case 'Glob': {
      const pattern = str(input.pattern);
      if (pattern === null) break;
      const where = str(input.path) ?? str(input.glob);
      return {
        icon: 'search', label: name === 'Grep' ? 'Buscar texto' : 'Buscar archivos', target: pattern,
        meta: where ? `en ${where}` : '', body: { kind: 'target' }, extras: without(input, 'pattern'),
      };
    }
    case 'TodoWrite': {
      const todos = parseTodos(input.todos);
      if (!todos) break;
      const done = todos.filter((todo) => todo.status === 'completed').length;
      const current = todos.find((todo) => todo.status === 'in_progress');
      return {
        icon: 'checklist', label: 'Tareas', target: current?.content ?? '', meta: `${done}/${todos.length}`,
        body: { kind: 'todos', todos }, extras: without(input, 'todos'),
      };
    }
    case 'Task':
    case 'Agent': {
      const prompt = str(input.prompt);
      if (prompt === null) break;
      return {
        icon: 'agent', label: 'Subagente', target: str(input.description) ?? prompt, meta: str(input.subagent_type) ?? '',
        body: { kind: 'prompt', text: prompt }, extras: without(input, 'prompt', 'description', 'subagent_type'),
      };
    }
    case 'WebFetch':
    case 'WebSearch': {
      const key = name === 'WebFetch' ? 'url' : 'query';
      const target = str(input[key]);
      if (target === null) break;
      return {
        icon: 'globe', label: name === 'WebFetch' ? 'Abrir página' : 'Buscar en la web', target, meta: '',
        body: { kind: 'target' }, extras: without(input, key),
      };
    }
  }

  const first = Object.values(input).find((value) => typeof value === 'string' && value) as string | undefined;
  return { icon: 'tool', label: toolLabel(name), target: first ?? '', meta: '', body: { kind: 'json' }, extras: {} };
}

/** Shortens a path inside the project. Only for past activity, approvals show the full path. */
export function relativePath(path: string, root: string | undefined): string {
  if (!root) return path;
  const base = root.endsWith('/') ? root : `${root}/`;
  return path.startsWith(base) ? path.slice(base.length) : path;
}

export function parseQuestions(input: ToolInput): Question[] {
  if (!Array.isArray(input.questions)) return [];
  return (input.questions as Partial<Question>[])
    .filter((item) => typeof item?.question === 'string')
    .map((item) => ({
      question: item.question!,
      header: item.header,
      multiSelect: Boolean(item.multiSelect),
      options: Array.isArray(item.options) ? item.options.filter((option) => typeof option?.label === 'string') : [],
    }));
}

export interface Choice {
  selected: string[];
  other: string;
  useOther: boolean;
}

/** Answers keyed by question text, or null while some question is unanswered. */
export function collectAnswers(questions: Question[], choices: Record<string, Choice>): Record<string, string | string[]> | null {
  const answers: Record<string, string | string[]> = {};
  for (const { question, multiSelect } of questions) {
    const choice = choices[question];
    const other = choice?.useOther ? choice.other.trim() : '';
    if (!choice || (choice.useOther && !other)) return null;
    const all = [...choice.selected, ...(other ? [other] : [])];
    if (all.length === 0) return null;
    answers[question] = multiSelect ? all : all[all.length - 1]!;
  }
  return answers;
}
