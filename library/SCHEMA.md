# The community library's data

Firebase: Firestore holds the index, Storage the files. StageRig (C++, over
Firebase's REST APIs) and the web page (library.html, the Firebase JS SDK)
both read and write exactly this. Anyone may read; sharing needs a Google
sign-in; everything shared is CC0.

## Firestore

`sounds/{id}` -- one ready sound (a `.stagerig-sound` file). `id` is the
Firestore auto id.

| field | type | set by | meaning |
|---|---|---|---|
| `name` | string, 1-60 | uploader | as the menu lists it |
| `kind` | string | uploader | one of StageRig's twelve kinds (SfzSynth::categories), in this order: Pianos & Keys, Organs, Guitars, Bass, Strings, Woodwinds, Brass, Mallets & Bells, Drums & Percussion, Synths, Voices, Other |
| `about` | string, 0-300 | uploader | a sentence |
| `plugins` | array of {`name`, `format`, `maker`, `id`} | uploader | every plugin the sound plays through (instruments and effects, stand-ins left out), so a browser can see what it needs before downloading. `id` is the plugin's file or identifier as StageRig knows it (an LV2 URI, a VST3 path, an SFZ file's name), so StageRig can tell whether it has it without a scan; optional, absent in early entries |
| `file` | string | uploader | Storage path: `sounds/{id}.stagerig-sound` |
| `size` | int | uploader | bytes |
| `uploaderUid` | string | uploader | == request.auth.uid |
| `uploaderName` | string | uploader | Google display name (first name and initial is enough); shown as "shared by" |
| `licence` | string | uploader | always `CC0-1.0` |
| `stagerigVersion` | string | uploader | the StageRig that saved it, e.g. `0.1.108` |
| `createdAt` | timestamp | uploader | serverTimestamp |
| `downloads` | int | anyone | incremented by 1 on download (the only field anyone may write) |
| `stars` | int | -- | kept by a Cloud Function later; 0 for now |
| `hidden` | bool | admin | true: shown to nobody but admins |

`songs/{id}` -- slice 2 (a sound per part, tempo, charts). Not yet.

`reports/{id}`: `{ target: "sounds/{id}", uid, reason (string, 1-300), createdAt }`.
Create needs sign-in; only admins read.

`admins/{uid}`: `{}`. Exists == this user is an admin. Only the Firebase
console writes it.

`banned/{uid}`: `{ reason }`. Written by admins; a banned user cannot create.

## Storage

`sounds/{id}.stagerig-sound` -- the file; `contentType: application/json`;
at most 1 MB (a sound is a few KB; a megabyte is a plugin state gone wrong).
Read: anyone. Write: signed in, not banned, and `{id}` must be a sounds doc
the writer owns (the app creates the document first, then uploads to its id),
or the upload comes first and the document within the same minute -- rules
cannot see across, so the file rule only checks auth, size and type; a file
with no document is unreachable and swept by the admin page.

## Rules in one sentence each

- sounds: read where !hidden or admin; create where signed in, not banned,
  uploaderUid == auth.uid, fields as above; update: owner may change
  name/kind/about; anyone may increment downloads by exactly 1; admin may set
  hidden; delete: owner or admin.
- reports: create where signed in; read/update/delete admin.
- admins: read own doc (to know you are one); no client writes.
- banned: read own; admin writes.

## Emulator

`firebase emulators:start` in this folder (firebase.json) runs Auth 9099,
Firestore 8080, Storage 9199, with project `demo-stagerig` (a demo- project
needs no account). StageRig uses it when `STAGERIG_LIBRARY_EMULATOR=1`.
