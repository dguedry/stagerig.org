-- Small facts the library keeps about itself, such as "mail cannot be sent
-- until ..." (when Cloudflare refuses a sign-in mail, the email sign-in is
-- hidden for a while instead of failing for everyone who tries it).
CREATE TABLE library_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
