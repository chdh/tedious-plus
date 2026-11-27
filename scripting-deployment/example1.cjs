const {Connection}       = require("tedious-plus");
const {connectionConfig} = require("./config.mts");

async function main() {
   await using conn = new Connection(connectionConfig);
   await conn.open();
   const rows = await conn.queryRows("select name from sys.databases");
   console.log(rows);
}

main();
