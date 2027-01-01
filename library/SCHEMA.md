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
| `plugins` | array of {`name`, `format`, `maker`, `id`?, `bridged`?, `stableId`?, `library`?, `source`?} | every plugin the sound plays through (instruments and effects, stand-ins left out). `id` is the plugin's file or identifier as StageRig knows it (an LV2 URI, a VST3 bundle's name, an SFZ file's name; never a path, which would be the sharer's), so StageRig can tell whether it has it without a scan; optional. `bridged` is true for a Windows plugin, run through yabridge (vstenv) on the sharer's computer, so a player without it can be pointed at VST Environment. `stableId` names the plugin wherever it is installed and whatever its file is called: `vst3:<class id hash>`, `clap:<id>`, `lv2:<uri>` (StageRig's SoundFiles::stableId); StageRig matches on it first. For a sampled instrument (`format` `SFZ`): `library` is the sample library its recordings are in, by its folder's name, `id` its place in that library (`Library/Folder/Name.sfz`, which finds the right one where two libraries have an instrument of one name), and `source` a web address (`http://` or `https://`, anything else is dropped) the sharer gave for getting the library. The recordings themselves are never in a sound: this is how a player learns what to fetch |
| `size` | int | the file's bytes |
| `uploaderName` | string | the sharer's first name and an initial |
| `licence` | string | always `CC0-1.0` |
| `stagerigVersion` | string | the StageRig that saved it; may be empty |
| `createdAt` | string | ISO 8601, UTC |
| `updatedAt` | string | ISO 8601, UTC; only once the sharer has replaced it (`PUT`) |
| `downloads` | int | counted by the Worker on each file fetch |
| `stars` | int | how many players starred it |
| `notes` | int | how many notes and answers are under it (a banned account's are not counted) |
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

### With a code sent by email

For people without a Google account. Every client (the page, StageRig,
vstenv) does the same three things:

1. `GET /v1/signin` → `{ "google": true, "email": true|false }`. Offer the
   email sign-in only when `email` is true (a library that cannot send mail,
   or an older one that answers 404, offers Google alone).
2. `POST /v1/session/email` `{ "email": "...", "name": "..." }` → 202
   `{ "request": "<id>", "minutes": 15 }`. The library mails six digits to the
   address. `name` is optional and used only at that address's first sign-in,
   shown as a first name and an initial (`A player` when none is given).
3. `POST /v1/session` `{ "emailRequest": "<id>", "emailCode": "123456" }` →
   the same answer as a Google sign-in. Spaces in the code are ignored.

The mail also carries a link to the page, `library.html#signin=<id>.<code>`,
which signs in there. A code works once, for fifteen minutes, and five wrong
guesses spend its request. The code has to be typed where the sign-in was
asked for, so a mail scanner that opens the link signs nobody in elsewhere.

The address is used once, to send the mail, and is not stored: the player's
`uid` is `e` and 31 characters of a keyed hash of the lowercased address, so
the same address is always the same player, and a Google sign-in with that
address is a different one. At most 3 codes per address in fifteen minutes
and 10 a day, 10 an hour from one sender, 1000 a day in all (429 with a
sentence). When the library cannot send for a reason of its own, step 2 answers 503
and `GET /v1/signin` says `email: false` for ten minutes. In development
(`DEV_FAKE_MAIL=1`) nothing is sent and the answer
to step 2 also carries `devCode`.

## Songs

A song (`what`: `song`) is the `song.json` inside a `.stagerig-song` file, sent
as `file` with `artist` beside the name, up to 4 MB. Its kind is one of the
kinds of songs. An entry also has `artist`, `song` (what the Worker read from
the file: tempo, key, parts, the sound on each keyboard) and `charts`
(`[{ id, name, title, size }]`). The charts are sent one at a time after the
song; whoever downloads it gets the song and its charts put back together as
one `.stagerig-song`, by StageRig or by the web page (`songfile.js`).

## Calls

| call | needs | does |
|---|---|---|
| `GET /v1/sounds` | – | `{ "sounds": [...] }`, newest first, up to 1000; sounds alone, `?what=effects` the sets of effects alone, `?what=all` both, `?what=song` the songs alone, `?what=everything` all three (each entry says its `what`: `sound`, `effects` or `song`; `all` leaves songs out because a StageRig from before songs asks for it and would open one as a sound); hidden ones only for an admin, `starred` and `mine` only when signed in |
| `GET /v1/sounds/{id}/file` | – | the file, `application/json`, as an attachment named after the sound; counts a download |
| `POST /v1/sounds` | sign-in, not banned | `{ name, kind, about, plugins, stagerigVersion, file }` where `file` is the sound's JSON text, or a set of effects' (a `.stagerig-effects`: `stagerigEffects: 1` and its `effects`; the file itself says which, and the kind is then one of the kinds of effects: EQ and tone, Dynamics, Reverb and delay, Chorus and movement, Guitar and bass, Vocal, Other); → `{ "id" }`. At most 30 shares a day each |
| `POST /v1/sounds/{id}/charts?name=&title=` | owner, not banned | one of a song's charts, its bytes as the body: a PDF, picture, text or MusicXML file and the like, up to 10 MB, 12 to a song and 25 MB together |
| `GET /v1/sounds/{id}/charts/{chartId}` | – | the chart's file |
| `DELETE /v1/sounds/{id}/charts/{chartId}` | owner, or admin | takes the chart down; the song stays |
| `PUT /v1/sounds/{id}` | owner, not banned | the same body as `POST /v1/sounds`: a newer version in place of the sound. The file, name, kind, about, plugins, size and version change; the id, sharer, `createdAt`, stars and downloads stay, and `updatedAt` is set; → `{ "ok": true }` |
| `PATCH /v1/sounds/{id}` | owner, or admin | owner: `{ name?, kind?, about? }`; admin: also `{ hidden? }` |
| `DELETE /v1/sounds/{id}` | owner, or admin | removes it and its file |
| `PUT /v1/sounds/{id}/star` | sign-in | stars it (again is fine) |
| `DELETE /v1/sounds/{id}/star` | sign-in | un-stars it |
| `POST /v1/sounds/{id}/report` | sign-in | `{ reason }` (1-300) |
| `GET /v1/sounds/{id}/notes` | – | `{ notes: [{ id, name, text, createdAt, bySharer, mine?, uid?, reply? }], canReply }`, oldest first. `reply` is the one answer the sound's sharer gave, in the same shape; `mine` only when signed in; `uid` only for admins; `canReply`: you shared the sound. A banned account's notes are left out |
| `POST /v1/sounds/{id}/notes` | sign-in, not banned | `{ text }` (1-500, kept on one line), or `{ text, replyTo }` from the sound's sharer: the one answer to that note (403 from anyone else, 409 when it has one). 20 a day. Answers `{ id, name, text, createdAt }`, 201 |
| `DELETE /v1/notes/{id}` | its writer, or admin | removes the note, and its answer with it |
| `POST /v1/notes/{id}/report` | sign-in | `{ reason }` (1-300); comes back from `GET /v1/admin/reports` with `noteId`, `noteText`, `noteName`, `noteUid` beside the sound's |
| `GET /v1/me` | sign-in | `{ uid, name, admin, banned }` |
| `GET /v1/admin/reports` | admin | `{ reports: [{ id, soundId, soundName, uid, reason, createdAt }] }` |
| `DELETE /v1/admin/reports/{id}` | admin | dismisses it |
| `GET /v1/admin/banned` | admin | `{ banned: [{ uid, reason, createdAt }] }` |
| `PUT /v1/admin/banned/{uid}` | admin | `{ reason }`: bans (their sounds stay, hide them separately) |
| `DELETE /v1/admin/banned/{uid}` | admin | unbans |
| `GET /v1/admin/players?app=` | admin | how many computers run StageRig with its update check on (`app=vstenv`: VST Environment with its count on, `app=stagerig-os`: StageRig OS; StageRig when left out): `{ app, today, week, month, ever, versions: [{ name, n }], distros: [{ name, n }], days: [{ day, n }] }`, the lists over the last 30 days |

Errors are `{ "error": "a sentence for the player" }` with the status: 400 a
bad request, 401 sign in, 403 not allowed (banned, not the owner), 404, 413
too big, 429 too many shares.

Admins are rows of the `admins` table, put there by hand once
(`wrangler d1 execute stagerig-library --command "INSERT INTO admins VALUES ('<uid>')"`
after that account's first sign-in; `GET /v1/me` shows the uid).

## StageRig's update check

`GET /v1/latest?v=<version>&id=<install>&os=linux&distro=<name>` → `{ version, url }`:
the newest StageRig release and its page: the newest version in the apt
repository on GitHub Pages (so only once it can be installed), else GitHub's
API, else the release page's redirect; asked at most once an hour, the last one
known when none answers, 503 when none ever did. StageRig asks once a day, and only when the player turned it on under
Options. No sign-in. `id` is a random number StageRig made once for that
computer (32 hex digits), `distro` the `ID` in its `/etc/os-release`. When all
three look like that, the day is counted: one row per computer per day, the
id kept as a keyed hash (never the id, never an address), at most 50,000 rows
a day. Anything else is answered and not counted. Under `wrangler dev`,
`--var DEV_LATEST:9.9.9` answers that version and asks GitHub nothing.

## VST Environment's count

`GET /v1/checkin?app=vstenv&v=<version>&id=<install>&distro=<name>` →
`{ ok: true, counted }`. VST Environment asks once a day unless it was turned
off under Health. It updates through Flatpak, so nothing comes back but whether
the day was counted. The same rules as the update check above, in the same
table with `app` = `vstenv`: `id` 32 hex digits made once for that computer
(not copied to another computer), `distro` the host's `ID` (from
`/run/host/os-release` inside the Flatpak), kept as a keyed hash with the
app's name in it, so a computer running both apps cannot be matched across
them. `app=stagerig` is refused (400): StageRig counts through `/v1/latest`.

## StageRig OS's count

`GET /v1/checkin?app=stagerig-os&v=<version>&id=<install>&distro=<name>` →
`{ ok: true, counted, version, url }`, with the newest version in its apt
repository. It asks after a login, at most once a day, unless
`/etc/stagerig-os/no-update-check` exists. The rules, the table and the keyed
hash are as above, with `app` = `stagerig-os`. A rig left logged in for days
asks only on the first, so the 30-day number is the one to go by.

## VST Environment's compatibility report

Off until the person says yes, on the app's one-time screen or under Health.

`POST /v1/compat` `{ id, v, distro, plugins: [{ name, format, vendor, version, status }] }`
→ `{ ok: true, kept }`, or `{ ok: true, kept: 0, already: true }` when this
computer already reported today. `id`, `v` and `distro` are as in the count
above, and the computer must have checked in during the last 30 days (403
otherwise). `format` is `VST2`, `VST3` or `CLAP`, with `status` `loads` (the
plugin finished initializing in a yabridge host) or `fails` (it was tried and
never did); or `App`, a vendor's store app (Native Access, Arturia Software
Center, ...), with `status` `opens` (it showed a window when started) or
`fails` (it exited without one, or twice showed none in 30 seconds); in the
totals an app that opens counts under `loads`; `name` is the plugin file's name without its folder or extension
(at most 80 characters), `vendor` and `version` what the file's version
resource says (60 and 30). An entry that is not like that is dropped, and so
is any text with a `/` or `\`, which would be a path. At most 1,000 plugins.
The report replaces the computer's last one. The computer is kept as a keyed
hash made with "compat" in it, so it cannot be matched to its check-ins.

`POST /v1/compat/vote` `{ id, v, distro, format, name, vendor?, version?, verdict, problem?, note? }`
→ `{ ok: true }`: what the person says about one plugin or store app, with no
sign-in. The computer must have checked in during the last 30 days (403).
`verdict` is `works`, `broken` (with `problem` one of `no-sound`, `display`,
`licence`, `crash`, `other`; and a `note` of at most 200 characters, slashes
taken out, shown only to admins) or `none`, which takes the
vote back. One vote per computer per plugin: a new one replaces the last. At
most 200 votes a day from one computer. Votes count for a year.

`POST /v1/compat/log` `{ id, v, distro, format, name, what, log }` → `{ ok: true }`:
the log of a plugin or program that crashed or would not open, sent by the app
itself for people who said yes to that. `what` is the failure in a few words.
The computer must have checked in (403). The newest per computer and item is
kept, 64,000 characters, for 90 days; at most 20 a day from one computer. It is
no vote and counts nowhere. `GET /v1/admin/autologs` (admin) → `{ items: [{
format, name, what, appVersion, computers, newest }] }`, or with `?format=&name=`
the logs.

`POST /v1/admin/questions` (admin) `{ from: "said"|"auto", ref, format, name, question }`
→ `{ ok, id }`: a question (500 characters) to whoever sent one report; `ref` is
the report's row, as `/v1/admin/compat/said` and `/v1/admin/autologs` give it.
At most 3 wait for one computer (409). `GET` lists them with `state` (`waiting`,
`answered`, `declined`), `fetched` and `answer`, never a computer; `DELETE
/v1/admin/questions/<id>` removes one. `POST /v1/questions` `{ id, v }` →
`{ questions: [{ id, format, name, question, at, fix }] }`: what waits for this
computer. `POST /v1/questions/<id>` `{ id, v, answer }` or `{ id, v, declined:
true }` answers it, once (404 after that, or from another computer). The
computer must have checked in (403). Gone after 180 days; one still waiting is
dropped when the person says the item works or takes the answer back.

A question with `fix` (a version) is the library's own: a computer that reported
an item from a version older than its fix in `fixes.json`, and now asks from one
that has it, gets "does it work now?": once per fix, at most one new one a day,
and not beside an admin's question about it. It is answered with `works: true` or
`false` (words optional; with `false`, `log` and `distro` too), and the report
follows: a "works" vote and the logs gone, or "does not work" from that version.

A daily mail, after 12:00 UTC, tells the keeper (secret `DIGEST_TO`) the answers,
reports and automatic logs of the whole days since the last one; none when
nothing is new. It names no computer and no address.

`GET /v1/compat` → `{ min, days, fixes, plugins: [{ name, format, vendor, version, computers, installs, loads, fails, works, broken, brokenBefore?, problems, recipe, fix? }] }`:
per plugin or app. `computers` is how many report or vote on it (a computer
that does both counts once), `installs` how many of them report it, `loads`
how many of those load it (an app: open it) and `fails` how many do not; `works`
and `broken` are the votes, `problems` the broken votes by problem
(`{ "licence": 2 }`), `vendor` the maker most give, `version` the newest, and
`recipe` whether the library has a recipe for it (plugins only). Reports count
for `days` (90). Only entries at least `min` (2) computers share are listed. No
sign-in.

`fix` comes from VST Environment's `fixes.json` (published at
dguedry.github.io/vstenv/fixes.json, fetched at most hourly):
`{ status: "fixed" | "known", version, note, issue? }`. With a fix, a
"does not work" vote sent from an app version older than `version` counts in
`brokenBefore`, not in `broken` or `problems`. `fixes` is every entry of
that file, listed or not: `[{ name, names, formats, status, version, note, issue? }]`
(`names` lower-case, for matching; `formats` empty means every format).

`GET /v1/admin/compat` (admin) → `{ computers, plugins }`: the same for every
entry, however few share it, each with `notes`: up to 20 "something else"
sentences, newest first.

`POST /v1/scripts` `{ id, v, distro, scripts: [{ app, text, count }] }` →
`{ ok: true, kept }`: PowerShell scripts of Windows programs that the app's
stand-in did not understand, sent when the person presses Send or has turned on
Health → "Send unrecognised scripts to us". The computer must have checked in
(403). At most 20 at once, 8,000 characters each, 100 from one computer; kept
180 days. `GET /v1/admin/scripts` (admin) → `{ scripts: [{ key, app, text,
computers, runs, appVersion, newest }] }`, each script once.

## Recipes (vstenv)

[VST Environment](https://github.com/dguedry/vstenv) shares its recipes here
too: the few settings, from its fixed menus, that made a Windows program,
plugin or installer work. A recipe is published the moment it is shared;
the people it helps, or does not, say so. The app applies none of them by
itself: it lists a program's recipes with their counts and the person
chooses one (vstenv's `recipes.offered_all` / `use_offered`).

| field | type | meaning |
|---|---|---|
| `id` | string | 20 letters and digits |
| `kind` | string | `programs`, `plugins` or `installs` |
| `name` | string, 1-120 | the exe, the plugin or the installer file, by name (never a path) |
| `settings` | object | knob: value, short words both; `auto` is dropped. The Worker checks the shape only: the menus themselves are vstenv's (recipes.py), which cleans the table again when it fetches it |
| `why` | string, 0-300 | the symptom, in the sharer's words |
| `version` | string, 0-40 | the program's version, when known |
| `env` | object | `gpu`, `session`, `distribution`, `wine`, `dxvk`, `vstenv`: strings, 120 at most; other keys dropped |
| `uploaderName` | string | the sharer's first name and an initial |
| `createdAt`, `updatedAt` | string | ISO 8601, UTC; `updatedAt` once edited |
| `helped`, `failed` | int | how many said it helped, and did not; the sharer's own vote counts as helped |
| `mine`, `vote` | | only when signed in: whether you shared it; `"helped"` or `"failed"` when you voted |
| `absorbedIn`, `absorbed` | | when an admin marked it as built into a VST Environment version: that version, and whether it is out yet (latest.json). Recipes are short-term fixes; once the version is out the Recipes page leaves it out for all but admins, and the app stops offering it to anyone who has that version |
| `hidden`, `uploaderUid` | | only for admins |

| call | needs | does |
|---|---|---|
| `GET /v1/recipes` | – | `{ recipes: [...] }`, newest first |
| `GET /v1/recipes/table` | – | the most starred recipe per name, which vstenv offers (it also reads `GET /v1/recipes` for the rest), in its recipes.json shape: `{ version: 1, programs: {name: {...settings, id, helped, failed, by, why?, absorbed_in?}}, plugins: {...}, installs: {...} }`. For each name the one recipe that stands: the most helped minus failed, newest among equals, and none with more failures than successes. Cached for five minutes |
| `POST /v1/recipes` | sign-in, not banned | `{ kind, name, settings, why?, version?, env? }` → `{ id, same, helped, failed }`, 201. The same kind, name and settings as a recipe already there (`same: true`, 200) counts as a vote that it helped, not a second copy. At most 30 a day each |
| `PUT /v1/recipes/{id}/vote` | sign-in | `{ helped: true\|false, env? }`: your one vote on it (again replaces); → the counts |
| `DELETE /v1/recipes/{id}/vote` | sign-in | takes it back |
| `PATCH /v1/recipes/{id}` | owner, or admin | owner: `{ why?, version? }`; admin: also `{ hidden?, absorbedIn? }` (a version like 0.1.252, or empty to take the mark off) |
| `DELETE /v1/recipes/{id}` | owner, or admin | removes it, its votes and its reports |
| `POST /v1/recipes/{id}/report` | sign-in | `{ reason }` |

Reports on recipes come back from `GET /v1/admin/reports` as `{ id, recipeId, recipeName, uid, reason, createdAt }`.

vstenv signs in like StageRig (`POST /v1/session` with `googleCode`), adding
`"client": "vstenv"`: the Worker then uses vstenv's own Desktop client
(`GOOGLE_VSTENV_CLIENT_ID` / `GOOGLE_VSTENV_CLIENT_SECRET`) when those are
set, else StageRig's.

## Tables (D1; worker/schema.sql)

`sounds`, `stars`, `notes` (id, sound_id, uid, name, text, reply_to, created_at), `reports`, `admins`, `banned`, `recipes`, `recipe_votes`,
`email_users` (uid, name), `email_logins` (a code asked for, kept a day at most),
`checkins` (install hash, day, version, distro, the StageRig Sounds packs installed: `,pianos,orchestra,`, empty for none, NULL when not said), `library_state` (small facts: the newest release, a mail pause)
-- the fields above, in snake_case. `sounds.plugins` is the JSON array as
text; `recipes.settings` and `recipes.env` likewise. A report has either a
`sound_id` or a `recipe_id`; one on a note has the note's `sound_id` and a `note_id`.
