-- The plugin host's log a person chose to send with a "crashes" answer in VST
-- Environment (names, folders, addresses and serials are removed by the app
-- before it is sent). One per answer; gone when the answer is changed or taken
-- back, and after 90 days. Read by admins only.
CREATE TABLE compat_logs (
  install TEXT NOT NULL,
  format TEXT NOT NULL,
  name TEXT NOT NULL,
  log TEXT NOT NULL,
  appVersion TEXT NOT NULL,
  distro TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (install, format, name)
);
CREATE INDEX compat_logs_at ON compat_logs (at);
