-- SQL script for Example5.ts.
-- The batches are separated by GO lines.
-- The expressions ${...} are replaced by the values of the variables passed by Example5.ts.

create table ${tableName} (
   id    int          not null primary key,
   name  nvarchar(50) not null )
GO

insert into ${tableName} (id, name) values
   (1, 'one'),
   (2, 'two'),
   (3, 'three')
print 'Rows inserted: ' + cast(@@rowcount as varchar(10))
GO

-- A message that is sent immediately, e.g. for progress messages.
raiserror('Updating rows...', 0, 1) with nowait
update ${tableName} set name = upper(name) where id >= ${minId}
print 'Rows updated: ' + cast(@@rowcount as varchar(10))
