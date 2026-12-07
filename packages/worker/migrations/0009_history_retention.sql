-- How long history is kept: days every run of changes is kept as made, then
-- days a day's changes are kept as one entry. A collection's owner sets it for
-- the collection; where both columns are null, a document follows the default
-- of the account that created it, and an account with no row follows the app's
-- (`history.ts`). Hand-written.

alter table "collection" add column "historyDetailDays" integer;
alter table "collection" add column "historySnapshotDays" integer;

create table "history_default" ("userId" text not null primary key references "user" ("id") on delete cascade, "detailDays" integer not null, "snapshotDays" integer not null);
