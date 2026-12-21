-- Stars for plugins, 1 to 5, from StageRig's and VST Environment's own windows:
-- one rating per computer and plugin (format and name, case aside), changed or
-- taken back at any time. No sign-in: the computer must have checked in, as for
-- a Works? vote; `install` is a keyed hash of its random id, never the id.
CREATE TABLE plugin_ratings (
  install TEXT NOT NULL,
  app TEXT NOT NULL,
  format TEXT NOT NULL,
  name TEXT NOT NULL,
  vendor TEXT NOT NULL DEFAULT '',
  stars INTEGER NOT NULL,
  appVersion TEXT NOT NULL,
  day TEXT NOT NULL
);
CREATE INDEX plugin_ratings_who ON plugin_ratings (install, format, name);
CREATE INDEX plugin_ratings_plugin ON plugin_ratings (format, name);
CREATE INDEX plugin_ratings_day ON plugin_ratings (day);
