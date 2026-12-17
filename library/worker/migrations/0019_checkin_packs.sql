-- Which StageRig Sounds packs a computer has, as its daily check-in says
-- (",pianos,orchestra,"; "" for none). NULL: a StageRig too old to say.
ALTER TABLE checkins ADD COLUMN packs TEXT;
