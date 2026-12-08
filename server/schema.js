// Postgres tables, created on first use. Every name starts with a prefix (default "ask_") so the
// feature can live in any database next to other tables.
export const schema = (p) => `
CREATE TABLE IF NOT EXISTS ${p}sessions (
  id SERIAL PRIMARY KEY,
  owner TEXT NOT NULL,
  day DATE NOT NULL,
  title TEXT,
  title_set BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (owner, day)
);
CREATE TABLE IF NOT EXISTS ${p}doubts (
  id SERIAL PRIMARY KEY,
  owner TEXT NOT NULL,
  session_id INT REFERENCES ${p}sessions (id) ON DELETE CASCADE,
  parent_id INT REFERENCES ${p}doubts (id) ON DELETE CASCADE,
  kind TEXT NOT NULL,            -- note | branch | followup | chat
  source TEXT,                   -- the text a "note" doubt was marked on (its id in the host app)
  anchor JSONB,                  -- { start, end, quote, prefix, suffix } for note and branch doubts
  stroke JSONB,                  -- the drawn circle, scaled 0–1 to the marked words' box
  gesture TEXT,                  -- circle | underline | highlight
  intent TEXT NOT NULL,
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ${p}doubts_owner_source ON ${p}doubts (owner, source);
CREATE INDEX IF NOT EXISTS ${p}doubts_parent ON ${p}doubts (parent_id);
CREATE TABLE IF NOT EXISTS ${p}events (
  id SERIAL PRIMARY KEY,
  owner TEXT NOT NULL,
  session_id INT NOT NULL REFERENCES ${p}sessions (id) ON DELETE CASCADE,
  kind TEXT NOT NULL,            -- opened | done
  source TEXT NOT NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (session_id, kind, source)
);
CREATE TABLE IF NOT EXISTS ${p}done (
  owner TEXT NOT NULL,
  source TEXT NOT NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (owner, source)
);
CREATE TABLE IF NOT EXISTS ${p}usage (
  day DATE PRIMARY KEY,
  requests INT NOT NULL DEFAULT 0,
  input_tokens BIGINT NOT NULL DEFAULT 0,
  output_tokens BIGINT NOT NULL DEFAULT 0
);`;
