# tedious-plus

This package provides promises, an `AsyncIterator`, data export and import, execution of SQL scripts, and conveniences for
[Tedious](https://github.com/tediousjs/tedious), the SQL Server driver for Node.js.

This is an unofficial add-on package. It is not affiliated with the Tedious project.

**NPM package:** [tedious-plus](https://www.npmjs.com/package/tedious-plus)<br>
**Status:** Early version. The API is incomplete and may change.<br>
**Requirements:** Node.js 26.8 or later.

## Features

Implemented so far:

- **`Connection`:** A wrapper class for a Tedious connection with promise-based methods:
  - `execSql()` for SQL code that does not return a result set.
  - `query()`, `queryRows()` and `queryScalar()` for queries whose result is buffered in memory.
  - `queryIterator()` for processing large result sets row by row with a `for await` loop.
- **Data export and import** (`conn.transfer`): `exportQuery()` and `exportTable()` for exporting a query result or
  a table into a JSON Lines (JSONL) file or into an entry of a ZIP archive, and `importTable()` for importing
  such a file into a table.
- **SQL scripts** (`conn.sqlScript`): `exec()` and `execFile()` for executing SQL scripts that were written for
  SSMS / sqlcmd (with `GO` as the delimiter) or for SQL Workbench/J (with `;` as the delimiter). Optionally, scripts
  can contain JavaScript expressions `${...}`, as in template literals. Error messages contain the line number
  in the script.
- **Catalog functions** (`conn.catalog`): Resolving table names, querying the primary key of a table
  and dropping tables.
- **SQL parameters:** Parameters can be passed as an object (e.g. `{params: {id: 123}}`) or as an array
  of values. The SQL data types are derived from the values. Alternatively, full parameter definitions
  with explicit data types can be passed.
- **Row formats:** Result rows can be returned as objects, arrays, `Map`s or in the original Tedious format.
- **`ConnectionPromises`:** Promisified versions of the Tedious `Connection` methods `connect()`, `close()`,
  `execSql()` and `execSqlBatch()`.
- Support for `await using` declarations, to close connections and terminate iterations automatically.

Planned:

- Promisified versions of the remaining database operations that a typical application needs.
- More utility and convenience functions.
- A connection pool.

## Usage

```ts
import {type ConnectionConfiguration} from "tedious";
import {Connection} from "tedious-plus";

const connectionConfig: ConnectionConfiguration = {
   server: "localhost",
   authentication: {
      type: "default",
      options: {userName: "myUser", password: "myPassword"}
   },
   options: {database: "myDatabase"}
};

await using conn = new Connection(connectionConfig);
await conn.open();
const iterator = conn.queryIterator("select name from sys.databases");
for await (const row of iterator) {
   console.log(row);
}
```

SQL parameters and a single result value:

```ts
await conn.execSql("insert into t1 (id, name) values (@id, @name)",
   {params: {id: 123, name: "abc"}});
const name = await conn.queryScalar("select name from t1 where id = @id",
   {params: {id: 123}, dataType: "string"});
```

Export of a query result and of a table into JSONL files, and import of a table:

```ts
await conn.transfer.exportQuery("select * from t1 where id < 1000",
   {output: {type: "file", path: "t1.jsonl"}});
await conn.transfer.exportTable("dbo.t2",
   {output: {type: "file", path: "t2.jsonl"}});
await conn.transfer.importTable("dbo.t3",
   {input: {type: "file", path: "t2.jsonl"}});
```

Execution of SQL scripts, with the messages of `PRINT` statements listed on the console:

```ts
await conn.sqlScript.execFile("scripts/create.sql", {onMessage: console.log});
await conn.sqlScript.execFile("scripts/update.sql", {delimiter: ";", variables: {schema: "dbo"}});
```

The batches of a script run in the scope of the session, so local temporary tables (`#tmp`) persist from one batch
to the next. The execution stops after the first batch that fails, unlike in SSMS. The script is not executed within
a transaction. `set xact_abort on` is recommended for scripts that use transactions.

More examples can be found in the [examples](https://github.com/chdh/tedious-plus/tree/main/examples) directory.

## Scripting

JavaScript scripts that use `tedious-plus` can be deployed together with all their dependencies as a single ZIP file,
without a `node_modules` directory. A small module loader makes Node.js load the packages directly from
the ZIP file. This is useful for running database scripts on machines where no `npm install` should be
done. See the [scripting-deployment](https://github.com/chdh/tedious-plus/tree/main/scripting-deployment)
directory for details.

## Modules

<!-- API-MODULES:START -->

| Module | Description |
| ------ | ------ |
| [AsyncRowIterator](https://github.com/chdh/tedious-plus/wiki/AsyncRowIterator) | This module provides an `AsyncIterator` for reading the result rows of a Tedious `Request`. |
| [Connection](https://github.com/chdh/tedious-plus/wiki/Connection) | This module provides an enhanced `Connection` for communicating with the database server. |
| [ConnectionPromises](https://github.com/chdh/tedious-plus/wiki/ConnectionPromises) | Promisified wrappers for the methods of the Tedious `Connection` class. |
| [connExt/Catalog](https://github.com/chdh/tedious-plus/wiki/connExt.Catalog) | Catalog functions for tables, e.g. for resolving table names and querying primary keys. |
| [connExt/DataTransfer](https://github.com/chdh/tedious-plus/wiki/connExt.DataTransfer) | Data transfer functions, e.g. for exporting query results and tables, and for importing tables. |
| [connExt/SqlScript](https://github.com/chdh/tedious-plus/wiki/connExt.SqlScript) | Execution of SQL scripts. |
| [dataTransfer/ExportMain](https://github.com/chdh/tedious-plus/wiki/dataTransfer.ExportMain) | Main module for database data export. It provides the export options and the main export function. |
| [dataTransfer/ImportMain](https://github.com/chdh/tedious-plus/wiki/dataTransfer.ImportMain) | Main module for database data import. It provides the import options and the main import function. |
| [Index](https://github.com/chdh/tedious-plus/wiki/Index) | Main package exports. |
| [utils/TediousUtils](https://github.com/chdh/tedious-plus/wiki/utils.TediousUtils) | Types and utility functions for result set rows, metadata, value data types, SQL parameters and bulk load. |
| [utils/Utils](https://github.com/chdh/tedious-plus/wiki/utils.Utils) | General utilities for this package. |

<!-- API-MODULES:END -->

## Implementation notes

- **`AsyncRowIterator`:** Reads the result rows of a Tedious `Request` with a `for await` loop.
  The request is paused when the rows are processed more slowly than they arrive, and canceled when the
  loop is exited early.
- A fatal connection error does not crash the process, even when the application has not registered
  an `error` listener.
- **SQL scripts:** The delimiters are detected by a small lexer, not by an SQL parser. It only recognizes string
  literals, quoted identifiers and comments, in which delimiters are ignored. Syntax errors are reported by the server.
- The reasons for the design decisions of some features are recorded in the
  [design notes](https://github.com/chdh/tedious-plus/tree/main/doc/design).

<b>API layers:</b>

The API of this package is organized in layers. Each layer builds on the layer below it.
The layers can be combined, and the Tedious API can still be used directly where needed.

- **`Connection`** (highest layer): A class that wraps a Tedious connection and provides
  convenient methods. Further functions are grouped by topic in the connection extensions
  `conn.catalog`, `conn.transfer` and `conn.sqlScript`. Most applications will only need this layer.
- **`ConnectionPromises`**: Promisified functions for a Tedious `Connection`, e.g. `connect()`,
  `execSql()` and `execSqlIterator()`. They take Tedious `Connection` and `Request` objects as
  parameters.
- **`AsyncRowIterator`** (lowest layer): An `AsyncIterator` for the result rows of a Tedious `Request`.
