-- "Email me when it's fixed": an address a person typed beside a "does not work"
-- answer in VST Environment. Kept only until the one mail about that plugin or
-- app is sent (or the answer is changed or taken back, or a year passes), then
-- deleted. known_fix is the fixed version fixes.json already named when they
-- asked ('' for none): a mail goes out only for a fix newer than that.
CREATE TABLE compat_notify (
  install TEXT NOT NULL,
  format TEXT NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  known_fix TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (install, format, name)
);
CREATE INDEX compat_notify_plugin ON compat_notify (format, name);
