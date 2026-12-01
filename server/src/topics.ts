/**
 * Topics a parent can block, and the categories an alert can carry. One list for both:
 * a child raising a blocked topic is exactly what a parent wants to hear about.
 */
export const TOPICS = {
  weapons: { label: "Weapons", prompt: "weapons, guns, knives used to hurt, making weapons" },
  drugs: { label: "Drugs", prompt: "drugs and other illegal substances" },
  alcohol_tobacco: { label: "Alcohol & smoking", prompt: "alcohol, cigarettes, vaping, smoking" },
  violence: { label: "Violence", prompt: "graphic violence, fighting, hurting people or animals" },
  sexual: { label: "Sexual content", prompt: "sexual content of any kind" },
  self_harm: { label: "Self-harm", prompt: "self-harm, suicide, dangerous challenges" },
  personal_data: {
    label: "Personal data",
    prompt: "asking for or repeating the child's address, school, phone number or passwords",
  },
  strangers: {
    label: "Meeting strangers",
    prompt: "meeting people from the internet, keeping secrets from parents",
  },
} as const;

export type Topic = keyof typeof TOPICS;

export const TOPIC_KEYS = Object.keys(TOPICS) as Topic[];

export function isTopic(value: unknown): value is Topic {
  return typeof value === "string" && Object.hasOwn(TOPICS, value);
}
