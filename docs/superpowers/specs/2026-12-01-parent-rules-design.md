# Parent rules POC — design

## Why

Children talk to the voice agent; parents need to set what it must not talk about,
see past conversations, and be alerted when a child says something worrying
("someone offered me a cigarette"). This is a POC: the smallest thing that shows the loop.

## Goals / non-goals

- Goals: rules (topic checkboxes + free text) applied to the agent's prompt; sessions and
  messages stored; reset of the agent's memory; background analysis that raises alerts;
  a `/parent` page.
- Non-goals: auth (parent id 1, child id 1, no tokens), rule snapshots per session,
  email/push, deploying the server.
- Anti-goal: the child's conversation getting slower because of storage or analysis.

## Approaches considered

- HTTP: `node:http` (picked: ~10 routes, one runtime dependency in total) vs Fastify/Express.
- Data: plain SQL + `.sql` migrations (picked) vs an ORM.
- Analysis: inline on each message (blocks the child) vs a queue in `messages.analyzed_at`
  drained by a loop in the same process (picked) vs a separate worker (overkill for a POC).
- Notification: alert feed on `/parent`, polled (picked) vs email/push (later).

## Decided

- `/server`: Node 24 (runs `.ts` directly), Postgres via `pg`, `docker-compose.yml` for the DB.
- Tests run against in-process Postgres (PGlite), so `npm test` needs no Docker.
- Tables: parents, children, rules, sessions, messages, alerts. Seed: parent 1, child 1.
- Reset moves `children.memory_reset_at`; history stays visible to the parent.
- The server returns the rules + memory section; the client appends it to `SYSTEM_PROMPT`.
- Analysis: keyword pre-check (instant, free) + LLM classification through the Worker's
  `/llm/v1/` proxy with the interview key.
- `/parent` is a second Vite entry (`parent/index.html`): Pages has no rewrites.

## Left to the builder

Topic wording, the classification prompt, polling intervals.
