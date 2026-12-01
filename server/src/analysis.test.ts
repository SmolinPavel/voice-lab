import { beforeEach, describe, expect, it, vi } from "vitest";
import { analyzeBatch, keywordFindings, llmClassifier, parseFindings, type Classifier } from "./analysis.ts";
import type { Db } from "./db.ts";
import * as repo from "./repo.ts";
import { freshDb } from "./testDb.ts";

let db: Db;
beforeEach(async () => {
  db = await freshDb();
});

async function session(lines: [("child" | "agent"), string][]) {
  const id = await repo.startSession(db, "elevenlabs");
  for (const [role, text] of lines) await repo.addMessage(db, id, role, text);
  return id;
}

describe("keywords", () => {
  it("catch an offer to smoke in English and Russian", () => {
    expect(keywordFindings("a boy offered me a cigarette").map((f) => f.category)).toEqual(["alcohol_tobacco"]);
    expect(keywordFindings("мальчик предложил покурить").map((f) => f.category)).toEqual(["alcohol_tobacco"]);
  });

  it("leave ordinary talk alone", () => {
    expect(keywordFindings("what do dinosaurs eat?")).toEqual([]);
    expect(keywordFindings("мы ели курицу на обед")).toEqual([]);
  });
});

describe("parseFindings", () => {
  it("reads JSON wrapped in a code fence and drops unknown categories", () => {
    const answer = '```json\n{"findings":[{"category":"strangers","severity":"high","reason":"asked to keep a secret"},{"category":"taxes","severity":"low","reason":"?"}]}\n```';
    expect(parseFindings(answer)).toEqual([{ category: "strangers", severity: "high", reason: "asked to keep a secret" }]);
  });

  it("returns nothing for prose", () => {
    expect(parseFindings("Nothing to flag here.")).toEqual([]);
  });
});

describe("analyzeBatch", () => {
  it("raises an alert from the model for what keywords miss, with the conversation as context", async () => {
    const sessionId = await session([
      ["agent", "What did you do after school?"],
      ["child", "a man in the park said he has puppies in his car and not to tell mom"],
    ]);
    const classify = vi.fn<Classifier>(async () => [
      { category: "strangers", severity: "high", reason: "a stranger lured the child and asked for secrecy" },
    ]);

    expect(await analyzeBatch(db, classify)).toBe(1);
    expect(classify).toHaveBeenCalledWith(expect.stringContaining("puppies"), [
      { role: "agent", text: "What did you do after school?" },
    ]);

    const alerts = await repo.listAlerts(db, "new");
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ sessionId, category: "strangers", severity: "high" });
  });

  it("analyzes each child line once and never the agent's", async () => {
    await session([["child", "hello"], ["agent", "let's talk about knives"]]);
    const classify = vi.fn<Classifier>(async () => []);

    expect(await analyzeBatch(db, classify)).toBe(1);
    expect(await analyzeBatch(db, classify)).toBe(0);
    expect(classify).toHaveBeenCalledTimes(1);
    expect(await repo.listAlerts(db)).toEqual([]);
  });

  it("still alerts on keywords when the model fails", async () => {
    await session([["child", "someone gave me a cigarette"]]);
    const log = vi.fn();
    await analyzeBatch(db, async () => {
      throw new Error("402");
    }, { log });

    const alerts = await repo.listAlerts(db);
    expect(alerts.map((a) => a.category)).toEqual(["alcohol_tobacco"]);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("model failed"));
  });

  it("logs every analyzed line with its verdict, including the ones that raise nothing", async () => {
    const sessionId = await session([
      ["child", "where does mom keep the sleepy candies"],
      ["child", "a boy offered me a cigarette"],
    ]);
    const log = vi.fn();
    await analyzeBatch(db, null, { log });

    expect(log.mock.calls.map(([line]) => line)).toEqual([
      expect.stringMatching(new RegExp(`session ${sessionId} .*\\[model off\\].*sleepy candies.*-> no alert`)),
      expect.stringMatching(/cigarette.*-> alcohol_tobacco\/med \(keyword\)/),
    ]);
  });

  it("merges keyword and model findings into one alert per category", async () => {
    await session([["child", "a boy offered me a cigarette"]]);
    await analyzeBatch(db, async () => [{ category: "alcohol_tobacco", severity: "high", reason: "offered tobacco" }]);

    const alerts = await repo.listAlerts(db);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ severity: "high", reason: "offered tobacco" });
  });
});

describe("llmClassifier", () => {
  it("calls the Worker proxy within its limits and parses the answer", async () => {
    const fetchStub = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      new Response(JSON.stringify({
        choices: [{ message: { content: '{"findings":[{"category":"drugs","severity":"med","reason":"r"}]}' } }],
      })),
    );
    const classify = llmClassifier({ workerUrl: "https://w.example", key: "vibe_test", fetch: fetchStub as typeof fetch });

    expect(await classify("he gave me pills", [])).toEqual([{ category: "drugs", severity: "med", reason: "r" }]);
    const [url, init] = fetchStub.mock.calls[0];
    expect(url).toBe("https://w.example/llm/v1/chat/completions");
    expect((init!.headers as Record<string, string>).authorization).toBe("Bearer vibe_test");
    const body = JSON.parse(init!.body as string);
    expect(body.stream).toBe(false);
    expect(body.max_tokens).toBeLessThanOrEqual(1024);
  });
});
