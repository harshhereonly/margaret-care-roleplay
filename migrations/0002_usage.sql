-- Characters of cloud speech made each day (UTC), so the voice can't use up the replies' allowance.
CREATE TABLE usage (day TEXT PRIMARY KEY, chars INTEGER NOT NULL);
