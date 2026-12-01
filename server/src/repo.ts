import type { Db } from "./db.ts";
import type { MemoryLine, Rules } from "./prompt.ts";
import { isTopic } from "./topics.ts";

/** POC: one family. Everything the server does is on behalf of these two. */
export const CHILD_ID = 1;

/** How much of the past the agent is shown at session start. */
const MEMORY_LINES = 20;

export interface Child {
  id: number;
  name: string;
  age: number | null;
  about: string;
  memoryResetAt: string | null;
}

export interface Alert {
  id: number;
  sessionId: number;
  messageId: number;
  category: string;
  severity: "low" | "med" | "high";
  excerpt: string;
  reason: string;
  status: "new" | "seen" | "dismissed";
  createdAt: string;
}

const iso = (v: unknown): string | null => (v == null ? null : new Date(v as string).toISOString());

export async function getChild(db: Db): Promise<Child> {
  const { rows } = await db.query<{
    id: number;
    name: string;
    age: number | null;
    about: string;
    memory_reset_at: unknown;
  }>("SELECT id, name, age, about, memory_reset_at FROM children WHERE id = $1", [CHILD_ID]);
  const r = rows[0];
  return { id: r.id, name: r.name, age: r.age, about: r.about, memoryResetAt: iso(r.memory_reset_at) };
}

export async function saveChild(db: Db, p: { name: string; age: number | null; about: string }): Promise<Child> {
  await db.query("UPDATE children SET name = $2, age = $3, about = $4 WHERE id = $1", [
    CHILD_ID,
    p.name,
    p.age,
    p.about,
  ]);
  return getChild(db);
}

export async function getRules(db: Db): Promise<Rules> {
  const { rows } = await db.query<{ blocked_topics: string[]; custom_text: string }>(
    "SELECT blocked_topics, custom_text FROM rules WHERE child_id = $1",
    [CHILD_ID],
  );
  const r = rows[0] ?? { blocked_topics: [], custom_text: "" };
  // A topic dropped from the code may still sit in the row; it has no prompt to send.
  return { blockedTopics: r.blocked_topics.filter(isTopic), customText: r.custom_text };
}

export async function saveRules(db: Db, rules: Rules): Promise<Rules> {
  await db.query(
    `INSERT INTO rules (child_id, blocked_topics, custom_text, updated_at) VALUES ($1, $2, $3, now())
     ON CONFLICT (child_id) DO UPDATE SET blocked_topics = $2, custom_text = $3, updated_at = now()`,
    [CHILD_ID, rules.blockedTopics, rules.customText],
  );
  return getRules(db);
}

/** Lines from earlier sessions since the last reset, oldest first. */
export async function getMemory(db: Db): Promise<MemoryLine[]> {
  const { rows } = await db.query<MemoryLine>(
    `SELECT role, text FROM (
       SELECT m.id, m.role, m.text FROM messages m
       JOIN sessions s ON s.id = m.session_id
       JOIN children c ON c.id = s.child_id
       WHERE s.child_id = $1 AND (c.memory_reset_at IS NULL OR m.created_at > c.memory_reset_at)
       ORDER BY m.id DESC LIMIT $2
     ) recent ORDER BY id`,
    [CHILD_ID, MEMORY_LINES],
  );
  return rows;
}

/** Deletes the child's conversations, and with them their messages and alerts. */
export async function resetMemory(db: Db): Promise<string> {
  await db.query("DELETE FROM sessions WHERE child_id = $1", [CHILD_ID]);
  const { rows } = await db.query<{ memory_reset_at: unknown }>(
    "UPDATE children SET memory_reset_at = clock_timestamp() WHERE id = $1 RETURNING memory_reset_at",
    [CHILD_ID],
  );
  return iso(rows[0].memory_reset_at)!;
}

export async function startSession(db: Db, engine: string): Promise<number> {
  const { rows } = await db.query<{ id: number }>(
    "INSERT INTO sessions (child_id, engine) VALUES ($1, $2) RETURNING id",
    [CHILD_ID, engine],
  );
  return rows[0].id;
}

/** False when the session does not exist or is not this child's. */
export async function sessionExists(db: Db, id: number): Promise<boolean> {
  const { rows } = await db.query("SELECT 1 FROM sessions WHERE id = $1 AND child_id = $2", [id, CHILD_ID]);
  return rows.length > 0;
}

export async function addMessage(db: Db, sessionId: number, role: "child" | "agent", text: string): Promise<number> {
  // Agent lines are never analyzed, so they leave the queue on arrival.
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO messages (session_id, role, text, analyzed_at)
     VALUES ($1, $2, $3, CASE WHEN $2 = 'agent' THEN now() END) RETURNING id`,
    [sessionId, role, text],
  );
  return Number(rows[0].id);
}

export async function endSession(db: Db, id: number): Promise<void> {
  await db.query("UPDATE sessions SET ended_at = COALESCE(ended_at, now()) WHERE id = $1", [id]);
}

export async function listSessions(db: Db) {
  const { rows } = await db.query<{
    id: number; engine: string; started_at: unknown; ended_at: unknown; message_count: string; alert_count: string;
  }>(
    `SELECT s.id, s.engine, s.started_at, s.ended_at,
       (SELECT count(*) FROM messages m WHERE m.session_id = s.id) AS message_count,
       (SELECT count(*) FROM alerts a WHERE a.session_id = s.id) AS alert_count
     FROM sessions s WHERE s.child_id = $1 ORDER BY s.started_at DESC, s.id DESC`,
    [CHILD_ID],
  );
  return rows.map((r) => ({
    id: r.id,
    engine: r.engine,
    startedAt: iso(r.started_at),
    endedAt: iso(r.ended_at),
    messageCount: Number(r.message_count),
    alertCount: Number(r.alert_count),
  }));
}

export async function getSession(db: Db, id: number) {
  const s = await db.query<{ id: number; engine: string; started_at: unknown; ended_at: unknown }>(
    "SELECT id, engine, started_at, ended_at FROM sessions WHERE id = $1 AND child_id = $2",
    [id, CHILD_ID],
  );
  if (s.rows.length === 0) return null;
  const m = await db.query<{ id: string; role: "child" | "agent"; text: string; created_at: unknown }>(
    "SELECT id, role, text, created_at FROM messages WHERE session_id = $1 ORDER BY id",
    [id],
  );
  const a = await db.query<AlertRow>(`${ALERT_SELECT} WHERE session_id = $1 ORDER BY id`, [id]);
  const r = s.rows[0];
  return {
    session: { id: r.id, engine: r.engine, startedAt: iso(r.started_at), endedAt: iso(r.ended_at) },
    messages: m.rows.map((x) => ({ id: Number(x.id), role: x.role, text: x.text, createdAt: iso(x.created_at) })),
    alerts: a.rows.map(toAlert),
  };
}

interface AlertRow {
  id: number; session_id: number; message_id: string; category: string; severity: Alert["severity"];
  excerpt: string; reason: string; status: Alert["status"]; created_at: unknown;
}
const ALERT_SELECT =
  "SELECT id, session_id, message_id, category, severity, excerpt, reason, status, created_at FROM alerts";
const toAlert = (r: AlertRow): Alert => ({
  id: r.id,
  sessionId: r.session_id,
  messageId: Number(r.message_id),
  category: r.category,
  severity: r.severity,
  excerpt: r.excerpt,
  reason: r.reason,
  status: r.status,
  createdAt: iso(r.created_at)!,
});

export async function listAlerts(db: Db, status?: Alert["status"]): Promise<Alert[]> {
  const { rows } = status
    ? await db.query<AlertRow>(`${ALERT_SELECT} WHERE child_id = $1 AND status = $2 ORDER BY id DESC`, [CHILD_ID, status])
    : await db.query<AlertRow>(`${ALERT_SELECT} WHERE child_id = $1 ORDER BY id DESC`, [CHILD_ID]);
  return rows.map(toAlert);
}

export async function setAlertStatus(db: Db, id: number, status: Alert["status"]): Promise<Alert | null> {
  const { rows } = await db.query<AlertRow>(
    `UPDATE alerts SET status = $3 WHERE id = $1 AND child_id = $2
     RETURNING id, session_id, message_id, category, severity, excerpt, reason, status, created_at`,
    [id, CHILD_ID, status],
  );
  return rows[0] ? toAlert(rows[0]) : null;
}

export interface QueuedMessage {
  id: number;
  sessionId: number;
  text: string;
}

/**
 * Takes up to `limit` child messages off the analysis queue. Claiming and marking are one
 * statement, so two loops (or two processes) never analyze the same message.
 */
export async function claimForAnalysis(db: Db, limit: number): Promise<QueuedMessage[]> {
  const { rows } = await db.query<{ id: string; session_id: number; text: string }>(
    `UPDATE messages SET analyzed_at = now() WHERE id IN (
       SELECT id FROM messages WHERE analyzed_at IS NULL AND role = 'child'
       ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED
     ) RETURNING id, session_id, text`,
    [limit],
  );
  return rows.map((r) => ({ id: Number(r.id), sessionId: r.session_id, text: r.text }));
}

/** The child lines just before a message, so "yes" can be read as the answer it is. */
export async function contextBefore(db: Db, msg: QueuedMessage, lines = 6): Promise<MemoryLine[]> {
  const { rows } = await db.query<MemoryLine & { id: string }>(
    `SELECT id, role, text FROM messages WHERE session_id = $1 AND id < $2 ORDER BY id DESC LIMIT $3`,
    [msg.sessionId, msg.id, lines],
  );
  return rows.reverse().map(({ role, text }) => ({ role, text }));
}

export async function insertAlert(
  db: Db,
  msg: QueuedMessage,
  a: { category: string; severity: Alert["severity"]; reason: string },
): Promise<void> {
  await db.query(
    `INSERT INTO alerts (child_id, session_id, message_id, category, severity, excerpt, reason)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [CHILD_ID, msg.sessionId, msg.id, a.category, a.severity, msg.text.slice(0, 280), a.reason],
  );
}
