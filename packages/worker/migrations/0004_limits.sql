-- Rate-limit counters, and who created each collection and document so the
-- per-account caps have someone to count against. Hand-written.

create table "rate_limit" ("key" text not null primary key, "count" integer not null, "resetAt" integer not null);

create index "rate_limit_resetAt_idx" on "rate_limit" ("resetAt");

alter table "collection" add column "createdBy" text references "user" ("id") on delete set null;

create index "collection_createdBy_idx" on "collection" ("createdBy");

alter table "document" add column "createdBy" text references "user" ("id") on delete set null;

create index "document_createdBy_idx" on "document" ("createdBy");
