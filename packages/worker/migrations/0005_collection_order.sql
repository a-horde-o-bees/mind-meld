-- Where each member keeps a collection in their own sidebar. Hand-written.
-- Null until the member first rearranges: such collections follow the placed ones, oldest first.

alter table "collection_member" add column "order" text;
