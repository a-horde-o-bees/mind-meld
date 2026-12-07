-- How the app looks to one account, wherever it signs in. `diffMark` is how
-- what a change put in and took out is marked in a document's history; an account with no
-- row sees the app's default (`appearance.ts`). Hand-written.

create table "appearance" ("userId" text not null primary key references "user" ("id") on delete cascade, "diffMark" text not null);
