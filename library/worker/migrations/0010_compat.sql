-- VST Environment's compatibility report, which the person turns on (off by
-- default): which of their Windows plugins load through yabridge. One row per
-- computer per plugin, replaced by the computer's next report. `install` is a
-- keyed hash of the computer's random number made with "compat" in it, so these
-- rows cannot be matched to the check-ins. Never a path or a person: the
-- plugin's name, format, maker and version as the plugin's own file says them.
CREATE TABLE compat (
  install TEXT NOT NULL,
  format TEXT NOT NULL,
  name TEXT NOT NULL,
  vendor TEXT NOT NULL,
  version TEXT NOT NULL,
  status TEXT NOT NULL,          -- 'loads' | 'fails'
  appVersion TEXT NOT NULL,
  distro TEXT NOT NULL,
  day TEXT NOT NULL,
  PRIMARY KEY (install, format, name)
);
CREATE INDEX compat_plugin ON compat (format, name);
CREATE INDEX compat_day ON compat (day);
