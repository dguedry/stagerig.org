-- Notes on a sound: short, plain text from signed-in players, shown under the
-- sound. One reply to a note, from whoever shared the sound.
CREATE TABLE notes (
  id TEXT PRIMARY KEY,
  sound_id TEXT NOT NULL,
  uid TEXT NOT NULL,
  name TEXT NOT NULL,
  text TEXT NOT NULL,
  reply_to TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX notes_sound ON notes (sound_id, created_at);
CREATE INDEX notes_uid ON notes (uid, created_at);
ALTER TABLE sounds ADD COLUMN notes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE reports ADD COLUMN note_id TEXT NOT NULL DEFAULT '';
