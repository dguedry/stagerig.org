-- Which app checked in: StageRig (every row before this) or VST Environment,
-- which counts its installs the same way (GET /v1/checkin?app=vstenv). The
-- install is a keyed hash made with the app's name in it, so one computer
-- running both is two rows that cannot be joined.
ALTER TABLE checkins ADD COLUMN app TEXT NOT NULL DEFAULT 'stagerig';
CREATE INDEX checkins_app_day ON checkins (app, day);
