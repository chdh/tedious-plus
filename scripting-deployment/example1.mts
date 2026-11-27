import {Connection} from "tedious-plus";
import {connectionConfig} from "./config.mts";

await using conn = new Connection(connectionConfig);
await conn.open();
const rows = await conn.queryRows("select name from sys.databases");
console.log(rows);
