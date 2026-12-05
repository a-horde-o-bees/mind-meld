-- Hand-written, following better-auth's 1.7 upgrade guide. Versions 1.7.0 to
-- 1.7.2 gave "account" a required "issuer" column; 1.7.3 stopped writing it,
-- so with the column left in place no account could be created. The index
-- goes first because a column cannot be dropped while an index names it.

drop index "account_issuer_accountId_uidx";

alter table "account" drop column "issuer";
