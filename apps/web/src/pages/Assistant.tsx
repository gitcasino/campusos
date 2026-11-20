// Assistant page — the conversational, authorized, DB-grounded AI companion
// (spec.md section 7). Sends bounded conversation history for contextual
// follow-ups, persists turns across navigation (sessionStorage, per account),
// renders tool rows as structured tables, maps error codes to friendly copy —
// raw server traces are never shown — and renders answers with a small
// dependency-free markdown-lite renderer (paragraphs, lists, bold, inline
// code, fenced code) inside the scroll-pinned chat card.

import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ApiError, post } from '../api/client';
import { useAuth } from '../hooks/useAuth';
import { PageHeader } from '../components/ui';

interface ChatTurn {
  role: 'user' | 'assistant';
  text: string;
  /** Structured rows from a grounded tool answer, if any. */
  data?: Array<Record<string, unknown>> | null;
  /** Assistant error notices — shown, but never sent back as history. */
  error?: boolean;
}

const TURNS_KEY_PREFIX = 'campusos.assistant.turns.v1';
const MAX_STORED_TURNS = 40;
const MAX_HISTORY_TURNS = 10;

function readTurns(userId: string): ChatTurn[] {
  try {
    const raw = sessionStorage.getItem(`${TURNS_KEY_PREFIX}:${userId}`);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (turn): turn is ChatTurn =>
          typeof turn === 'object' &&
          turn !== null &&
          ((turn as ChatTurn).role === 'user' || (turn as ChatTurn).role === 'assistant') &&
          typeof (turn as ChatTurn).text === 'string'
      )
      .slice(-MAX_STORED_TURNS);
  } catch {
    return [];
  }
}

function writeTurns(userId: string, turns: ChatTurn[]): void {
  try {
    sessionStorage.setItem(`${TURNS_KEY_PREFIX}:${userId}`, JSON.stringify(turns.slice(-MAX_STORED_TURNS)));
  } catch {
    // Storage unavailable (private mode/quota) — the page still works in-memory.
  }
}

function assistantErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    switch (err.code) {
      case 'AI_UNAVAILABLE':
        return 'The assistant is not configured in this environment. Core CampusOS features are unaffected.';
      case 'AI_RATE_LIMITED':
        return 'You have asked a lot of questions recently — please give it a rest and try again in a while.';
      case 'AI_TOOL_NOT_AUTHORIZED':
        return 'That record is outside your access, so I cannot show it to you.';
      case 'AI_TOOL_FAILED':
        return 'I could not read that record just now — please try again in a bit.';
      case 'AI_PROVIDER_ERROR':
        return 'The AI service is unreachable right now — please try again in a bit.';
      default:
        break;
    }
  }
  return 'I could not answer that right now. The assistant runs on a free OpenRouter tier and may be offline — core CampusOS features are unaffected.';
}

const COLUMN_LABELS: Record<string, string> = {
  registrationNumber: 'Reg. no',
  enrollmentStatus: 'Enrollment',
  feeType: 'Fee',
  academicTerm: 'Term',
  amountDue: 'Due',
  amountPaid: 'Paid',
  status: 'Status',
  dueDate: 'Due date',
  weekday: 'Day',
  startTime: 'Start',
  endTime: 'End',
  subject: 'Subject',
  room: 'Room',
  faculty: 'Faculty',
  examDate: 'Date',
  venue: 'Venue',
  assessmentType: 'Assessment',
  marksObtained: 'Marks',
  maxMarks: 'Max',
  grade: 'Grade',
  kind: 'Type',
  title: 'Title',
  publishedAt: 'Published',
  expiresAt: 'Expires',
  updatedAt: 'Updated',
  code: 'Code',
  durationSemesters: 'Semesters',
  assignment: 'Assignment',
  submittedAt: 'Submitted',
  marks: 'Marks',
};

function columnLabel(key: string): string {
  if (key === 'isPast') return 'When';
  return COLUMN_LABELS[key] ?? key.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());
}

function cellValue(key: string, value: unknown): string {
  if (key === 'isPast') return value === false ? 'Upcoming' : 'Past';
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (Array.isArray(value)) return value.join(', ');
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function dataTable(rows: Array<Record<string, unknown>>) {
  const columns: string[] = [];
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!columns.includes(key)) columns.push(key);
    }
    if (columns.length >= 6) break;
  }
  return (
    <div className="chat-data">
      <table className="chat-data-table">
        <thead>
          <tr>
            {columns.map((key) => (
              <th key={key}>{columnLabel(key)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index}>
              {columns.map((key) => (
                <td key={key}>{cellValue(key, row[key])}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ---- Markdown-lite rendering (no dependencies, no raw HTML) ----
   Supports exactly what the assistant emits: paragraphs split on blank
   lines, bullet/numbered lists, **bold**, `inline code`, and ``` fences
   (the fence's first line may be a language tag). Everything else is
   shown as plain pre-wrapped text. */
const FENCE_LANGS = new Set([
  'ts', 'tsx', 'js', 'jsx', 'javascript', 'typescript', 'python', 'py',
  'json', 'bash', 'sh', 'shell', 'sql', 'html', 'css', 'text', 'txt',
  'md', 'diff', 'java', 'c', 'cpp', 'go', 'rust', 'rs', 'yaml', 'yml',
  'ini', 'env', 'graphql', 'react',
]);
const LIST_ITEM = /^\s*(?:[-*•]|\d+[.)])\s+/;

function renderInline(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(\*\*[^*\n]+\*\*|`[^`\n]+`)/g;
  let cursor = 0;
  let key = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > cursor) nodes.push(text.slice(cursor, match.index));
    const token = match[0];
    if (token.startsWith('**')) {
      nodes.push(<strong key={key++}>{token.slice(2, -2)}</strong>);
    } else {
      nodes.push(<code key={key++}>{token.slice(1, -1)}</code>);
    }
    cursor = match.index + token.length;
  }
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return nodes;
}

function renderMessage(text: string): ReactNode {
  const blocks: ReactNode[] = [];
  let key = 0;
  text.split('```').forEach((segment, index) => {
    if (index % 2 === 1) {
      const lines = segment.split('\n');
      if (lines.length > 1 && FENCE_LANGS.has(lines[0].trim().toLowerCase())) lines.shift();
      blocks.push(
        <pre key={key++}>
          <code>{lines.join('\n').replace(/\n+$/, '')}</code>
        </pre>
      );
      return;
    }
    for (const para of segment.split(/\n{2,}/)) {
      if (!para.trim()) continue;
      const lines = para.split('\n');
      if (lines.every((line) => LIST_ITEM.test(line))) {
        const ordered = /^\s*\d+[.)]\s+/.test(lines[0]);
        const items = lines.map((line, lineIndex) => (
          <li key={lineIndex}>{renderInline(line.replace(LIST_ITEM, ''))}</li>
        ));
        blocks.push(ordered ? <ol key={key++}>{items}</ol> : <ul key={key++}>{items}</ul>);
      } else {
        blocks.push(<p key={key++}>{renderInline(para)}</p>);
      }
    }
  });
  return blocks;
}

interface ChatUser {
  id: string;
  role: 'admin' | 'faculty' | 'student';
}

function AssistantChat({ user }: { user: ChatUser | null }) {
  // Restored lazily from sessionStorage; the parent remounts this panel
  // (key=user id) whenever the signed-in account changes.
  const [turns, setTurns] = useState<ChatTurn[]>(() => (user?.id ? readTurns(user.id) : []));
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Smart auto-scroll: follow new messages only while the user is near the
  // bottom of the history, so reading older messages never gets yanked.
  const logRef = useRef<HTMLDivElement | null>(null);
  const stickToBottom = useRef(true);
  const firstScroll = useRef(true);

  function handleLogScroll() {
    const el = logRef.current;
    if (!el) return;
    stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 96;
  }

  useEffect(() => {
    const el = logRef.current;
    if (!el || !stickToBottom.current) return;
    const reduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const behavior: ScrollBehavior = firstScroll.current || reduced ? 'auto' : 'smooth';
    firstScroll.current = false;
    el.scrollTo({ top: el.scrollHeight, behavior });
  }, [turns, busy]);

  // Persist across navigation (external system — safe in an effect).
  useEffect(() => {
    if (!user?.id) return;
    writeTurns(user.id, turns);
  }, [user?.id, turns]);

  async function ask(question: string) {
    if (!question.trim() || busy) return;
    setBusy(true);
    setError(null);

    // Bounded, sanitized context: recent real turns only (no error notices).
    const history = turns
      .filter((turn) => !turn.error)
      .slice(-MAX_HISTORY_TURNS)
      .map((turn) => ({ role: turn.role, text: turn.text }));

    setTurns((prev) => [...prev, { role: 'user', text: question }]);
    setInput('');
    try {
      const response = await post<{
        answer: string;
        tool: string | null;
        grounded: boolean;
        data: Array<Record<string, unknown>> | null;
      }>('/api/v1/ai/assistant', { question, history });
      setTurns((prev) => [
        ...prev,
        { role: 'assistant', text: response.answer, data: response.data && response.data.length > 0 ? response.data : null },
      ]);
    } catch (err) {
      const friendly = assistantErrorMessage(err);
      setError(friendly);
      setTurns((prev) => [...prev, { role: 'assistant', text: friendly, error: true }]);
    } finally {
      setBusy(false);
    }
  }

  const suggestions = user?.role === 'student'
    ? ['What do I owe in fees?', 'Show my timetable', 'When are my published exams?', 'What did I score recently?']
    : user?.role === 'faculty'
      ? ['Which circulars are current?', 'What is in my subject list?']
      : ['Which students owe fees?', 'Search student Aarav', 'What programs do we run?', 'Summarize outstanding fees'];

  return (
    <div className="surface-card chat-card">
      <div className="chat-log" ref={logRef} onScroll={handleLogScroll}>
        {turns.length === 0 ? (
          <div className="chat-empty">
            <p>Ask about fees, timetable, exams, results, circulars or assignments — or just chat.</p>
            <div className="chat-suggestions">
              {suggestions.map((s) => (
                <button key={s} type="button" className="btn-ghost" onClick={() => ask(s)}>
                  {s}
                </button>
              ))}
            </div>
          </div>
        ) : (
          turns.map((turn, index) => (
            <div key={index} className={`chat-turn ${turn.role}`}>
              <div className={`chat-bubble${turn.error ? ' chat-error' : ''}`}>{renderMessage(turn.text)}</div>
              {turn.role === 'assistant' && turn.data && turn.data.length > 0 ? dataTable(turn.data) : null}
            </div>
          ))
        )}
        {busy ? <div className="chat-turn assistant"><div className="chat-bubble typing">Thinking…</div></div> : null}
      </div>

      {error ? <p className="form-error">{error}</p> : null}

      <form
        className="chat-input"
        onSubmit={(e) => {
          e.preventDefault();
          void ask(input);
        }}
      >
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask about your data — or just chat…"
          maxLength={500}
          disabled={busy}
        />
        <button type="submit" className="btn-primary" disabled={busy || !input.trim()}>
          Ask
        </button>
      </form>
    </div>
  );
}

export function AssistantPage() {
  const { user } = useAuth();

  return (
    <div className="page-content" id="mainContent">
      <PageHeader
        title="Campus Assistant"
        subtitle="A casual, context-aware companion — grounded strictly in CampusOS data you are authorized to see. It can chat about anything, but college facts come only from your records."
      />
      {/* Keyed by account: switching users remounts and reloads stored turns. */}
      <AssistantChat key={user?.id ?? 'anon'} user={user} />
    </div>
  );
}
