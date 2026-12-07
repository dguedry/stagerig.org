-- What a row is: 'sound' (a .stagerig-sound) or 'effects' (a .stagerig-effects,
-- a set of effects kept as it was set, with its knobs). Every row from before is a sound.
ALTER TABLE sounds ADD COLUMN what TEXT NOT NULL DEFAULT 'sound';
