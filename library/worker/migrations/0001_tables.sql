-- The community library's tables (SCHEMA.md). Times are ISO 8601, UTC.
CREATE TABLE sounds (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  about TEXT NOT NULL DEFAULT '',
  plugins TEXT NOT NULL DEFAULT '[]',
  size INTEGER NOT NULL,
  uploader_uid TEXT NOT NULL,
  uploader_name TEXT NOT NULL,
  licence TEXT NOT NULL DEFAULT 'CC0-1.0',
  stagerig_version TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  downloads INTEGER NOT NULL DEFAULT 0,
  stars INTEGER NOT NULL DEFAULT 0,
  hidden INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX sounds_created ON sounds (created_at);
CREATE INDEX sounds_uploader ON sounds (uploader_uid, created_at);

CREATE TABLE stars (
  uid TEXT NOT NULL,
  sound_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (uid, sound_id)
);

CREATE TABLE reports (
  id TEXT PRIMARY KEY,
  sound_id TEXT NOT NULL,
  uid TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE admins (
  uid TEXT PRIMARY KEY
);

CREATE TABLE banned (
  uid TEXT PRIMARY KEY,
  reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
