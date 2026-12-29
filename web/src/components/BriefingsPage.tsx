import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Check, FileText, Lock, Send, Sparkles, Trash2 } from 'lucide-react';
import {
  askBriefing,
  createBriefing,
  deleteBriefing,
  fetchBriefing,
  fetchBriefings,
  setActiveBriefing,
  suggestFactsWithModel,
  updateBriefing,
  uploadBriefingFile,
  type Briefing,
  type BriefingAnswer,
  type BriefingKind,
  type BriefingSummary,
  type Formality,
} from '../api';

interface Props {
  online: boolean;
  formality: Formality;
}

const ALLOWED = /\.(txt|md|pdf)$/i;

function factsFromText(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/^\s*(?:[-*•]+|\d{1,2}[.)])\s+/, '').replace(/\s+/g, ' ').trim();
    if (!line || seen.has(line.toLowerCase())) continue;
    seen.add(line.toLowerCase());
    out.push(line);
  }
  return out.slice(0, 60);
}

function sourceLabel(provider: string, source: string): string {
  if (source === 'model') return `Local model (${provider.replace(/^local:/, '')})`;
  if (source === 'facts') return 'From your briefing';
  return 'Not in your briefing: honest reply';
}

/** Create and edit briefings before a call, pick the active one, and test a question. Everything stays local. */
export function BriefingsPage({ online, formality }: Props) {
  const [list, setList] = useState<BriefingSummary[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [current, setCurrent] = useState<Briefing | null>(null);
  const [kind, setKind] = useState<BriefingKind>('interview');
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [factsText, setFactsText] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState<BriefingAnswer | null>(null);
  const [answerMs, setAnswerMs] = useState<number | null>(null);
  const [pick, setPick] = useState(0);

  const reload = useCallback(async () => {
    if (!online) return;
    try {
      const res = await fetchBriefings();
      setList(res.briefings);
      setActiveId(res.active_id);
    } catch (e) {
      setError(String((e as Error).message));
    }
  }, [online]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const open = async (id: string) => {
    setError('');
    const b = await fetchBriefing(id);
    setCurrent(b);
    setKind(b.kind);
    setTitle(b.title);
    setFactsText(b.facts.join('\n'));
    setNote('');
  };

  const startNew = () => {
    setCurrent(null);
    setKind('interview');
    setTitle('');
    setText('');
    setFiles([]);
    setFactsText('');
    setNote('');
    setError('');
  };

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(String((e as Error).message));
    } finally {
      setBusy(false);
    }
  };

  const save = () =>
    run(async () => {
      const bad = files.find((f) => !ALLOWED.test(f.name) || f.size > 4 * 1024 * 1024);
      if (bad) throw new Error(`${bad.name}: use a .txt, .md or .pdf file up to 4 MB`);
      if (!current && !text.trim() && !files.length) throw new Error('Paste some text or add a file.');
      let b = current
        ? await updateBriefing(current.id, { title, kind, facts: factsFromText(factsText) })
        : await createBriefing(kind, title, text);
      if (current && text.trim()) {
        const res = await fetch(`/api/briefings/${b.id}/text`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text, name: 'Pasted text' }),
        });
        if (res.ok) b = (await res.json()).briefing;
      }
      for (const f of files) b = await uploadBriefingFile(b.id, f);
      setCurrent(b);
      setFactsText(b.facts.join('\n'));
      setText('');
      setFiles([]);
      setNote(`${b.facts.length} facts. Check and edit them, then use the briefing for your call.`);
      await reload();
    });

  const saveFacts = () =>
    run(async () => {
      if (!current) return;
      const b = await updateBriefing(current.id, { title, kind, facts: factsFromText(factsText) });
      setCurrent(b);
      setFactsText(b.facts.join('\n'));
      setNote(`${b.facts.length} facts saved.`);
      await reload();
    });

  const modelFacts = () =>
    run(async () => {
      if (!current) return;
      setNote('The local model is reading your sources…');
      const res = await suggestFactsWithModel(current.id);
      setFactsText(factsFromText(`${factsText}\n${res.facts.join('\n')}`).join('\n'));
      setNote(`${res.facts.length} facts suggested by ${res.provider}. Check them, then save.`);
    });

  const activate = (id: string | null) =>
    run(async () => {
      setActiveId(await setActiveBriefing(id));
      setAnswer(null);
    });

  const remove = () =>
    run(async () => {
      if (!current || !window.confirm('Delete this briefing from this computer?')) return;
      await deleteBriefing(current.id);
      startNew();
      await reload();
    });

  const ask = () =>
    run(async () => {
      if (!question.trim()) return;
      const res = await askBriefing(question, question, formality, true);
      setAnswer(res.answer);
      setAnswerMs(res.total_ms ?? res.instant_ms);
      setPick(0);
    });

  if (!online) {
    return (
      <div className="live-page">
        <section className="page-head">
          <h2>Briefings</h2>
          <p>Briefings need the interpreter server on this computer. Start it, then reload this page.</p>
        </section>
      </div>
    );
  }

  const item = answer?.answers[pick];

  return (
    <div className="live-page">
      <section className="page-head">
        <h2>Briefings</h2>
        <p>
          Before a call, add what you know: the job ad, your CV facts, project notes or the agenda. During the call, the
          side panel shows answers in simple German built only from these facts.
        </p>
        <p className="notice-inline ok">
          <Lock size={15} aria-hidden="true" /> Saved on this computer only (data/briefings). While a briefing is active,
          cloud mode is off and answers come from the local model.
        </p>
      </section>

      <div className="live-grid">
        <div className="live-col">
          <section className="card" aria-labelledby="bl-h">
            <h3 id="bl-h" className="card-title">Your briefings</h3>
            <ul className="briefing-list">
              <li>
                <label className="check">
                  <input type="radio" name="active-briefing" checked={!activeId} onChange={() => void activate(null)} /> No
                  briefing (general reply suggestions)
                </label>
              </li>
              {list.map((b) => (
                <li key={b.id}>
                  <label className="check">
                    <input type="radio" name="active-briefing" checked={activeId === b.id} onChange={() => void activate(b.id)} />{' '}
                    {b.title}
                  </label>
                  <span className="muted">
                    {b.kind === 'interview' ? 'Job interview' : 'Client call'} · {b.facts_count} facts
                  </span>
                  <button type="button" className="btn btn-sm" onClick={() => void open(b.id)}>
                    Edit
                  </button>
                </li>
              ))}
            </ul>
            <button type="button" className="btn" onClick={startNew}>
              New briefing
            </button>
          </section>

          <section className="card" aria-labelledby="ask-h">
            <h3 id="ask-h" className="card-title">Test a question</h3>
            <p className="muted">Uses the active briefing, like the side panel does during a call.</p>
            <div className="form-bar">
              <label className="sr-only" htmlFor="ask-q">Question</label>
              <input
                id="ask-q"
                className="grow"
                type="text"
                value={question}
                placeholder="Stellen Sie sich bitte kurz vor."
                onChange={(e) => setQuestion(e.target.value)}
              />
              <button type="button" className="btn btn-teal" disabled={!activeId || busy} onClick={() => void ask()}>
                <Send size={15} aria-hidden="true" /> Ask
              </button>
            </div>
            {!activeId && <p className="muted">Pick a briefing first.</p>}
            {answer && item && (
              <div className="answer-view" aria-live="polite">
                <p className="subtitle-tag">
                  {sourceLabel(answer.provider, item.source)}
                  {answer.interview_label ? ` · ${answer.interview_label}` : ''}
                  {answerMs !== null ? ` · ${Math.round(answerMs)} ms` : ''}
                </p>
                <ol className="answer-lines" lang="de">
                  {item.lines.map((l, i) => (
                    <li key={i}>{l}</li>
                  ))}
                </ol>
                <p className="answer-en" lang="en">{item.en}</p>
                {item.key_points.length > 0 && (
                  <ul className="tag-row" aria-label="Key points">
                    {item.key_points.map((k) => (
                      <li key={k} className="tag">{k}</li>
                    ))}
                  </ul>
                )}
                {answer.answers.length > 1 && (
                  <div className="seg" role="group" aria-label="Pick an answer">
                    {answer.answers.map((_, i) => (
                      <button key={i} type="button" className={i === pick ? 'active' : ''} aria-pressed={i === pick} onClick={() => setPick(i)}>
                        {i + 1}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            {answer === null && answerMs !== null && <p className="muted">That is not a question or request.</p>}
          </section>
        </div>

        <section className="card live-col" aria-labelledby="be-h">
          <h3 id="be-h" className="card-title">
            <FileText size={16} aria-hidden="true" /> {current ? `Edit: ${current.title}` : 'New briefing'}
          </h3>
          <fieldset className="field">
            <legend className="field-label">Type</legend>
            <div className="seg" role="radiogroup" aria-label="Type">
              {(['interview', 'client'] as BriefingKind[]).map((k) => (
                <button key={k} type="button" role="radio" aria-checked={kind === k} className={kind === k ? 'active' : ''} onClick={() => setKind(k)}>
                  {k === 'interview' ? 'Job interview' : 'Client call'}
                </button>
              ))}
            </div>
          </fieldset>
          <label className="field">
            <span className="field-label">Title</span>
            <input type="text" value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label className="field">
            <span className="field-label">Paste text (job ad, CV facts, project notes, agenda)</span>
            <textarea rows={6} value={text} maxLength={60000} onChange={(e) => setText(e.target.value)} />
          </label>
          <label className="field">
            <span className="field-label">Add files (.txt, .md, .pdf)</span>
            <input type="file" accept=".txt,.md,.pdf" multiple onChange={(e) => setFiles(Array.from(e.target.files ?? []))} />
          </label>
          <button type="button" className="btn btn-accent" disabled={busy} onClick={() => void save()}>
            <Check size={15} aria-hidden="true" /> {current ? 'Save (and add sources)' : 'Save and extract facts'}
          </button>

          {current && (
            <>
              <label className="field">
                <span className="field-label">Fact sheet (one fact per line, edit before the call)</span>
                <textarea rows={10} value={factsText} onChange={(e) => setFactsText(e.target.value)} />
              </label>
              <div className="form-bar">
                <button type="button" className="btn" disabled={busy} onClick={() => void saveFacts()}>
                  Save facts
                </button>
                <button type="button" className="btn" disabled={busy} onClick={() => void modelFacts()}>
                  <Sparkles size={15} aria-hidden="true" /> Suggest facts with the local model
                </button>
                <button type="button" className="btn btn-teal" disabled={busy} onClick={() => void activate(current.id)}>
                  Use for the next call
                </button>
                <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void remove()}>
                  <Trash2 size={15} aria-hidden="true" /> Delete
                </button>
              </div>
            </>
          )}
          {note && <p className="muted" role="status">{note}</p>}
          {error && (
            <p className="inline-error" role="alert">
              <AlertTriangle size={15} aria-hidden="true" /> {error}
            </p>
          )}
        </section>
      </div>
    </div>
  );
}
