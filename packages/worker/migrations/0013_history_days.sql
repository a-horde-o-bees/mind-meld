-- How long history is kept is one number of days; how it is thinned within
-- them is the Worker's (`thinningFor` in `history.ts`). Each setting becomes
-- the whole span its two periods covered, up to the most allowed. A collection
-- with neither set still follows its creators' defaults. Hand-written.

alter table "collection" add column "historyDays" integer;
update "collection" set "historyDays" = min("historyDetailDays" + "historySnapshotDays", 3650)
  where "historyDetailDays" is not null and "historySnapshotDays" is not null;
alter table "collection" drop column "historyDetailDays";
alter table "collection" drop column "historySnapshotDays";

create table "history_default_new" ("userId" text not null primary key references "user" ("id") on delete cascade, "days" integer not null);
insert into "history_default_new" ("userId", "days") select "userId", min("detailDays" + "snapshotDays", 3650) from "history_default";
drop table "history_default";
alter table "history_default_new" rename to "history_default";
