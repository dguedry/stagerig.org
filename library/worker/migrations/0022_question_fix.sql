-- A question the library asks by itself: "a fix is out, does it work now?".
-- `fix` is the VST Environment version with the fix ('' for a question an admin
-- wrote); `works` what they said: '' | 'yes' | 'no'.
ALTER TABLE compat_questions ADD COLUMN fix TEXT NOT NULL DEFAULT '';
ALTER TABLE compat_questions ADD COLUMN works TEXT NOT NULL DEFAULT '';
