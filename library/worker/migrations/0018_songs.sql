-- Songs (a .stagerig-song): `what` = 'song'. Who the song is by; what the list
-- shows of it, read from the file when it is shared (tempo, key, parts, the
-- sounds each keyboard plays); and its charts, each a file of its own in R2
-- (charts/{sound id}/{chart id}), so one can be taken down and the song stay.
ALTER TABLE sounds ADD COLUMN artist TEXT NOT NULL DEFAULT '';
ALTER TABLE sounds ADD COLUMN song TEXT NOT NULL DEFAULT '';
ALTER TABLE sounds ADD COLUMN charts TEXT NOT NULL DEFAULT '[]';
