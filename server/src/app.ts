import type { IncomingMessage, ServerResponse } from "node:http";
import type { Db } from "./db.ts";
import { buildRulesPrompt } from "./prompt.ts";
import * as repo from "./repo.ts";
import { TOPICS, TOPIC_KEYS, isTopic } from "./topics.ts";

export interface AppOptions {
  /** Origins allowed to call from a browser; "*" allows any. */
  allowedOrigins: string[];
  /** One line per conversation event, so a run can be followed from the terminal. */
  log?: (line: string) => void;
}

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const MAX_BODY = 64 * 1024;
const MAX_TEXT = 4000;

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, "body too large");
    chunks.push(chunk);
  }
  if (size === 0) return {};
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (body && typeof body === "object" && !Array.isArray(body)) return body;
  } catch {}
  throw new HttpError(400, "body must be a JSON object");
}

const topicList = () => TOPIC_KEYS.map((key) => ({ key, label: TOPICS[key].label }));

function idFrom(match: RegExpMatchArray): number {
  const id = Number(match[1]);
  if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(404, "not found");
  return id;
}

type Handler = (
  db: Db,
  req: IncomingMessage,
  m: RegExpMatchArray,
  url: URL,
  log: (line: string) => void,
) => Promise<unknown>;

const routes: [string, RegExp, Handler][] = [
  ["GET", /^\/api\/health$/, async () => ({ ok: true })],

  ["GET", /^\/api\/child$/, async (db) => repo.getChild(db)],

  ["PUT", /^\/api\/child$/, async (db, req) => {
    const body = await readJson(req);
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name || name.length > 60) throw new HttpError(400, "name must be 1 to 60 characters");
    const age = body.age ?? null;
    if (age !== null && !(typeof age === "number" && Number.isInteger(age) && age >= 1 && age <= 18)) {
      throw new HttpError(400, "age must be a whole number from 1 to 18");
    }
    const about = typeof body.about === "string" ? body.about.slice(0, MAX_TEXT) : "";
    return repo.saveChild(db, { name, age, about });
  }],

  ["GET", /^\/api\/rules$/, async (db) => ({ ...(await repo.getRules(db)), topics: topicList() })],

  ["PUT", /^\/api\/rules$/, async (db, req) => {
    const body = await readJson(req);
    const topics = body.blockedTopics;
    if (!Array.isArray(topics) || !topics.every(isTopic)) {
      throw new HttpError(400, `blockedTopics must be a list of: ${TOPIC_KEYS.join(", ")}`);
    }
    const customText = typeof body.customText === "string" ? body.customText.slice(0, MAX_TEXT) : "";
    const saved = await repo.saveRules(db, { blockedTopics: [...new Set(topics)], customText });
    return { ...saved, topics: topicList() };
  }],

  ["POST", /^\/api\/reset$/, async (db) => ({ memoryResetAt: await repo.resetMemory(db) })],

  // Called by the voice page when a conversation starts: the prompt is read now, so a rule
  // the parent changes applies from the next conversation on.
  ["POST", /^\/api\/sessions$/, async (db, req, _m, _url, log) => {
    const body = await readJson(req);
    const engine = body.engine === "deepgram" ? "deepgram" : "elevenlabs";
    const [child, rules, memory] = await Promise.all([repo.getChild(db), repo.getRules(db), repo.getMemory(db)]);
    const sessionId = await repo.startSession(db, engine);
    log(
      `session ${sessionId} started (${engine}); blocked: ${rules.blockedTopics.join(", ") || "none"}; ` +
        `custom rules: ${rules.customText ? "yes" : "no"}; memory lines: ${memory.length}`,
    );
    return { sessionId, prompt: buildRulesPrompt(child, rules, memory) };
  }],

  ["GET", /^\/api\/sessions$/, async (db) => ({ sessions: await repo.listSessions(db) })],

  ["GET", /^\/api\/sessions\/(\d+)$/, async (db, _req, m) => {
    const found = await repo.getSession(db, idFrom(m));
    if (!found) throw new HttpError(404, "session not found");
    return found;
  }],

  ["POST", /^\/api\/sessions\/(\d+)\/messages$/, async (db, req, m, _url, log) => {
    const id = idFrom(m);
    const body = await readJson(req);
    if (body.role !== "child" && body.role !== "agent") throw new HttpError(400, "role must be child or agent");
    if (typeof body.text !== "string" || !body.text.trim()) throw new HttpError(400, "text required");
    if (!(await repo.sessionExists(db, id))) throw new HttpError(404, "session not found");
    const text = body.text.trim().slice(0, MAX_TEXT);
    const messageId = await repo.addMessage(db, id, body.role, text);
    log(`session ${id} ${body.role}: ${JSON.stringify(text.slice(0, 120))}`);
    return { id: messageId };
  }],

  ["POST", /^\/api\/sessions\/(\d+)\/end$/, async (db, _req, m, _url, log) => {
    const id = idFrom(m);
    if (!(await repo.sessionExists(db, id))) throw new HttpError(404, "session not found");
    await repo.endSession(db, id);
    log(`session ${id} ended`);
    return { ok: true };
  }],

  ["GET", /^\/api\/alerts$/, async (db, _req, _m, url) => {
    const status = url.searchParams.get("status");
    if (status && !["new", "seen", "dismissed"].includes(status)) throw new HttpError(400, "bad status");
    return { alerts: await repo.listAlerts(db, (status ?? undefined) as repo.Alert["status"] | undefined) };
  }],

  ["PATCH", /^\/api\/alerts\/(\d+)$/, async (db, req, m) => {
    const body = await readJson(req);
    if (body.status !== "seen" && body.status !== "dismissed" && body.status !== "new") {
      throw new HttpError(400, "status must be new, seen or dismissed");
    }
    const alert = await repo.setAlertStatus(db, idFrom(m), body.status);
    if (!alert) throw new HttpError(404, "alert not found");
    return { alert };
  }],
];

export function createApp(db: Db, opts: AppOptions) {
  return async (req: IncomingMessage, res: ServerResponse) => {
    const origin = req.headers.origin;
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (origin && (opts.allowedOrigins.includes("*") || opts.allowedOrigins.includes(origin))) {
      headers["access-control-allow-origin"] = origin;
      headers["access-control-allow-methods"] = "GET, POST, PUT, PATCH, OPTIONS";
      headers["access-control-allow-headers"] = "content-type";
      headers["vary"] = "origin";
    }
    const send = (status: number, body: unknown) => {
      res.writeHead(status, headers);
      res.end(JSON.stringify(body));
    };

    if (req.method === "OPTIONS") {
      res.writeHead(204, headers);
      return res.end();
    }

    const url = new URL(req.url ?? "/", "http://localhost");
    let pathMatched = false;
    try {
      for (const [method, pattern, handler] of routes) {
        const m = url.pathname.match(pattern);
        if (!m) continue;
        pathMatched = true;
        if (method !== req.method) continue;
        return send(200, await handler(db, req, m, url, opts.log ?? (() => undefined)));
      }
      send(pathMatched ? 405 : 404, { error: pathMatched ? "method not allowed" : "not found" });
    } catch (e) {
      if (e instanceof HttpError) return send(e.status, { error: e.message });
      console.error(e);
      send(500, { error: "internal error" });
    }
  };
}
