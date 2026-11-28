# The community library's data and API

A Cloudflare Worker (`worker/`) is the library: D1 holds the index, R2 the
sound files. StageRig (C++, `Source/Library.cpp`) and the web page
(`library.html`, `library.js`) both talk to it over this API and nothing
else. Anyone may browse and download; sharing, starring and reporting need a
Google sign-in; everything shared is CC0.

The API's address is `https://library.stagerig.org/v1` (the Worker's route).
In development it is `http://127.0.0.1:8787/v1` (`wrangler dev` in `worker/`).

## A sound

| field | type | meaning |
|---|---|---|
| `id` | string | 20 letters and digits, made by the Worker |
| `name` | string, 1-60 | as the menu lists it |
| `kind` | string | one of StageRig's twelve kinds (SfzSynth::categories), in this order: Pianos & Keys, Organs, Guitars, Bass, Strings, Woodwinds, Brass, Mallets & Bells, Drums & Percussion, Synths, Voices, Other |
| `about` | string, 0-300 | a sentence |
| `plugins` | array of {`name`, `format`, `maker`, `id`?, `bridged`?} | every plugin the sound plays through (instruments and effects, stand-ins left out). `id` is the plugin's file or identifier as StageRig knows it (an LV2 URI, a VST3 bundle's name, an SFZ file's name; never a path, which would be the sharer's), so StageRig can tell whether it has it without a scan; optional. `bridged` is true for a Windows plugin, run through yabridge (vstenv) on the sharer's computer, so a player without it can be pointed at VST Environment |
| `size` | int | the file's bytes |
| `uploaderName` | string | the sharer's first name and an initial |
| `licence` | string | always `CC0-1.0` |
| `stagerigVersion` | string | the StageRig that saved it; may be empty |
| `createdAt` | string | ISO 8601, UTC |
| `updatedAt` | string | ISO 8601, UTC; only once the sharer has replaced it (`PUT`) |
| `downloads` | int | counted by the Worker on each file fetch |
| `stars` | int | how many players starred it |
| `starred` | bool | only when signed in: whether you did |
| `hidden` | bool | only for admins: a hidden sound is listed to admins alone |
| `uploaderUid` | string | only for admins, to ban a sharer from their sound |
| `mine` | bool | only when signed in: whether you shared it |

The file itself is the `.stagerig-sound` JSON, at most 1 MB, kept in R2 as
`sounds/{id}.stagerig-sound`.

## Signing in

Google is the identity. The client gets a Google ID token (StageRig: the
desktop OAuth flow with a loopback page; the web page: Google's sign-in
button) and trades it for a library session:

`POST /v1/session` `{ "googleIdToken": "..." }` →
`{ "token", "uid", "name", "admin", "banned" }`

StageRig cannot get an ID token on its own: Google's desktop clients need
the client secret to trade the sign-in code for tokens, and that secret is
kept out of StageRig and its repository. So StageRig sends the code instead
and the Worker, which holds the secret, does the exchange:

`POST /v1/session` `{ "googleCode": "...", "codeVerifier": "<PKCE verifier>", "redirectUri": "http://127.0.0.1:<port>" }`
→ the same answer. The redirect must be a loopback address.

`token` lasts 90 days and goes in `Authorization: Bearer <token>` on every
call that needs a sign-in. `uid` is Google's stable subject for the account.
`name` is the first name and an initial, all the library ever shows.

In development (`DEV_FAKE_GOOGLE=1` in the Worker's `.dev.vars`) the Google
ID token may instead be plain JSON `{"sub":"...","name":"..."}`, so tests
and StageRig's emulator mode sign in without Google.

## Calls

| call | needs | does |
|---|---|---|
| `GET /v1/sounds` | – | `{ "sounds": [...] }`, newest first, up to 1000; hidden ones only for an admin, `starred` and `mine` only when signed in |
| `GET /v1/sounds/{id}/file` | – | the file, `application/json`, as an attachment named after the sound; counts a download |
| `POST /v1/sounds` | sign-in, not banned | `{ name, kind, about, plugins, stagerigVersion, file }` where `file` is the sound's JSON text; → `{ "id" }`. At most 30 shares a day each |
| `PUT /v1/sounds/{id}` | owner, not banned | the same body as `POST /v1/sounds`: a newer version in place of the sound. The file, name, kind, about, plugins, size and version change; the id, sharer, `createdAt`, stars and downloads stay, and `updatedAt` is set; → `{ "ok": true }` |
| `PATCH /v1/sounds/{id}` | owner, or admin | owner: `{ name?, kind?, about? }`; admin: also `{ hidden? }` |
| `DELETE /v1/sounds/{id}` | owner, or admin | removes it and its file |
| `PUT /v1/sounds/{id}/star` | sign-in | stars it (again is fine) |
| `DELETE /v1/sounds/{id}/star` | sign-in | un-stars it |
| `POST /v1/sounds/{id}/report` | sign-in | `{ reason }` (1-300) |
| `GET /v1/me` | sign-in | `{ uid, name, admin, banned }` |
| `GET /v1/admin/reports` | admin | `{ reports: [{ id, soundId, soundName, uid, reason, createdAt }] }` |
| `DELETE /v1/admin/reports/{id}` | admin | dismisses it |
| `GET /v1/admin/banned` | admin | `{ banned: [{ uid, reason, createdAt }] }` |
| `PUT /v1/admin/banned/{uid}` | admin | `{ reason }`: bans (their sounds stay, hide them separately) |
| `DELETE /v1/admin/banned/{uid}` | admin | unbans |

Errors are `{ "error": "a sentence for the player" }` with the status: 400 a
bad request, 401 sign in, 403 not allowed (banned, not the owner), 404, 413
too big, 429 too many shares.

Admins are rows of the `admins` table, put there by hand once
(`wrangler d1 execute stagerig-library --command "INSERT INTO admins VALUES ('<uid>')"`
after that account's first sign-in; `GET /v1/me` shows the uid).

## Tables (D1; worker/schema.sql)

`sounds`, `stars`, `reports`, `admins`, `banned` -- the fields above, in
snake_case. `sounds.plugins` is the JSON array as text.
