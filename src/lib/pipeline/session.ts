import type { EventBus } from "../events";
import type { Transport } from "../transport";
import type { TurnMetrics } from "../types";

/** Which managed service runs the conversation. Chosen per key, in the admin page. */
export type Engine = "elevenlabs" | "deepgram";

export interface SessionDeps {
  bus: EventBus;
  transport: Transport;
  /** Called when a turn completes, with what each stage cost. */
  onTurn: (metrics: TurnMetrics) => void;
  /**
   * The conversation ended. `reason` says who ended it: the user pressed stop, the agent
   * decided it was done, or the connection failed.
   */
  onEnded: (reason: "user" | "agent" | "error", message?: string) => void;
  /** The parents' server, when the page has one: rules in, transcript out. */
  child?: ChildLink;
}

export interface ChildLink {
  /** Opens a session on the parents' server; resolves to the prompt section to append. */
  begin(engine: Engine): Promise<string>;
  /** Fire and forget: a lost line must not interrupt the conversation. */
  line(role: "child" | "agent", text: string): void;
  end(): void;
}

/** What the page drives, whichever engine is underneath. */
export interface VoiceSession {
  readonly isRunning: boolean;
  /** The spectrum of the audio playing right now, or null when nothing is. */
  mouthSpectrum(): Uint8Array | null;
  start(): Promise<void>;
  stop(): Promise<void>;
}
