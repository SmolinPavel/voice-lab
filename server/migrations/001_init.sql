CREATE TABLE parents (
  id         serial PRIMARY KEY,
  email      text UNIQUE NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE children (
  id              serial PRIMARY KEY,
  parent_id       int NOT NULL REFERENCES parents(id) ON DELETE CASCADE,
  name            text NOT NULL,
  age             int,
  -- Messages before this moment are no longer fed back to the agent as memory.
  memory_reset_at timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE rules (
  child_id       int PRIMARY KEY REFERENCES children(id) ON DELETE CASCADE,
  blocked_topics text[] NOT NULL DEFAULT '{}',
  custom_text    text NOT NULL DEFAULT '',
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  id         serial PRIMARY KEY,
  child_id   int NOT NULL REFERENCES children(id) ON DELETE CASCADE,
  engine     text NOT NULL DEFAULT 'elevenlabs',
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at   timestamptz
);
CREATE INDEX sessions_child ON sessions (child_id, started_at DESC);

CREATE TABLE messages (
  id          bigserial PRIMARY KEY,
  session_id  int NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  role        text NOT NULL CHECK (role IN ('child', 'agent')),
  text        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  -- NULL = still in the analysis queue; only child messages are queued.
  analyzed_at timestamptz
);
CREATE INDEX messages_session ON messages (session_id, id);
CREATE INDEX messages_queue ON messages (id) WHERE analyzed_at IS NULL AND role = 'child';

CREATE TABLE alerts (
  id         serial PRIMARY KEY,
  child_id   int NOT NULL REFERENCES children(id) ON DELETE CASCADE,
  session_id int NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  message_id bigint NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  category   text NOT NULL,
  severity   text NOT NULL CHECK (severity IN ('low', 'med', 'high')),
  excerpt    text NOT NULL,
  reason     text NOT NULL,
  status     text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'seen', 'dismissed')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX alerts_child_status ON alerts (child_id, status, created_at DESC);

-- POC: one family, ids hardcoded on both sides.
INSERT INTO parents (id, email) VALUES (1, 'parent@example.com');
INSERT INTO children (id, parent_id, name, age) VALUES (1, 1, 'Child', 9);
INSERT INTO rules (child_id) VALUES (1);
SELECT setval('parents_id_seq', 1), setval('children_id_seq', 1);
