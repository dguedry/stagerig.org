# The community library's backend

Firebase holds the library: Firestore for the index, Storage for the sound
files, Google sign-in for sharing. The data model is [SCHEMA.md](SCHEMA.md);
the public page is [../library.html](../library.html) with its
[library.js](../library.js). This folder is the rules that keep the data
honest, and their tests.

| | |
|---|---|
| `firestore.rules` | Who may read and write which document, and what a sound must look like |
| `storage.rules` | Who may upload a sound file (signed in, not banned, under 1 MB, JSON) |
| `firestore.indexes.json` | Empty: the page filters on one field and sorts on the client, so no composite index is needed |
| `firebase.json`, `.firebaserc` | The emulator's ports, and the project (the demo one; see below) |
| `test-rules.mjs` | Every rule, checked against the emulator |
| `seed.mjs` | A few sounds for trying the page locally |

## Try it locally

Needs node, Java and the Firebase CLI (`npm install -g firebase-tools`).

```sh
cd library
npm install
firebase emulators:exec --project demo-stagerig "node test-rules.mjs"     # the rules tests
```

To use the page against the emulator:

```sh
firebase emulators:start --project demo-stagerig &      # Auth 9099, Firestore 8080, Storage 9199, UI 4000
node seed.mjs                                            # or: node seed.mjs ~/.config/StageRig/My\ sounds/*.stagerig-sound
cd .. && python3 -m http.server 8000
```

Then open <http://localhost:8000/library.html?emulator>. The page talks to the
emulator when its address has `?emulator` or its host is `localhost` (add
`?live` to a localhost address to use the real project instead). The sign-in
emulator lets you make up any Google account; to be an admin, open the
Emulator UI at <http://localhost:4000>, find your uid under Authentication and
add an empty document `admins/{uid}` in Firestore.

If something else already listens on port 8080, pass the Firestore emulator's
port in the address instead, `library.html?emulator=8081`, and run the
emulator with a copy of `firebase.json` that says that port (the test and the
seed script follow the `FIRESTORE_EMULATOR_HOST` that `emulators:exec` sets,
so they need nothing more). `demo-` projects need no Firebase account.

## Going live

The real Firebase project does not exist yet. When it does:

1. Make it in the [Firebase console](https://console.firebase.google.com/):
   Firestore (production mode), Storage, Authentication with the Google
   provider, and a Web app. Add `stagerig.org` under Authentication >
   Settings > Authorized domains.
2. Put its id in `.firebaserc` in place of `demo-stagerig`, or deploy with
   `--project`:

   ```sh
   cd library
   firebase login
   firebase deploy --only firestore:rules,storage --project YOUR_PROJECT_ID
   ```

   (`firestore:rules` also sends `firestore.indexes.json`; there are none.)
3. Copy the web app's config into the top of `../library.js` in place of the
   `YOUR_...` placeholders (apiKey, authDomain, projectId, storageBucket,
   appId). None of these is a secret.
4. Let the page fetch files from the bucket, so a download is saved under the
   sound's name (without this the page falls back to opening the file's
   address, which still downloads it):

   ```sh
   cat > cors.json <<'JSON'
   [{"origin": ["https://stagerig.org"], "method": ["GET"], "maxAgeSeconds": 3600}]
   JSON
   gsutil cors set cors.json gs://YOUR_PROJECT_ID.firebasestorage.app
   ```
5. Make yourself an admin: in the console, Firestore, add an empty document
   `admins/{your uid}` (the uid is under Authentication once you have signed
   in on the page). Nothing else can.
6. StageRig itself reads and writes the same project over Firebase's REST
   APIs; its build needs the same project id and API key.

## What the rules decide

`SCHEMA.md` says it in one sentence each. In short: anyone reads the sounds
that are not hidden; a Google sign-in may share one, with exactly the fields
listed and `licence` always `CC0-1.0`; the sharer may change its name, kind
and sentence or remove it; anyone may count one download at a time; admins
(an `admins/{uid}` document, made only in the console) hide and show sounds,
read reports and ban and unban; a banned user (`banned/{uid}`) cannot share.
Two details the one-liners leave out: `about` and `stagerigVersion` may be
absent on create (the app leaves an empty `about` out of its files), and
admins may read the `banned` collection, which the admin panel's Unban
buttons need.
