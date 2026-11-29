# The community library's backend

A Cloudflare Worker is the library: D1 holds the index of sounds, R2 the
sound files, a Google sign-in says who is sharing. StageRig (its
`Source/Library.cpp`) and the public page ([../library.html](../library.html)
with [../library.js](../library.js)) both talk to the Worker over one small
API and to nothing else.

| | |
|---|---|
| [`SCHEMA.md`](SCHEMA.md) | The contract: what a sound is, every call, the errors, how signing in works |
| `worker/src/index.js` | The Worker: the whole API, one file |
| `worker/migrations/` | The D1 tables (`0001_tables.sql`) and their changes since (`0002_...`) |
| `worker/wrangler.toml` | Its name, the D1 and R2 bindings, the allowed origins |
| `worker/test.mjs` | The API end to end, against a running Worker |
| `worker/seed.mjs` | A few sounds, a star, a report and a ban, for trying the page |
| `../library.html`, `../library.js`, `../library.css` | The page: browse and download for anyone; share, star and report with a sign-in; an admin panel. Its second view, `library.html#recipes`, lists vstenv's recipes: a star is a vote that it helped, **Did not work for me** one that it did not (`#recipe=<id>` shows one recipe first) |

The Worker's address is `https://library.stagerig.org/v1`; locally it is
`http://127.0.0.1:8787/v1`. The page picks the local one when it is opened
from `localhost` or `127.0.0.1`, or with `?dev` in its address.

## Running it locally

Needs node and wrangler (`npm install -g wrangler`). No Cloudflare account:
`wrangler dev` keeps a D1 and an R2 of its own under `worker/.wrangler/`.

```sh
cd library/worker
printf 'SESSION_SECRET=dev-only-secret\nDEV_FAKE_GOOGLE=1\nGOOGLE_CLIENT_IDS=\n' > .dev.vars   # not in git
wrangler d1 migrations apply stagerig-library --local                 # the tables
wrangler d1 execute stagerig-library --local --command "INSERT OR IGNORE INTO admins VALUES ('admin-1')"
wrangler dev --port 8787 --ip 127.0.0.1                               # leave it running
```

`DEV_FAKE_GOOGLE=1` lets a sign-in be plain JSON, `{"sub":"alice-1","name":"Alice Brown"}`,
in place of a Google ID token, so nothing here needs Google. `admin-1` is
the test admin that the test, the seed and the page's dev sign-in use.

In another terminal:

```sh
cd library/worker
node test.mjs                                   # every call; admin ones need admin-1 above, the email sign-in ones wrangler dev --var DEV_FAKE_MAIL:1
node seed.mjs                                   # or: node seed.mjs ~/.config/StageRig/My\ sounds/*.stagerig-sound
cd ../.. && python3 -m http.server 8000
```

Then open <http://localhost:8000/library.html?dev>. In dev mode the page
shows **Sign in as test player** instead of Google's button: type a uid
(`alice-1` shares the seeded sounds; `admin-1` sees the admin panel) and
sign in. A local Worker also accepts a page served from any `localhost` or
`127.0.0.1` port, so the origin needs no setting up.

If the Worker answers every call with "Something went wrong in the library",
the database behind it has no tables yet: apply the migration (above) and
try again. `wrangler dev` keys its local database on `database_id` in
`wrangler.toml`, so changing that id means applying the migration again.

## Going live

The account already has the database and the bucket made and the Worker
deployed at `https://library.stagerig.org`; the steps are here for the next
time, or for a clean account.

1. Sign in: `wrangler login`.

2. The database and its tables:

   ```sh
   cd library/worker
   wrangler d1 create stagerig-library          # put the id it prints into wrangler.toml, database_id
   wrangler d1 migrations apply stagerig-library --remote
   ```

3. The bucket for the files: `wrangler r2 bucket create stagerig-library`.

4. The secrets. `SESSION_SECRET` signs the session tokens: any long random
   string (`openssl rand -base64 48`). `GOOGLE_CLIENT_IDS` is the OAuth
   client ids a sign-in may be for, comma-separated: the page's Web client
   and StageRig's Desktop client (step 7). `GOOGLE_DESKTOP_CLIENT_ID` and
   `GOOGLE_DESKTOP_CLIENT_SECRET` are the Desktop client and the secret
   Google issues with it: StageRig sends its sign-in code to the Worker and
   the Worker trades it for the tokens, so the secret lives here alone and
   never in StageRig or its repository.

   ```sh
   wrangler secret put SESSION_SECRET
   wrangler secret put GOOGLE_CLIENT_IDS
   wrangler secret put GOOGLE_DESKTOP_CLIENT_ID
   wrangler secret put GOOGLE_DESKTOP_CLIENT_SECRET
   wrangler secret put GOOGLE_VSTENV_CLIENT_ID          # optional: vstenv's own Desktop client, else it uses StageRig's
   wrangler secret put GOOGLE_VSTENV_CLIENT_SECRET      # (its id must then be in GOOGLE_CLIENT_IDS too)
   ```

   Do not set `DEV_FAKE_GOOGLE` live: without it the Worker only takes
   real Google tokens.

5. Deploy: `wrangler deploy`. `wrangler.toml` names the custom domain
   `library.stagerig.org` (`routes = [...]`), which the page and StageRig
   use; the deploy claims it and Cloudflare makes the DNS record itself,
   since the zone is on the account (no A record to point anywhere; one
   made by hand would be in the way). It answers at once:
   `curl https://library.stagerig.org/v1/sounds` gives `{"sounds":[]}`.

6. (The account has no `workers.dev` subdomain, on purpose: the custom
   domain is the only address.)

7. The Google OAuth clients, in the Google Cloud console under APIs &
   Services > Credentials (one project, with the OAuth consent screen set
   up as an external app that asks for nothing but the basic profile):

   - A **Web application** client for the page. Authorised JavaScript
     origins: `https://stagerig.org` and `https://www.stagerig.org` (and
     `http://localhost:8000` to try the real button locally). No redirect
     URI: Google Identity Services hands the page the token directly. Its
     client id goes into `../library.js` as `GOOGLE_CLIENT_ID`, and into
     `GOOGLE_CLIENT_IDS`.
   - A **Desktop app** client for StageRig, which signs in through the
     system browser and a loopback page. Its client id goes into
     `GOOGLE_CLIENT_IDS` too, into `GOOGLE_DESKTOP_CLIENT_ID`, and into
     StageRig's `Source/Library.cpp` (`kOAuthClientId`); its client secret
     into `GOOGLE_DESKTOP_CLIENT_SECRET` and nowhere else.

   Neither client id is a secret. Google says the Desktop client's secret is
   not really one either, but it is kept to the Worker all the same.

8. The first admin. Sign in on the page once with the account that should
   keep the library, then find its uid and add it:

   ```sh
   # the uid: GET /v1/me with the session token the page keeps
   # (in the browser's console: JSON.parse(localStorage['stagerig-library-session']).uid)
   wrangler d1 execute stagerig-library --remote --command "INSERT INTO admins VALUES ('<uid>')"
   ```

   The next page load shows the admin panel. Admins hide and show sounds,
   read and dismiss reports, ban and unban; there is no other way in.

9. The page is static: `library.html` and `library.js` go live with the
   rest of the site. `ALLOWED_ORIGINS` in `wrangler.toml` already names
   `https://stagerig.org` and `https://www.stagerig.org`; a page served
   from anywhere else gets no CORS headers and so no answers.

10. Sign-in by email (optional; without it the library offers Google
    alone). It sends through Cloudflare Email Service, which the `[[send_email]]`
    binding in `wrangler.toml` already names:

    - The account needs the **Workers Paid** plan: on the free plan Email
      Service sends only to addresses verified in the account, so nobody
      else could get a code. 3,000 mails a month are included.
    - Onboard the sending domain once, in the dashboard: Compute > Email
      Service > Email Sending > Onboard Domain, and choose `stagerig.org`.
      Cloudflare adds the DNS records itself (SPF and DKIM on `cf-bounce`,
      and a DMARC record if there is none).
    - Apply the new table: `wrangler d1 migrations apply stagerig-library --remote`
      (`0004_email_signin.sql`).
    - Say who the mail is from, under `[vars]` in `wrangler.toml`, and
      deploy: `MAIL_FROM = "StageRig library <signin@stagerig.org>"`. Until
      `MAIL_FROM` is set, `GET /v1/signin` answers `email: false` and the
      page and the apps do not offer it.

    If Cloudflare refuses a sign-in mail for a reason that is the account's
    (the plan allows only verified addresses, the domain is not ready, the
    day's quota is spent), the person is told to use Google, and the email
    sign-in is hidden for ten minutes (`library_state`, `0005_library_state.sql`)
    and offered again after, so it comes back by itself once the account can
    send. `wrangler email sending send --to plan-check@example.org ...` shows
    whether it can: example.org accepts no mail, and a plan that allows only
    verified addresses answers `recipient_plan_restricted`.

    Locally, `wrangler dev --var DEV_FAKE_MAIL:1` sends nothing and returns
    the code in the answer (what `test.mjs` and the page's `?dev` mode use);
    with `--var "MAIL_FROM:..."` instead, wrangler writes the mail to a file
    under `.wrangler/tmp/email/` and prints its path. `test.mjs` asks for
    several codes: run more than twice in an hour, the per-sender limit
    refuses the rest.

## Looking after it

- `wrangler tail` streams the Worker's log; a 500 prints its stack there.
- `wrangler d1 execute stagerig-library --remote --command "SELECT id, name, uploader_uid, uploader_name FROM sounds ORDER BY created_at DESC LIMIT 20"`
  shows who shared what. An admin bans a sharer from their sound's card
  (**Ban sharer**) or a reporter from the report (**Ban reporter**); the
  admin panel's **Ban this player** field takes a uid from here instead.
- A new migration is a new numbered file in `worker/migrations/`, applied
  with `wrangler d1 migrations apply stagerig-library --remote`.
- Everything shared is CC0 (`licence` is always `CC0-1.0`), and the Worker
  keeps no more about a player than Google's stable subject id and a first
  name with an initial.
