-- When a computer's compatibility report came, to the second: a report may be
-- replaced the same day (an app first opened after the morning's report), but
-- not more often than every few minutes. Rows from before have '' (replaceable).
ALTER TABLE compat ADD COLUMN at TEXT NOT NULL DEFAULT '';
