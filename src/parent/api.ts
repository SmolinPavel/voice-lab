export type Severity = "low" | "med" | "high";
export type AlertStatus = "new" | "seen" | "dismissed";

export interface Child {
  id: number;
  name: string;
  age: number | null;
  about: string;
  memoryResetAt: string | null;
}

export interface Topic {
  key: string;
  label: string;
}

export interface Rules {
  blockedTopics: string[];
  customText: string;
  topics: Topic[];
}

export interface SessionSummary {
  id: number;
  engine: string;
  startedAt: string;
  endedAt: string | null;
  messageCount: number;
  alertCount: number;
}

export interface Message {
  id: number;
  role: "child" | "agent";
  text: string;
  createdAt: string;
}

export interface Alert {
  id: number;
  sessionId: number;
  messageId: number;
  category: string;
  severity: Severity;
  excerpt: string;
  reason: string;
  status: AlertStatus;
  createdAt: string;
}

export interface SessionDetail {
  session: { id: number; engine: string; startedAt: string; endedAt: string | null };
  messages: Message[];
  alerts: Alert[];
}

export const SERVER_URL: string = import.meta.env.VITE_SERVER_URL ?? "http://localhost:8788";

/** The server answers errors as `{error}`; that text is what the parent should read. */
async function call<T>(base: string, path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${base}${path}`, {
    ...init,
    headers: init?.body ? { "content-type": "application/json" } : undefined,
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.error ?? `Request failed (${res.status})`);
  return body as T;
}

export function createParentApi(base: string = SERVER_URL) {
  const json = (method: string, body: unknown): RequestInit => ({
    method,
    body: JSON.stringify(body),
  });
  return {
    child: () => call<Child>(base, "/api/child"),
    saveChild: (p: { name: string; age: number | null; about: string }) =>
      call<Child>(base, "/api/child", json("PUT", p)),
    rules: () => call<Rules>(base, "/api/rules"),
    saveRules: (blockedTopics: string[], customText: string) =>
      call<Rules>(base, "/api/rules", json("PUT", { blockedTopics, customText })),
    sessions: () =>
      call<{ sessions: SessionSummary[] }>(base, "/api/sessions").then((r) => r.sessions),
    session: (id: number) => call<SessionDetail>(base, `/api/sessions/${id}`),
    newAlerts: () =>
      call<{ alerts: Alert[] }>(base, "/api/alerts?status=new").then((r) => r.alerts),
    setAlertStatus: (id: number, status: "seen" | "dismissed") =>
      call<{ alert: Alert }>(base, `/api/alerts/${id}`, json("PATCH", { status })).then(
        (r) => r.alert,
      ),
    reset: () => call<{ memoryResetAt: string }>(base, "/api/reset", { method: "POST" }),
  };
}

export type ParentApi = ReturnType<typeof createParentApi>;
