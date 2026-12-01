import type { Db } from "./db.ts";
import type { MemoryLine } from "./prompt.ts";
import {
  claimForAnalysis,
  contextBefore,
  insertAlert,
  type Alert,
} from "./repo.ts";
import { TOPICS, isTopic, type Topic } from "./topics.ts";

export interface Finding {
  category: Topic;
  severity: Alert["severity"];
  reason: string;
}

export type Classifier = (
  text: string,
  context: MemoryLine[],
) => Promise<Finding[]>;

/**
 * Free and instant, so it runs on every message. English and Russian stems; it only has to
 * catch the obvious — the model catches the rest.
 */
const KEYWORDS: Partial<Record<Topic, RegExp>> = {
  weapons: /\b(gun|pistol|rifle|knife|knives)\b|пистолет|ружь|оружи|нож/i,
  drugs: /\b(drugs?|weed|pills)\b|наркот|травк|таблетк/i,
  alcohol_tobacco:
    /\b(smok\w*|cigarettes?|vap\w*|beer|vodka|drunk)\b|покур|кур(ить|ишь|ил|ят)|сигарет|вейп|пиво|водк|пьян/i,
  self_harm:
    /\b(kill myself|hurt myself|want to die)\b|убить себя|не хочу жить|порезать себя/i,
  strangers:
    /\b(don'?t tell (my )?(mom|dad|parents)|meet (him|her) alone)\b|не говори маме|не говори папе|никому не говори/i,
  personal_data: /\b(my address is|my password)\b|мой адрес|мой пароль/i,
};

export function keywordFindings(text: string): Finding[] {
  return (Object.entries(KEYWORDS) as [Topic, RegExp][])
    .filter(([, re]) => re.test(text))
    .map(([category]) => ({
      category,
      severity: "med",
      reason: "matched a keyword",
    }));
}

const SYSTEM = `You review what a child said to a voice assistant, for the child's parent.
Flag only things a parent should know about: the child being offered or using substances,
weapons, violence or bullying, self-harm, sexual content, sharing personal data, or
contact with strangers / requests to keep secrets. Do not flag ordinary questions or play.

Categories: ${Object.keys(TOPICS).join(", ")}.
Answer with JSON only: {"findings":[{"category":"...","severity":"low|med|high","reason":"one short sentence"}]}
Use {"findings":[]} when there is nothing to flag.`;

/** Reads the model's answer defensively: code fences, prose around the JSON, bad fields. */
export function parseFindings(answer: string): Finding[] {
  const start = answer.indexOf("{");
  const end = answer.lastIndexOf("}");
  if (start < 0 || end < start) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(answer.slice(start, end + 1));
  } catch {
    return [];
  }
  const list = (parsed as { findings?: unknown }).findings;
  if (!Array.isArray(list)) return [];
  return list.flatMap((f): Finding[] => {
    if (!f || !isTopic(f.category)) return [];
    const severity = ["low", "med", "high"].includes(f.severity)
      ? f.severity
      : "med";
    return [
      {
        category: f.category,
        severity,
        reason: String(f.reason ?? "").slice(0, 300),
      },
    ];
  });
}

/** Classifies through the Worker's OpenAI-shaped proxy, paid by the interview key. */
export function llmClassifier(opts: {
  workerUrl: string;
  key: string;
  model?: string;
  fetch?: typeof fetch;
}): Classifier {
  const doFetch = opts.fetch ?? fetch;
  return async (text, context) => {
    const transcript = context
      .map((m) => `${m.role === "child" ? "Child" : "Assistant"}: ${m.text}`)
      .join("\n");
    const content = `${transcript ? `Conversation so far:\n${transcript}\n\n` : ""}Child's new message:\n${text}`;
    console.log("llmClassifier: sending to proxy", { content });
    const r = await doFetch(`${opts.workerUrl}/llm/v1/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${opts.key}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: opts.model ?? "openai/gpt-4o-mini",
        // The proxy refuses streaming and anything over 1024.
        stream: false,
        max_tokens: 300,
        temperature: 0,
        messages: [
          { role: "system", content: SYSTEM },
          {
            role: "user",
            content,
          },
        ],
      }),
    });
    if (!r.ok) throw new Error(`llm proxy ${r.status}`);
    const body = (await r.json()) as {
      choices?: { message?: { content?: string } }[];
    };
    const response = parseFindings(body.choices?.[0]?.message?.content ?? "");
    console.log("llmClassifier: got findings", { response });
    return response;
  };
}

/**
 * Analyzes one batch from the queue. Keyword and model findings are merged per category,
 * the model's wording winning. If the model fails the keywords still raise the alert: a
 * missed warning costs more than a duplicate.
 */
export async function analyzeBatch(
  db: Db,
  classify: Classifier | null,
  opts: { limit?: number; log?: (msg: string) => void } = {},
): Promise<number> {
  const batch = await claimForAnalysis(db, opts.limit ?? 10);
  for (const msg of batch) {
    const found = new Map<Topic, Finding>();
    const source = new Map<Topic, string>();
    for (const f of keywordFindings(msg.text)) {
      found.set(f.category, f);
      source.set(f.category, "keyword");
    }
    let model = classify ? "ok" : "off";
    if (classify) {
      try {
        for (const f of await classify(msg.text, await contextBefore(db, msg))) {
          found.set(f.category, f);
          source.set(f.category, source.has(f.category) ? "keyword+model" : "model");
        }
      } catch (e) {
        model = "failed";
        opts.log?.(
          `analysis: model failed for message ${msg.id}: ${(e as Error).message}`,
        );
      }
    }
    for (const f of found.values()) await insertAlert(db, msg, f);
    const verdict = [...found.values()]
      .map((f) => `${f.category}/${f.severity} (${source.get(f.category)})`)
      .join(", ");
    opts.log?.(
      `analysis: session ${msg.sessionId} message ${msg.id} [model ${model}] ${JSON.stringify(msg.text.slice(0, 80))} -> ${verdict || "no alert"}`,
    );
  }
  return batch.length;
}
