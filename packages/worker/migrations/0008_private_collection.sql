-- Every account's own collection is named Private and cannot be renamed.
update "collection" set "name" = 'Private' where "personalOf" is not null;
