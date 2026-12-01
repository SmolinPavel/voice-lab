import { useCallback, useEffect, useMemo, useState } from "react";
import {
  createParentApi,
  type Alert,
  type Child,
  type ParentApi,
  type Rules,
  type SessionDetail,
  type SessionSummary,
} from "./api";
import "./parent.css";

export const ALERT_POLL_MS = 10_000;

const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

// Held in state: a fresh client per render would re-run every effect keyed on it.
export function ParentPage(props: { api?: ParentApi }) {
  const [api] = useState(() => props.api ?? createParentApi());
  const [child, setChild] = useState<Child | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // A reset deletes the history on the server; remounting the lists reloads them empty.
  const [generation, setGeneration] = useState(0);

  useEffect(() => {
    api.child().then(setChild, (e) => setLoadError(errorText(e)));
  }, [api]);

  return (
    <main className="parent-shell">
      <header className="parent-masthead">
        <h1>{child ? `${child.name}'s voice agent` : "Parent controls"}</h1>
        <p>Set what the agent must not talk about, read past conversations, act on alerts.</p>
        {loadError && <p className="parent-error">{loadError}</p>}
      </header>
      <AlertsPanel key={`alerts-${generation}`} api={api} />
      {child && <ChildPanel api={api} child={child} onSaved={setChild} />}
      <RulesPanel api={api} />
      <SessionsPanel key={`sessions-${generation}`} api={api} />
      <MemoryPanel
        api={api}
        resetAt={child?.memoryResetAt ?? null}
        onReset={(at) => {
          setChild((c) => (c ? { ...c, memoryResetAt: at } : c));
          setGeneration((g) => g + 1);
        }}
      />
    </main>
  );
}

function ChildPanel({
  api,
  child,
  onSaved,
}: {
  api: Api;
  child: Child;
  onSaved: (c: Child) => void;
}) {
  const [name, setName] = useState(child.name);
  const [age, setAge] = useState(child.age == null ? "" : String(child.age));
  const [about, setAbout] = useState(child.about);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const edit = (set: (v: string) => void) => (e: { target: { value: string } }) => {
    setSaved(false);
    set(e.target.value);
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onSaved(await api.saveChild({ name, age: age.trim() ? Number(age) : null, about }));
      setSaved(true);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="parent-panel" aria-labelledby="child-head">
      <div className="parent-panel-head">
        <h2 id="child-head">About your child</h2>
      </div>
      <form className="parent-panel-body parent-rules" onSubmit={save}>
        <div className="parent-row">
          <label className="parent-label" htmlFor="child-name">
            Name
          </label>
          <input id="child-name" value={name} maxLength={60} onChange={edit(setName)} />
          <label className="parent-label" htmlFor="child-age">
            Age
          </label>
          <input
            id="child-age"
            type="number"
            min={1}
            max={18}
            value={age}
            onChange={edit(setAge)}
          />
        </div>
        <label htmlFor="child-about" className="parent-label">
          What they like, who their friends are, what is going on
        </label>
        <textarea
          id="child-about"
          rows={3}
          value={about}
          placeholder="e.g. Loves dinosaurs and drawing. Her cat is called Luna. Just started 3rd grade."
          onChange={edit(setAbout)}
        />
        <div className="parent-row">
          <button className="parent-primary" type="submit" disabled={busy}>
            {busy ? "Saving…" : "Save"}
          </button>
          {saved && <span className="parent-ok">Saved. Applies from the next conversation.</span>}
        </div>
        {error && <p className="parent-error">{error}</p>}
      </form>
    </section>
  );
}

type Api = ParentApi;

function RulesPanel({ api }: { api: Api }) {
  const [rules, setRules] = useState<Rules | null>(null);
  const [blocked, setBlocked] = useState<Set<string>>(new Set());
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const take = (r: Rules) => {
    setRules(r);
    setBlocked(new Set(r.blockedTopics));
    setText(r.customText);
  };

  useEffect(() => {
    api.rules().then(take, (e) => setError(errorText(e)));
  }, [api]);

  const toggle = (key: string) => {
    setSaved(false);
    setBlocked((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      // Topic order, not click order, so the saved list is stable.
      const keys = (rules?.topics ?? []).map((t) => t.key).filter((k) => blocked.has(k));
      take(await api.saveRules(keys, text));
      setSaved(true);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="parent-panel" aria-labelledby="rules-head">
      <div className="parent-panel-head">
        <h2 id="rules-head">Rules</h2>
      </div>
      <form className="parent-panel-body parent-rules" onSubmit={save}>
        {!rules && !error && <p className="parent-hint">Loading…</p>}
        {rules && (
          <>
            <fieldset>
              <legend>The agent must not talk about</legend>
              {rules.topics.map((t) => (
                <label key={t.key} className="parent-check">
                  <input
                    type="checkbox"
                    checked={blocked.has(t.key)}
                    onChange={() => toggle(t.key)}
                  />
                  {t.label}
                </label>
              ))}
            </fieldset>
            <label htmlFor="rules-text" className="parent-label">
              Anything else
            </label>
            <textarea
              id="rules-text"
              rows={3}
              value={text}
              placeholder="e.g. Don't mention the dog — she is still sad about it."
              onChange={(e) => {
                setSaved(false);
                setText(e.target.value);
              }}
            />
            <div className="parent-row">
              <button className="parent-primary" type="submit" disabled={busy}>
                {busy ? "Saving…" : "Save"}
              </button>
              {saved && <span className="parent-ok">Saved. Applies from the next conversation.</span>}
            </div>
          </>
        )}
        {error && <p className="parent-error">{error}</p>}
      </form>
    </section>
  );
}

function AlertsPanel({ api }: { api: Api }) {
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [error, setError] = useState<string | null>(null);

  const poll = useCallback(() => {
    api.newAlerts().then(
      (a) => {
        setAlerts(a);
        setError(null);
      },
      (e) => setError(errorText(e)),
    );
  }, [api]);

  useEffect(() => {
    poll();
    const id = setInterval(poll, ALERT_POLL_MS);
    return () => clearInterval(id);
  }, [poll]);

  const mark = async (id: number, status: "seen" | "dismissed") => {
    try {
      await api.setAlertStatus(id, status);
      setAlerts((prev) => prev.filter((a) => a.id !== id));
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <section className="parent-panel" aria-labelledby="alerts-head">
      <div className="parent-panel-head">
        <h2 id="alerts-head">Alerts</h2>
        <span className="parent-count">{alerts.length || ""}</span>
      </div>
      <div className="parent-panel-body">
        <p className="parent-hint">
          Alerts cover what your child says, whatever the rules below allow the agent to
          discuss: risky situations are always reported.
        </p>
        {alerts.length === 0 && !error && (
          <p className="parent-hint">Nothing new. This list checks again every few seconds.</p>
        )}
        <ul className="parent-alerts" aria-label="New alerts">
          {alerts.map((a) => (
            <li key={a.id} className="parent-alert" data-severity={a.severity}>
              <div className="parent-alert-top">
                <span className="parent-sev" data-severity={a.severity}>
                  {a.severity}
                </span>
                <span className="parent-cat">{a.category}</span>
                <time dateTime={a.createdAt}>{when(a.createdAt)}</time>
              </div>
              <blockquote>“{a.excerpt}”</blockquote>
              <p className="parent-reason">{a.reason}</p>
              <div className="parent-row">
                <button type="button" className="parent-secondary" onClick={() => mark(a.id, "seen")}>
                  Seen
                </button>
                <button
                  type="button"
                  className="parent-linkish"
                  onClick={() => mark(a.id, "dismissed")}
                >
                  Dismiss
                </button>
              </div>
            </li>
          ))}
        </ul>
        {error && <p className="parent-error">{error}</p>}
      </div>
    </section>
  );
}

function SessionsPanel({ api }: { api: Api }) {
  const [sessions, setSessions] = useState<SessionSummary[] | null>(null);
  const [open, setOpen] = useState<SessionDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.sessions().then(setSessions, (e) => setError(errorText(e)));
  }, [api]);

  const show = async (id: number) => {
    setError(null);
    try {
      setOpen(await api.session(id));
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <section className="parent-panel" aria-labelledby="sessions-head">
      <div className="parent-panel-head">
        <h2 id="sessions-head">Conversations</h2>
      </div>
      <div className="parent-panel-body parent-sessions">
        {sessions?.length === 0 && <p className="parent-hint">No conversations yet.</p>}
        {sessions && sessions.length > 0 && (
          <ul className="parent-session-list">
            {sessions.map((s) => (
              <li key={s.id}>
                <button
                  type="button"
                  className="parent-session"
                  aria-current={open?.session.id === s.id}
                  onClick={() => show(s.id)}
                >
                  <span>{when(s.startedAt)}</span>
                  <span className="parent-dim">
                    {s.messageCount} messages{s.endedAt ? "" : " · in progress"}
                  </span>
                  {s.alertCount > 0 && (
                    <span className="parent-flagcount">
                      {s.alertCount} alert{s.alertCount === 1 ? "" : "s"}
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}
        {open && <Transcript detail={open} />}
        {error && <p className="parent-error">{error}</p>}
      </div>
    </section>
  );
}

function Transcript({ detail }: { detail: SessionDetail }) {
  const byMessage = useMemo(() => {
    const m = new Map<number, Alert[]>();
    for (const a of detail.alerts) m.set(a.messageId, [...(m.get(a.messageId) ?? []), a]);
    return m;
  }, [detail]);

  return (
    <ol className="parent-transcript" aria-label={`Transcript from ${when(detail.session.startedAt)}`}>
      {detail.messages.map((msg) => {
        const flags = byMessage.get(msg.id);
        return (
          <li
            key={msg.id}
            className="parent-bubble"
            data-role={msg.role}
            data-flagged={flags ? "true" : undefined}
            data-severity={flags?.[0]?.severity}
          >
            <span className="parent-who">{msg.role === "child" ? "Child" : "Agent"}</span>
            <p>{msg.text}</p>
            {flags?.map((a) => (
              <p key={a.id} className="parent-flag">
                Flagged · {a.category}: {a.reason}
              </p>
            ))}
          </li>
        );
      })}
    </ol>
  );
}

function MemoryPanel({
  api,
  resetAt,
  onReset,
}: {
  api: Api;
  resetAt: string | null;
  onReset: (at: string) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reset = async () => {
    setBusy(true);
    setError(null);
    try {
      const { memoryResetAt } = await api.reset();
      onReset(memoryResetAt);
      setConfirming(false);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="parent-panel" aria-labelledby="memory-head">
      <div className="parent-panel-head">
        <h2 id="memory-head">Agent memory</h2>
      </div>
      <div className="parent-panel-body">
        <p className="parent-hint">
          The agent remembers earlier conversations. Resetting deletes them, with their alerts,
          and the agent starts fresh. The profile and the rules stay.
        </p>
        {resetAt && <p className="parent-dim">Memory reset at {when(resetAt)}</p>}
        {!confirming ? (
          <div className="parent-row">
            <button type="button" className="parent-secondary" onClick={() => setConfirming(true)}>
              Reset memory
            </button>
          </div>
        ) : (
          <div className="parent-confirm" role="group" aria-label="Confirm memory reset">
            <span>
              Every conversation and alert will be deleted, and the agent will forget them.
              Continue?
            </span>
            <button type="button" className="parent-danger" disabled={busy} onClick={reset}>
              {busy ? "Resetting…" : "Yes, reset"}
            </button>
            <button type="button" className="parent-linkish" onClick={() => setConfirming(false)}>
              Cancel
            </button>
          </div>
        )}
        {error && <p className="parent-error">{error}</p>}
      </div>
    </section>
  );
}
