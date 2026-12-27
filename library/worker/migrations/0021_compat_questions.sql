-- A question about something a computer reported (a "does not work" answer, or a
-- log it sent), asked by an admin and shown inside VST Environment; and what the
-- person answered. `install` is the same keyed hash as in compat_votes: it says
-- nothing about who they are, and no page shows it. Gone after 180 days.
CREATE TABLE compat_questions (
  id TEXT PRIMARY KEY,
  install TEXT NOT NULL,
  format TEXT NOT NULL,
  name TEXT NOT NULL,
  question TEXT NOT NULL,
  at TEXT NOT NULL,
  fetched_at TEXT NOT NULL DEFAULT '',     -- when the app first picked it up
  state TEXT NOT NULL DEFAULT 'waiting',   -- 'waiting' | 'answered' | 'declined'
  answer TEXT NOT NULL DEFAULT '',
  answered_at TEXT NOT NULL DEFAULT '',
  appVersion TEXT NOT NULL DEFAULT ''      -- the version it was answered from
);
CREATE INDEX compat_questions_install ON compat_questions (install, state);
CREATE INDEX compat_questions_at ON compat_questions (at);
