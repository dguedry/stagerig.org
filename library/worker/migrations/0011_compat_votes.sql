-- What people say about a plugin or store app in VST Environment: it works, or
-- it does not and what is wrong (a fixed list; `note` is their own sentence for
-- "something else", shown only to admins). No sign-in: one vote per computer
-- per plugin, the computer kept as the same keyed hash as its compatibility
-- report (so a computer that reports and votes counts once), replaced when it
-- votes again.
CREATE TABLE compat_votes (
  install TEXT NOT NULL,
  format TEXT NOT NULL,
  name TEXT NOT NULL,
  vendor TEXT NOT NULL,
  version TEXT NOT NULL,
  verdict TEXT NOT NULL,         -- 'works' | 'broken'
  problem TEXT NOT NULL,         -- '' | 'no-sound' | 'display' | 'licence' | 'crash' | 'other'
  note TEXT NOT NULL,
  appVersion TEXT NOT NULL,
  distro TEXT NOT NULL,
  day TEXT NOT NULL,
  PRIMARY KEY (install, format, name)
);
CREATE INDEX compat_votes_plugin ON compat_votes (format, name);
CREATE INDEX compat_votes_day ON compat_votes (day);
