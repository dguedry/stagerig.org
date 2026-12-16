-- The log of a Windows program or plugin that crashed or would not open, sent by
-- VST Environment on its own by people who said yes to that on its first screen
-- (names, folders, addresses and serials are removed by the app before it is
-- sent). Not an answer: it never counts in what people say works. The newest per
-- computer and item; gone after 90 days. Read by admins only.
CREATE TABLE auto_logs (
  install TEXT NOT NULL,
  format TEXT NOT NULL,
  name TEXT NOT NULL,
  what TEXT NOT NULL,
  log TEXT NOT NULL,
  appVersion TEXT NOT NULL,
  distro TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (install, format, name)
);
CREATE INDEX auto_logs_at ON auto_logs (at);
