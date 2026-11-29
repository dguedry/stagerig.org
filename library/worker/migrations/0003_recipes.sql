-- vstenv's recipes: the few settings that made a Windows program, plugin or
-- installer work, shared from the app and published back to every app.
CREATE TABLE recipes (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,                    -- programs | plugins | installs
  name TEXT NOT NULL,                    -- the exe, the plugin or the installer file, by name
  settings TEXT NOT NULL,                -- JSON: the knobs set, from vstenv's fixed menus
  why TEXT NOT NULL DEFAULT '',          -- the symptom, in the sharer's words
  version TEXT NOT NULL DEFAULT '',      -- the program's version, when known
  env TEXT NOT NULL DEFAULT '{}',        -- JSON: gpu, session, distribution, wine, vstenv
  uploader_uid TEXT NOT NULL,
  uploader_name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT '',
  helped INTEGER NOT NULL DEFAULT 1,     -- votes, the sharer's own among them
  failed INTEGER NOT NULL DEFAULT 0,
  hidden INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX recipes_kind_name ON recipes (kind, name);
CREATE INDEX recipes_created ON recipes (created_at);

CREATE TABLE recipe_votes (
  uid TEXT NOT NULL,
  recipe_id TEXT NOT NULL,
  helped INTEGER NOT NULL,               -- 1 it helped, 0 it did not
  env TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  PRIMARY KEY (uid, recipe_id)
);

-- A report may be about a recipe instead of a sound.
ALTER TABLE reports ADD COLUMN recipe_id TEXT NOT NULL DEFAULT '';
