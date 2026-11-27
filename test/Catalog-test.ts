import {suite, test, before, after} from "node:test";
import * as NodeAssert from "node:assert";
import {Connection, type TableRef} from "../src/Index.ts";
import {toBareObject} from "../src/utils/Utils.ts";
import {connectionConfig} from "./Config.ts";
import "./ExitWatchdog.ts";

// The test tables. Each kind of table uses a different path for the catalog lookup.
const tempTableName          = "#tempTediousPlusTestCatalog";                   // temporary table
const localTableName         = "tediousPlusTestCatalog";                        // permanent table in the current database
const otherDbTableName       = "tempdb.dbo.tediousPlusTestCatalog";             // permanent table in another database
const noPkTableName          = "#tempTediousPlusTestCatalogNoPk";               // temporary table without a primary key
const specialTempTableName   = "[#tempTediousPlusTest]]Catalog]";               // temporary table with "]" in its name, quoted

// The primary key (c, a desc) has a different order than the columns.
const testTableColumnsSql    = "a int not null, b int null, c int not null, primary key (c, a desc)";

async function createTestTables (conn: Connection) {
   const sql = `
      drop table if exists ${tempTableName};
      create table ${tempTableName} (${testTableColumnsSql});
      drop table if exists dbo.${localTableName};
      create table dbo.${localTableName} (${testTableColumnsSql});
      drop table if exists ${otherDbTableName};
      create table ${otherDbTableName} (${testTableColumnsSql});
      drop table if exists ${noPkTableName};
      create table ${noPkTableName} (a int);
      drop table if exists ${specialTempTableName};
      create table ${specialTempTableName} (a int);`;
   await conn.execSql(sql); }

async function dropTestTables (conn: Connection) {
   const sql = `
      drop table if exists ${tempTableName};
      drop table if exists dbo.${localTableName};
      drop table if exists ${otherDbTableName};
      drop table if exists ${noPkTableName};
      drop table if exists ${specialTempTableName};`;
   await conn.execSql(sql); }

//--- resolveTable() -----------------------------------------------------------

async function verifyResolvedTable (conn: Connection, tableName: string, expectedQuotedName: string, expectedCatalogPrefix: string) {
   const table = await conn.catalog.resolveTable(tableName);
   NodeAssert.strictEqual(table.quotedName, expectedQuotedName);
   NodeAssert.strictEqual(table.catalogPrefix, expectedCatalogPrefix); }

// Tests the resolution of the different forms of table names.
async function testResolveTable (conn: Connection) {
   const dbName = await conn.queryScalar("select DB_NAME()", {dataType: "string"});

   // Table in the current database.
   {  const quotedName = `[dbo].[${localTableName}]`;
      await verifyResolvedTable(conn, localTableName, quotedName, "");
      await verifyResolvedTable(conn, `dbo.${localTableName}`, quotedName, "");
      await verifyResolvedTable(conn, `[dbo].[${localTableName}]`, quotedName, "");
      await verifyResolvedTable(conn, `DBO.${localTableName.toUpperCase()}`, quotedName, "");          // assumes a case-insensitive collation
      await verifyResolvedTable(conn, `[${dbName}].dbo.${localTableName}`, `[${dbName}].${quotedName}`, `[${dbName}].`); }

   // Table in another database.
   await verifyResolvedTable(conn, otherDbTableName, "[tempdb].[dbo].[tediousPlusTestCatalog]", "[tempdb].");

   // Temporary table.
   {  const quotedName = `tempdb..[${tempTableName}]`;
      await verifyResolvedTable(conn, tempTableName, quotedName, "tempdb.");
      await verifyResolvedTable(conn, `tempdb..${tempTableName}`, quotedName, "tempdb.");
      await verifyResolvedTable(conn, `TEMPDB.dbo.${tempTableName}`, quotedName, "tempdb."); }

   // Table name with "]".
   await verifyResolvedTable(conn, specialTempTableName, "tempdb..[#tempTediousPlusTest]]Catalog]", "tempdb."); }

// Tests the errors of resolveTable().
async function testResolveTableErrors (conn: Connection) {
   const catalog = conn.catalog;
   await NodeAssert.rejects(catalog.resolveTable("noSuchTableTediousPlus"), /No accessible user-defined table found/);
   await NodeAssert.rejects(catalog.resolveTable("sys.objects"), /No accessible user-defined table found/);                        // a view, not a table
   await NodeAssert.rejects(catalog.resolveTable("noSuchDbTediousPlus.dbo.t1"), /Database "noSuchDbTediousPlus" .* not found/);
   await NodeAssert.rejects(catalog.resolveTable("srv.db.dbo.t1"), /must not contain a server name/);
   await NodeAssert.rejects(catalog.resolveTable(`master..${tempTableName}`), /must not be qualified with a database other than tempdb/);
   await NodeAssert.rejects(catalog.resolveTable("a.b.c.d.e"), /Invalid table name/); }

//--- Primary key --------------------------------------------------------------

async function verifyPrimaryKeyColumns (conn: Connection, table: TableRef) {
   const expectedColumns = [
      {columnName: "c", isDescendingKey: false},
      {columnName: "a", isDescendingKey: true} ];
   const columns = await conn.catalog.getPrimaryKeyColumns(table);
   NodeAssert.deepStrictEqual(columns, expectedColumns.map(toBareObject));
   const sql = await conn.catalog.getPrimaryKeyColumnsSql(table);
   NodeAssert.strictEqual(sql, "[c], [a] desc"); }

// Tests getPrimaryKeyColumns() and getPrimaryKeyColumnsSql() for all kinds of tables.
async function testPrimaryKeyColumns (conn: Connection) {
   await verifyPrimaryKeyColumns(conn, tempTableName);
   await verifyPrimaryKeyColumns(conn, localTableName);
   await verifyPrimaryKeyColumns(conn, otherDbTableName);

   // With an already resolved table.
   const resolvedTable = await conn.catalog.resolveTable(otherDbTableName);
   await verifyPrimaryKeyColumns(conn, resolvedTable);

   // Table without a primary key.
   const columns = await conn.catalog.getPrimaryKeyColumns(noPkTableName);
   NodeAssert.deepStrictEqual(columns, []);
   const sql = await conn.catalog.getPrimaryKeyColumnsSql(noPkTableName);
   NodeAssert.strictEqual(sql, ""); }

//--- dropTable() --------------------------------------------------------------

async function testDropTable (conn: Connection) {
   const tableName = "#tempTediousPlusTestCatalogDrop";
   await conn.execSql(`create table ${tableName} (a int)`);
   await conn.catalog.dropTable(tableName);
   await NodeAssert.rejects(conn.catalog.dropTable(tableName));                 // the table no longer exists
   await conn.catalog.dropTable(tableName, true); }

//------------------------------------------------------------------------------

suite("Catalog", () => {
   const conn = new Connection(connectionConfig);
   before(async () => {
      await conn.open();
      await createTestTables(conn); });
   after(async () => {
      await dropTestTables(conn);
      await conn.close(); });
   test("resolveTable", () => testResolveTable(conn));
   test("resolveTable errors", () => testResolveTableErrors(conn));
   test("primary key columns", () => testPrimaryKeyColumns(conn));
   test("dropTable", () => testDropTable(conn)); });
