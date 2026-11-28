-- When the sharer last replaced the sound (PUT /v1/sounds/{id}); '' when never.
ALTER TABLE sounds ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';
