// Example for data export with exportTable().

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Connection} from "tedious-plus";
import {connectionConfig} from "./Config.ts";

async function main() {

   const tempDirPrefix = path.join(os.tmpdir(), "tedious-plus-example4-");
   const tempDir = await fs.mkdtemp(tempDirPrefix);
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
   const filePath = path.join(tempDir, "example4.jsonl");
   await conn.transfer.exportTable(tableName, {
         output: {type: "file", path: filePath} });

   // Drop the table.
   await conn.catalog.dropTable(tableName);

   console.log(`Export file written to "${tempDir}".`);

}

await main();
