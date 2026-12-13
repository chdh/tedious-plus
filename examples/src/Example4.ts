// Example for data export/import with exportTable() and importTable().

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Connection} from "tedious-plus";
import {connectionConfig} from "./Config.ts";

async function main() {

   const tempDirPrefix = path.join(os.tmpdir(), "tedious-plus-example4-");
   const tempDir = await fs.mkdtemp(tempDirPrefix);
   const filePath = path.join(tempDir, "example4.jsonl");
   const tableName = "#temp4";

   await using conn = new Connection(connectionConfig);
   await conn.open();

   // Create a user-defined local table that we can export.
   await conn.catalog.dropTable(tableName, true);
   await conn.execSql(`
         create table ${tableName} (
            i      int not null primary key,
            s      varchar(50),
            rowVer rowVersion );
         insert into ${tableName} (i, s) values
            (1, 'one'),
            (2, 'two'),
            (3, 'three');
   `);

   // Export the table.
   await conn.transfer.exportTable(tableName, {
         output: {type: "file", path: filePath} });
   console.log(`Export file written to "${tempDir}".`);

   // Delete the table content.
   await conn.execSql(`
      delete from ${tableName}
   `);

   // Re-import the content.
   await conn.transfer.importTable(tableName, {
         input: {type: "file", path: filePath} });
   console.log(await conn.queryRows(`select i, s from ${tableName} order by i`));

   // Drop the table.
   await conn.catalog.dropTable(tableName);

}

await main();
