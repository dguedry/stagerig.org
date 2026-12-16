-- PowerShell scripts of Windows programs that VST Environment did not understand,
-- which a person chose to send (user names, email addresses, serials and
-- passwords are removed by the app where it recognises them). One row per computer per script;
-- gone after 180 days. Read by admins only.
CREATE TABLE ps_scripts (
  install TEXT NOT NULL,
  key TEXT NOT NULL,             -- hash of app and text: the same script from two computers
  app TEXT NOT NULL,
  text TEXT NOT NULL,
  count INTEGER NOT NULL,
  appVersion TEXT NOT NULL,
  distro TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (install, key)
);
CREATE INDEX ps_scripts_at ON ps_scripts (at);
