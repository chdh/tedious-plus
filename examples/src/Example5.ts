// Example for executing SQL scripts with Connection.sqlScript.execFile() and Connection.sqlScript.exec().

import path from 'node:path';
import {Connection} from "tedious-plus";
import {connectionConfig} from "./Config.ts";

async function main() {

   const tableName = "#temp5";
   const scriptPath = path.join(import.meta.dirname, "Example5.sql");

   await using conn = new Connection(connectionConfig);
   await conn.open();

   // Execute a script file.
   // The temporary table created in the first batch is visible in the following batches.
   // The messages of PRINT and RAISERROR are listed on the console.
   const batchCount = await conn.sqlScript.execFile(scriptPath, {
         variables: {tableName, minId: 2},
         onMessage: console.log });
   console.log(`${batchCount} batches executed.`);

   console.log("Resulting table:");
   console.log(await conn.queryRows(`select id, name from ${tableName} order by id`));

}

await main();
