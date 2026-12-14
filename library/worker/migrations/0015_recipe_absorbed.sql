-- The VST Environment version whose own fix makes a recipe unneeded, set by an
-- admin. Once that version can be installed the recipe leaves the Recipes page;
-- the app still offers it to anyone on an older version.
ALTER TABLE recipes ADD COLUMN absorbed_in TEXT NOT NULL DEFAULT '';
