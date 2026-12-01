import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createParentApi, type Alert } from "./api";
import { ALERT_POLL_MS, ParentPage } from "./ParentPage";

const BASE = "http://server.test";

const alert = (over: Partial<Alert> = {}): Alert => ({
  id: 7,
  sessionId: 3,
  messageId: 31,
  category: "substances",
  severity: "high",
  excerpt: "a big boy offered me a cigarette",
  reason: "An older child offered tobacco.",
  status: "new",
  createdAt: "2026-11-30T16:05:00.000Z",
  ...over,
});

interface Call {
  method: string;
  path: string;
  body: unknown;
}

/** A fake server holding just enough state for the page; every request is recorded. */
function fakeServer() {
  const state = {
    rules: { blockedTopics: ["violence"], customText: "No scary stories." },
    alerts: [alert()],
    resetAt: null as string | null,
    rejectRules: false,
  };
  const calls: Call[] = [];
  const reply = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const topics = [
    { key: "violence", label: "Violence" },
    { key: "politics", label: "Politics" },
    { key: "dating", label: "Dating" },
  ];

  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const path = url.pathname + url.search;
    calls.push({ method, path, body });

    if (path === "/api/child")
      return reply({ id: 1, name: "Mia", age: 8, memoryResetAt: state.resetAt });
    if (path === "/api/rules" && method === "GET") return reply({ ...state.rules, topics });
    if (path === "/api/rules" && method === "PUT") {
      if (state.rejectRules) return reply({ error: "unknown topic: gambling" }, 400);
      state.rules = body;
      return reply({ ...state.rules, topics });
    }
    if (path === "/api/sessions")
      return reply({
        sessions: [
          {
            id: 3,
            engine: "elevenlabs",
            startedAt: "2026-11-30T16:00:00.000Z",
            endedAt: "2026-11-30T16:10:00.000Z",
            messageCount: 2,
            alertCount: 1,
          },
        ],
      });
    if (path === "/api/sessions/3")
      return reply({
        session: { id: 3, engine: "elevenlabs", startedAt: "2026-11-30T16:00:00.000Z", endedAt: null },
        messages: [
          { id: 30, role: "agent", text: "How was the park?", createdAt: "2026-11-30T16:04:00.000Z" },
          { id: 31, role: "child", text: alert().excerpt, createdAt: "2026-11-30T16:05:00.000Z" },
        ],
        alerts: [alert({ status: "seen" })],
      });
    if (path === "/api/alerts?status=new") return reply({ alerts: state.alerts });
    const patch = path.match(/^\/api\/alerts\/(\d+)$/);
    if (patch && method === "PATCH") {
      const id = Number(patch[1]);
      const found = state.alerts.find((a) => a.id === id)!;
      state.alerts = state.alerts.filter((a) => a.id !== id);
      return reply({ alert: { ...found, status: body.status } });
    }
    if (path === "/api/reset" && method === "POST") {
      state.resetAt = "2026-12-01T09:30:00.000Z";
      return reply({ memoryResetAt: state.resetAt });
    }
    return reply({ error: "not found" }, 404);
  });

  return { state, calls };
}

const renderPage = () => render(<ParentPage api={createParentApi(BASE)} />);

beforeEach(() => vi.restoreAllMocks());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("parent page", () => {
  it("loads the rules and saves exactly the checked topics and the text", async () => {
    const { calls } = fakeServer();
    renderPage();

    const violence = (await screen.findByLabelText("Violence")) as HTMLInputElement;
    expect(violence.checked).toBe(true);
    expect((screen.getByLabelText("Anything else") as HTMLTextAreaElement).value).toBe(
      "No scary stories.",
    );

    fireEvent.click(violence);
    fireEvent.click(screen.getByLabelText("Dating"));
    fireEvent.change(screen.getByLabelText("Anything else"), {
      target: { value: "Don't mention the dog." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await screen.findByText(/saved/i);
    const put = calls.find((c) => c.method === "PUT" && c.path === "/api/rules");
    expect(put?.body).toEqual({ blockedTopics: ["dating"], customText: "Don't mention the dog." });
  });

  it("shows the server's reason when it refuses the rules", async () => {
    const { state } = fakeServer();
    state.rejectRules = true;
    renderPage();

    fireEvent.click(await screen.findByLabelText("Politics"));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByText("unknown topic: gambling")).toBeTruthy();
    expect(screen.queryByText(/saved\./i)).toBeNull();
  });

  it("opens a conversation and marks the message an alert was raised on", async () => {
    fakeServer();
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: /1 alert/ }));

    const transcript = await screen.findByRole("list", { name: /transcript/i });
    const flagged = within(transcript).getByText(alert().excerpt).closest("li")!;
    const clean = within(transcript).getByText("How was the park?").closest("li")!;

    expect(flagged.getAttribute("data-flagged")).toBe("true");
    expect(flagged.getAttribute("data-role")).toBe("child");
    expect(within(flagged).getByText(/flagged · substances/i)).toBeTruthy();
    expect(clean.getAttribute("data-flagged")).toBeNull();
    expect(within(clean).queryByText(/flagged/i)).toBeNull();
  });

  it("dismissing an alert tells the server and takes it off the feed", async () => {
    const { calls } = fakeServer();
    renderPage();

    const feed = await screen.findByRole("list", { name: "New alerts" });
    const item = (await within(feed).findByText(/cigarette/)).closest("li")!;
    expect(within(item).getByText("high")).toBeTruthy();
    expect(within(item).getByText("An older child offered tobacco.")).toBeTruthy();

    fireEvent.click(within(item).getByRole("button", { name: "Dismiss" }));

    await waitFor(() => expect(within(feed).queryByText(/cigarette/)).toBeNull());
    expect(calls).toContainEqual({
      method: "PATCH",
      path: "/api/alerts/7",
      body: { status: "dismissed" },
    });
  });

  it("picks up alerts raised after the page opened", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { state } = fakeServer();
    state.alerts = [];
    renderPage();

    await screen.findByText(/nothing new/i);
    state.alerts = [alert({ id: 8, excerpt: "a stranger asked where I live" })];
    await act(() => vi.advanceTimersByTimeAsync(ALERT_POLL_MS));

    expect(await screen.findByText(/a stranger asked where I live/)).toBeTruthy();
  });

  it("resets memory only after the in-page confirm, then shows when", async () => {
    const { calls } = fakeServer();
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: "Reset memory" }));
    expect(calls.some((c) => c.path === "/api/reset")).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Yes, reset" }));

    const expected = new Date("2026-12-01T09:30:00.000Z").toLocaleString(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    });
    expect(await screen.findByText(`Memory reset at ${expected}`)).toBeTruthy();
    expect(calls.filter((c) => c.path === "/api/reset")).toHaveLength(1);
  });

  it("cancelling the confirm does not reset", async () => {
    const { calls } = fakeServer();
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: "Reset memory" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.getByRole("button", { name: "Reset memory" })).toBeTruthy();
    expect(calls.some((c) => c.path === "/api/reset")).toBe(false);
  });
});
