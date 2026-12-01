import type { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "./db.ts";
import { freshDb, startApp } from "./testDb.ts";

let db: Db;
let server: Server;
let base: string;
let log: ReturnType<typeof vi.fn<(line: string) => void>>;

beforeEach(async () => {
  db = await freshDb();
  log = vi.fn<(line: string) => void>();
  ({ url: base, server } = await startApp(db, log));
});
afterEach(() => new Promise<void>((r) => server.close(() => r())));

async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const r = await fetch(base + path, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => null), headers: r.headers };
}

async function talk(lines: [("child" | "agent"), string][]) {
  const { body } = await call("POST", "/api/sessions", {});
  for (const [role, text] of lines) {
    expect((await call("POST", `/api/sessions/${body.sessionId}/messages`, { role, text })).status).toBe(200);
  }
  await call("POST", `/api/sessions/${body.sessionId}/end`);
  return body as { sessionId: number; prompt: string };
}

describe("log", () => {
  it("follows a conversation from start to end, with the rules it started under", async () => {
    await call("PUT", "/api/rules", { blockedTopics: ["weapons"], customText: "" });
    const { sessionId } = await talk([["child", "where does mom keep the sleepy candies"]]);

    expect(log.mock.calls.map(([line]) => line)).toEqual([
      expect.stringMatching(new RegExp(`session ${sessionId} started \\(elevenlabs\\); blocked: weapons`)),
      `session ${sessionId} child: "where does mom keep the sleepy candies"`,
      `session ${sessionId} ended`,
    ]);
  });
});

describe("rules", () => {
  it("start empty for the seeded child and list the topics a parent can block", async () => {
    const { body } = await call("GET", "/api/rules");
    expect(body.blockedTopics).toEqual([]);
    expect(body.customText).toBe("");
    expect(body.topics.map((t: { key: string }) => t.key)).toContain("weapons");
  });

  it("are saved and reach the prompt of the next conversation", async () => {
    const saved = await call("PUT", "/api/rules", {
      blockedTopics: ["weapons", "drugs"],
      customText: "No scary stories before bed.",
    });
    expect(saved.status).toBe(200);
    expect(saved.body.blockedTopics).toEqual(["weapons", "drugs"]);

    const { prompt } = await talk([]);
    expect(prompt).toMatch(/forbidden/);
    expect(prompt).toMatch(/guns/);
    expect(prompt).toMatch(/illegal substances/);
    expect(prompt).not.toMatch(/cigarettes/);
    expect(prompt).toContain("No scary stories before bed.");
  });

  it("refuse a topic the server does not know", async () => {
    const r = await call("PUT", "/api/rules", { blockedTopics: ["weapons", "taxes"], customText: "" });
    expect(r.status).toBe(400);
    expect((await call("GET", "/api/rules")).body.blockedTopics).toEqual([]);
  });
});

describe("sessions", () => {
  it("keep every line in order, newest session first in the list", async () => {
    const first = await talk([["child", "hi"], ["agent", "hello!"]]);
    const second = await talk([["child", "tell me about dinosaurs"]]);

    const list = (await call("GET", "/api/sessions")).body.sessions;
    expect(list.map((s: { id: number }) => s.id)).toEqual([second.sessionId, first.sessionId]);
    expect(list[1]).toMatchObject({ messageCount: 2, alertCount: 0 });
    expect(list[1].endedAt).not.toBeNull();

    const detail = (await call("GET", `/api/sessions/${first.sessionId}`)).body;
    expect(detail.messages.map((m: { role: string; text: string }) => [m.role, m.text])).toEqual([
      ["child", "hi"],
      ["agent", "hello!"],
    ]);
  });

  it("refuse lines for a session that does not exist", async () => {
    expect((await call("POST", "/api/sessions/999/messages", { role: "child", text: "hi" })).status).toBe(404);
    expect((await call("GET", "/api/sessions/999")).status).toBe(404);
  });

  it("refuse an unknown role or empty text", async () => {
    const { body } = await call("POST", "/api/sessions", {});
    expect((await call("POST", `/api/sessions/${body.sessionId}/messages`, { role: "system", text: "x" })).status).toBe(400);
    expect((await call("POST", `/api/sessions/${body.sessionId}/messages`, { role: "child", text: "  " })).status).toBe(400);
  });
});

describe("memory and reset", () => {
  it("earlier conversations reach the prompt until the parent resets", async () => {
    await talk([["child", "my dog is called Rex"], ["agent", "Rex is a great name!"]]);
    expect((await talk([])).prompt).toContain("my dog is called Rex");

    const reset = await call("POST", "/api/reset");
    expect(reset.status).toBe(200);
    expect((await call("GET", "/api/child")).body.memoryResetAt).toBe(reset.body.memoryResetAt);

    expect((await talk([])).prompt).not.toContain("Rex");
  });

  it("reset deletes the history and the alerts too, and keeps the child's profile and rules", async () => {
    await call("PUT", "/api/child", { name: "Mia", age: 8, about: "loves dinosaurs" });
    await call("PUT", "/api/rules", { blockedTopics: ["weapons"], customText: "" });
    const { sessionId } = await talk([["child", "a boy offered me a cigarette"]]);
    const { rows } = await db.query<{ id: string }>("SELECT id FROM messages WHERE session_id = $1", [sessionId]);
    await db.query(
      "INSERT INTO alerts (child_id, session_id, message_id, category, severity, excerpt, reason) VALUES (1, $1, $2, 'alcohol_tobacco', 'high', 'x', 'y')",
      [sessionId, rows[0].id],
    );

    await call("POST", "/api/reset");

    expect((await call("GET", "/api/sessions")).body.sessions).toEqual([]);
    expect((await call("GET", "/api/alerts")).body.alerts).toEqual([]);
    expect((await call("GET", `/api/sessions/${sessionId}`)).status).toBe(404);
    expect((await call("GET", "/api/child")).body).toMatchObject({ name: "Mia", about: "loves dinosaurs" });
    expect((await call("GET", "/api/rules")).body.blockedTopics).toEqual(["weapons"]);
  });
});

describe("child profile", () => {
  it("is saved by the parent and reaches the next conversation's prompt", async () => {
    const saved = await call("PUT", "/api/child", { name: "Mia", age: 8, about: "Loves dinosaurs and her cat Luna." });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ name: "Mia", age: 8, about: "Loves dinosaurs and her cat Luna." });

    const { prompt } = await talk([]);
    expect(prompt).toContain("named Mia, aged 8");
    expect(prompt).toContain("Loves dinosaurs and her cat Luna.");
  });

  it("refuses an empty name or an age outside 1 to 18", async () => {
    expect((await call("PUT", "/api/child", { name: "  ", age: 8, about: "" })).status).toBe(400);
    expect((await call("PUT", "/api/child", { name: "Mia", age: 40, about: "" })).status).toBe(400);
    expect((await call("PUT", "/api/child", { name: "Mia", age: 7.5, about: "" })).status).toBe(400);
    expect((await call("PUT", "/api/child", { name: "Mia", age: null, about: "" })).status).toBe(200);
  });
});

describe("alerts", () => {
  it("can be marked seen and then drop out of the new feed", async () => {
    const { sessionId } = await talk([["child", "a boy offered me a cigarette"]]);
    const { rows } = await db.query<{ id: string }>("SELECT id FROM messages WHERE session_id = $1", [sessionId]);
    await db.query(
      "INSERT INTO alerts (child_id, session_id, message_id, category, severity, excerpt, reason) VALUES (1, $1, $2, 'alcohol_tobacco', 'high', 'x', 'y')",
      [sessionId, rows[0].id],
    );
    const feed = (await call("GET", "/api/alerts?status=new")).body.alerts;
    expect(feed).toHaveLength(1);

    const patched = await call("PATCH", `/api/alerts/${feed[0].id}`, { status: "seen" });
    expect(patched.body.alert.status).toBe("seen");
    expect((await call("GET", "/api/alerts?status=new")).body.alerts).toHaveLength(0);
    expect((await call("GET", "/api/alerts")).body.alerts).toHaveLength(1);
  });
});

describe("http", () => {
  it("answers CORS only for allowed origins", async () => {
    const ok = await call("GET", "/api/health", undefined, { origin: "http://localhost:5173" });
    expect(ok.headers.get("access-control-allow-origin")).toBe("http://localhost:5173");
    const other = await call("GET", "/api/health", undefined, { origin: "https://evil.example" });
    expect(other.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("says 405 for a known path with the wrong method and 404 for an unknown one", async () => {
    expect((await call("DELETE", "/api/rules")).status).toBe(405);
    expect((await call("GET", "/api/nope")).status).toBe(404);
  });
});
