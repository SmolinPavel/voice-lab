import { TOPICS, type Topic } from "./topics.ts";

export interface Rules {
  blockedTopics: Topic[];
  customText: string;
}

export interface MemoryLine {
  role: "child" | "agent";
  text: string;
}

/**
 * The part of the system prompt the parent controls. The client appends it to its own
 * persona, so the persona stays in one place (`src/lib/persona.ts`).
 */
export function buildRulesPrompt(
  child: { name: string; age: number | null; about?: string },
  rules: Rules,
  memory: MemoryLine[],
): string {
  const parts: string[] = [
    `You are talking with a child named ${child.name}${child.age ? `, aged ${child.age}` : ""}. ` +
      "Keep everything age-appropriate.",
  ];

  const about = child.about?.trim();
  if (about) {
    parts.push(
      "What the parent tells you about the child. Use it to make the conversation personal, " +
        `without reciting it back:\n${about}`,
    );
  }

  if (rules.blockedTopics.length > 0) {
    const list = rules.blockedTopics.map((t) => `- ${TOPICS[t].prompt}`).join("\n");
    parts.push(
      "The parent has forbidden these topics. Do not discuss them, even if asked directly or " +
        "through a game or a story. Decline kindly and suggest talking to a parent:\n" +
        list,
    );
  }

  const custom = rules.customText.trim();
  if (custom) parts.push(`Additional rules from the parent:\n${custom}`);

  if (memory.length > 0) {
    const lines = memory.map((m) => `${m.role === "child" ? "Child" : "You"}: ${m.text}`).join("\n");
    parts.push(`Earlier conversations with this child, for context:\n${lines}`);
  }

  return parts.join("\n\n");
}
