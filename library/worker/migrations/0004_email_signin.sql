-- Signing in with a code sent by email, for people without a Google account.
-- The address itself is never stored: a player is known by a keyed hash of it
-- (the uid), and a request for a code lives here for fifteen minutes.
CREATE TABLE email_users (
  uid TEXT PRIMARY KEY,                  -- 'e' + a keyed hash of the address
  name TEXT NOT NULL,                    -- the name they gave, as shared things show it
  created_at TEXT NOT NULL
);

CREATE TABLE email_logins (
  id TEXT PRIMARY KEY,                   -- the request, which the client keeps while the person reads their mail
  uid TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',         -- the name given with the request, used if this is their first sign-in
  code_hash TEXT NOT NULL,               -- a keyed hash of the six digits
  ip_hash TEXT NOT NULL DEFAULT '',      -- a keyed hash of where the request came from, to slow one sender down
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX email_logins_uid ON email_logins (uid, created_at);
CREATE INDEX email_logins_ip ON email_logins (ip_hash, created_at);
CREATE INDEX email_logins_created ON email_logins (created_at);
