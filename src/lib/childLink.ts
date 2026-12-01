import type { ChildLink, Engine } from "./pipeline/session";

/**
 * The voice page's side of the parents' server (`server/`). Without a URL there is no link
 * and the page behaves as it always has — the deployed demo has no such server.
 */
export function createChildLink(serverUrl: string, fetchImpl: typeof fetch = fetch): ChildLink | undefined {
  if (!serverUrl) return undefined;
  let sessionId: number | null = null;
  // One chain, so the server stores lines in the order they were said even when a request
  // is slow; each link swallows its own failure so the next one still goes.
  let queue: Promise<unknown> = Promise.resolve();

  const post = (path: string, body?: unknown) =>
    fetchImpl(`${serverUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  const enqueue = (path: string, body?: unknown) => {
    queue = queue.then(() => post(path, body)).catch(() => undefined);
  };

  return {
    async begin(engine: Engine) {
      const r = await post("/api/sessions", { engine });
      if (!r.ok) throw new Error(`parents' server answered ${r.status}`);
      const body = (await r.json()) as { sessionId: number; prompt: string };
      sessionId = body.sessionId;
      return body.prompt;
    },
    line(role, text) {
      if (sessionId === null) return;
      enqueue(`/api/sessions/${sessionId}/messages`, { role, text });
    },
    end() {
      if (sessionId === null) return;
      enqueue(`/api/sessions/${sessionId}/end`);
      sessionId = null;
    },
  };
}
