-- The set of colours an account sees other people's changes in (`appearance.ts`).
-- Hand-written.

alter table "appearance" add column "palette" text not null default 'standard';
