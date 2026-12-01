import { expect, test, vi } from "vitest";
import { createChildLink } from "./childLink";

/** A parents' server that answers like the real one and remembers every request. */
function fakeServer(opts: { down?: boolean; slowFirstLine?: boolean } = {}) {
  const requests: { path: string; body: unknown }[] = [];
  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const path = String(url).replace("http://parents.test", "");
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (opts.down) throw new TypeError("Failed to fetch");
    if (opts.slowFirstLine && path.endsWith("/messages") && !requests.some((r) => r.path.endsWith("/messages"))) {
      await new Promise((r) => setTimeout(r, 20));
    }
    requests.push({ path, body });
    if (path === "/api/sessions") return Response.json({ sessionId: 7, prompt: "Do not discuss weapons." });
    return Response.json({ ok: true });
  });
  return { fetchImpl: fetchImpl as unknown as typeof fetch, requests };
}

test("no server configured means no link: the demo runs as before", () => {
  expect(createChildLink("")).toBeUndefined();
});

test("begin opens a session for the engine and hands back the parent's prompt", async () => {
  const { fetchImpl, requests } = fakeServer();
  const link = createChildLink("http://parents.test", fetchImpl)!;

  expect(await link.begin("deepgram")).toBe("Do not discuss weapons.");
  expect(requests).toEqual([{ path: "/api/sessions", body: { engine: "deepgram" } }]);
});

test("begin fails when the server is down, so the conversation does not start", async () => {
  const link = createChildLink("http://parents.test", fakeServer({ down: true }).fetchImpl)!;
  await expect(link.begin("elevenlabs")).rejects.toThrow();
});

test("lines and the end arrive in the order they were said, even when a request is slow", async () => {
  const { fetchImpl, requests } = fakeServer({ slowFirstLine: true });
  const link = createChildLink("http://parents.test", fetchImpl)!;
  await link.begin("elevenlabs");

  link.line("child", "hi");
  link.line("agent", "hello!");
  link.end();
  await vi.waitFor(() => expect(requests).toHaveLength(4));

  expect(requests.slice(1)).toEqual([
    { path: "/api/sessions/7/messages", body: { role: "child", text: "hi" } },
    { path: "/api/sessions/7/messages", body: { role: "agent", text: "hello!" } },
    { path: "/api/sessions/7/end", body: undefined },
  ]);
});

test("a failed line does not throw into the conversation", async () => {
  const server = fakeServer();
  const link = createChildLink("http://parents.test", server.fetchImpl)!;
  await link.begin("elevenlabs");
  (server.fetchImpl as unknown as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new TypeError("offline"));

  expect(() => link.line("child", "hi")).not.toThrow();
  link.line("child", "still here");
  await vi.waitFor(() => expect(server.requests.map((r) => r.body)).toContainEqual({ role: "child", text: "still here" }));
});
