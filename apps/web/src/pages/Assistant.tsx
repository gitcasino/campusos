// Assistant page — the authorized, DB-grounded AI helper (spec.md section 7).
// Questions are mapped to fixed server-side tools scoped by the caller's
// role; the pipeline fails closed with a clear message, never a raw crash.

import { useState } from 'react';
import { post } from '../api/client';
import { useAuth } from '../hooks/useAuth';
import { PageHeader, errorMessage } from '../components/ui';

interface ChatTurn {
  role: 'user' | 'assistant';
  text: string;
}

export function AssistantPage() {
  const { user } = useAuth();
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function ask(question: string) {
    if (!question.trim() || busy) return;
    setBusy(true);
    setError(null);
    setTurns((prev) => [...prev, { role: 'user', text: question }]);
    setInput('');
    try {
      const response = await post<{ answer: string; tool: string | null }>('/api/v1/ai/assistant', { question });
      setTurns((prev) => [...prev, { role: 'assistant', text: response.answer }]);
    } catch (err) {
      setError(errorMessage(err));
      setTurns((prev) => [
        ...prev,
        {
          role: 'assistant',
          text: 'I could not answer that right now. The assistant runs on a free OpenRouter tier and may be offline — core CampusOS features are unaffected.',
        },
      ]);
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
    <main className="main-content" id="mainContent">
      <PageHeader
        title="Campus Assistant"
        subtitle="Answers grounded strictly in CampusOS data you are authorized to see. You cannot ask it to write or change data."
      />

      <div className="glass-card chat-card">
        <div className="chat-log">
          {turns.length === 0 ? (
            <div className="chat-empty">
              <p>Ask about fees, timetable, exams, results, circulars or assignments.</p>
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
                <div className="chat-bubble">{turn.text}</div>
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
            placeholder="Ask a question about your CampusOS data…"
            maxLength={500}
            disabled={busy}
          />
          <button type="submit" className="btn-primary" disabled={busy || !input.trim()}>
            Ask
          </button>
        </form>
      </div>
    </main>
  );
}
