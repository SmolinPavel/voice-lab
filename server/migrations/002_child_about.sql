-- What the parent tells the agent about the child: interests, friends, what to avoid.
ALTER TABLE children ADD COLUMN about text NOT NULL DEFAULT '';
