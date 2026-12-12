-- Nothing reads who created a collection, so the column goes. SQLite cannot
-- drop a column that is a foreign key, so the table is rebuilt. Dropping the
-- old table deletes its rows first, and with foreign keys on, as D1 always has
-- them, that cascades to every table that references it: their rows are copied
-- aside first and put back after. `defer_foreign_keys` would not help, since it
-- defers checks and not cascades. Hand-written.

create table "keep_collection_member" as select * from "collection_member";
create table "keep_collection_invite" as select * from "collection_invite";
create table "keep_collection_inviter" as select * from "collection_inviter";
create table "keep_document" as select * from "document";

create table "collection_new" ("id" text not null primary key, "name" text not null, "personalOf" text unique references "user" ("id") on delete cascade, "createdAt" integer not null, "historyDays" integer);
insert into "collection_new" ("id", "name", "personalOf", "createdAt", "historyDays")
  select "id", "name", "personalOf", "createdAt", "historyDays" from "collection";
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
