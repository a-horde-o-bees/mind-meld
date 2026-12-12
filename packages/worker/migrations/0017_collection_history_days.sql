-- Every collection says how many days its documents keep their history, and
-- an account's default is only what a collection it creates starts with. A
-- collection with no number takes one: a personal collection its owner's
-- default where they set one, any other the app's 365 days
-- (`DEFAULT_HISTORY_DAYS` in `history.ts`), since nothing records who created
-- it. SQLite cannot make a column not null in place, so the table is rebuilt
-- as in 0015: the rows of every table that cascades from it are copied aside
-- first and put back after. Hand-written.

create table "keep_collection_member" as select * from "collection_member";
create table "keep_collection_invite" as select * from "collection_invite";
create table "keep_collection_inviter" as select * from "collection_inviter";
create table "keep_document" as select * from "document";

create table "collection_new" ("id" text not null primary key, "name" text not null, "personalOf" text unique references "user" ("id") on delete cascade, "createdAt" integer not null, "historyDays" integer not null);
insert into "collection_new" ("id", "name", "personalOf", "createdAt", "historyDays")
  select c."id", c."name", c."personalOf", c."createdAt",
    coalesce(c."historyDays", (select d."days" from "history_default" d where d."userId" = c."personalOf"), 365)
  from "collection" c;
drop table "collection";
alter table "collection_new" rename to "collection";

insert into "collection_member" ("collectionId", "userId", "role", "order")
  select "collectionId", "userId", "role", "order" from "keep_collection_member";
insert into "collection_invite" ("collectionId", "email", "role", "createdAt")
  select "collectionId", "email", "role", "createdAt" from "keep_collection_invite";
insert into "collection_inviter" ("collectionId", "email", "userId", "invitedAt")
  select "collectionId", "email", "userId", "invitedAt" from "keep_collection_inviter";
insert into "document" ("room", "collectionId", "createdBy", "bytes")
  select "room", "collectionId", "createdBy", "bytes" from "keep_document";

drop table "keep_collection_member";
drop table "keep_collection_invite";
drop table "keep_collection_inviter";
drop table "keep_document";
