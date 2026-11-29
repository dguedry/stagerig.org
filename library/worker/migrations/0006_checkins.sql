-- StageRig's once-a-day look for a newer release, when the player turned it on
-- (Options, off by default). One row per computer per day: a keyed hash of the
-- random number StageRig made for that computer (never the number itself, and
-- never an address), the version it runs and its distribution's short name.
-- This is how many people play StageRig, and nothing else.
CREATE TABLE checkins (
  install TEXT NOT NULL,
  day TEXT NOT NULL,
  version TEXT NOT NULL,
  distro TEXT NOT NULL,
  PRIMARY KEY (install, day)
);
CREATE INDEX checkins_day ON checkins (day);
