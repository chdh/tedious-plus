import {suite, test, before, after} from "node:test";
import * as NodeAssert from "node:assert";
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import {Connection} from "../src/Index.ts";
import {assert} from "../src/utils/Utils.ts";
import {connectionConfig} from "./Config.ts";
import "./ExitWatchdog.ts";

// Writes a text file with one line for each element of `lines`.
async function writeLines (filePath: string, lines: string[]) {
   const content = lines.map(line => line + "\n").join("");
   await NodeFs.writeFile(filePath, content, "utf8"); }

//--- Round trip ---------------------------------------------------------------

// Creates a table with one column for each data type supported by the import.
// The identity values have a gap (1, 3), so that it can be verified that they are kept by the import.
// The rowversion column is the last column. It is omitted by exportTable() and gets new values by the import.
async function createRoundTripTestTable (conn: Connection, tableName: string) {
   const sql = `
      drop table if exists ${tableName};
      create table ${tableName} (
         id                   int identity(1, 1)   not null primary key,
         colBit               bit                  null,
         colTinyint           tinyint              null,
         colSmallint          smallint             null,
         colInt               int                  null,
         colBigint            bigint               null,
         colBigintNotNull     bigint               not null default 0,
         colDecimal           decimal(10, 2)       null,
         colNumeric           numeric(5, 1)        null,
         colFloat             float                null,
         colReal              real                 null,
         colMoney             money                null,
         colSmallmoney        smallmoney           null,
         colVarchar           varchar(10)          null,
         colNvarchar          nvarchar(20)         null,
         colNchar             nchar(3)             null,
         colUniqueidentifier  uniqueidentifier     null,
         colDatetime          datetime             null,
         colDatetimeNotNull   datetime             not null default '2000-01-01',
         colSmalldatetime     smalldatetime        null,
         colDate              date                 null,
         colTime              time(3)              null,
         colDatetime2         datetime2(3)         null,
         colDatetimeoffset    datetimeoffset(3)    null,
         colBinary            binary(4)            null,
         colVarbinary         varbinary(10)        null,
         colDefault           int                  null default 5,
         colRowversion        rowversion );
      insert into ${tableName} (
         colBit, colTinyint, colSmallint, colInt, colBigint, colBigintNotNull,
         colDecimal, colNumeric, colFloat, colReal, colMoney, colSmallmoney,
         colVarchar, colNvarchar, colNchar, colUniqueidentifier,
         colDatetime, colDatetimeNotNull, colSmalldatetime, colDate, colTime, colDatetime2, colDatetimeoffset,
         colBinary, colVarbinary, colDefault)
      values (
         1, 255, -32768, 2147483647, 9007199254740993, -9007199254740993,
         12345678.9, 1234.5, 1.5, 2.25, 123456.78, 12.34,
         'abc', N'äb"c€', N'xyz', '6F9619FF-8B86-D011-B42D-00C04FC964FF',
         '2026-11-16T12:34:56.500', '2026-11-16T12:34:56.500', '2026-11-16T12:34:00', '2026-11-16', '12:34:56.789',
         '2026-11-16T12:34:56.789', '2026-11-16T12:34:56.789+02:00',
         0x01020304, 0x0102ABFF, 7);
      insert into ${tableName} (colDefault) values (null);
      insert into ${tableName} (colDefault) values (null);
      delete from ${tableName} where id = 2;`;
   await conn.execSql(sql); }

// Returns the rows of the round trip test table as arrays, without the rowversion column.
async function queryRoundTripRows (conn: Connection, tableName: string) : Promise<unknown[][]> {
   const rows = await conn.queryRows(`select * from ${tableName} order by id`, {rowType: "ArrayRow"});
   return rows.map(row => row.slice(0, -1)); }

// Exports a table with exportTable(), deletes its rows, imports them again with importTable() and verifies
// that the table content is unchanged. This tests the value conversion of all supported data types,
// the identity values, and that NULL values are kept instead of being replaced by the column default.
async function testRoundTrip (conn: Connection, tempDir: string, rowShape: "object" | "array", fileType: "file" | "zip") {
   const tableName = "#tempTediousPlusTestImportRoundTrip";
   await createRoundTripTestTable(conn, tableName);
   const rowsBefore = await queryRoundTripRows(conn, tableName);
   const fileName = `roundTrip-${rowShape}.${fileType == "zip" ? "zip" : "jsonl"}`;
   const filePath = NodePath.join(tempDir, fileName);
   const fileOptions =
      (fileType == "file") ? {type: "file", path: filePath} as const :
      {type: "zip", zipPath: filePath, entryName: "table.jsonl"} as const;
   const exportRowCount = await conn.transfer.exportTable(tableName, {
      format: {type: "jsonl", rowShape},
      output: fileOptions });
   assert(exportRowCount == 2);
   await conn.execSql(`delete from ${tableName}`);
   const importRowCount = await conn.transfer.importTable(tableName, {
      input: fileOptions });
   assert(importRowCount == 2);
   const rowsAfter = await queryRoundTripRows(conn, tableName);
   NodeAssert.deepStrictEqual(rowsAfter, rowsBefore);
   await conn.catalog.dropTable(tableName); }

//--- Hand-written files -------------------------------------------------------

async function createValuesTestTable (conn: Connection, tableName: string) {
   const sql = `
      drop table if exists ${tableName};
      create table ${tableName} (
         id                   int                  not null,
         cDatetime2           datetime2(3)         null,
         cDate                date                 null,
         cTime                time(3)              null,
         cBigint              bigint               null,
         cVarbinary           varbinary(10)        null );`;
   await conn.execSql(sql); }

// Tests the import of hand-written JSONL files with value representations that differ from those of the export:
// Date/time values without a time zone (interpreted as UTC), with a time zone offset, with more than 3 fraction digits,
// with a year below 100 and without seconds, `bigint` values as numbers, hex digits in upper case, omitted keys,
// comment lines and blank lines, and object lines after an array header line.
async function testHandWrittenValues (conn: Connection, tempDir: string) {
   const tableName = "#tempTediousPlusTestImportValues";
   await createValuesTestTable(conn, tableName);

   // Object lines.
   {  const filePath = NodePath.join(tempDir, "handWrittenObjects.jsonl");
      await writeLines(filePath, [
         `// Hand-written test data`,
         `{"id": 1, "cDatetime2": "2026-11-16T12:34:56", "cDate": "0050-01-02", "cTime": "01:02", "cBigint": 123, "cVarbinary": null}`,
         ``,
         `{"id": 2, "cDatetime2": "2026-11-16T12:34:56.7891234+02:00", "cTime": "23:59:59.5", "cBigint": {"$bigint": "-9007199254740993"}, "cVarbinary": "ABff"}`,
         `{"id": 3, "cDatetime2": "2026-11-16T12:34-01:30", "cDate": "2026-11-16"}` ]);
      const rowCount = await conn.transfer.importTable(tableName, {input: {type: "file", path: filePath}});
      assert(rowCount == 3); }

   // Array header line, followed by an array line and an object line.
   {  const filePath = NodePath.join(tempDir, "handWrittenArrays.jsonl");
      await writeLines(filePath, [
         `["id", "cBigint", "cDatetime2"]`,
         `[4, {"$bigint": "4"}, "2026-11-16"]`,
         `{"id": 5, "cBigint": 5}` ]);
      const rowCount = await conn.transfer.importTable(tableName, {input: {type: "file", path: filePath}});
      assert(rowCount == 2); }

   // Verify the imported values. (Tedious returns bigint values as strings.)
   {  const rows = await conn.queryRows(`select * from ${tableName} order by id`, {rowType: "ArrayRow"});
      const expectedRows = [
         [1, new Date("2026-11-16T12:34:56.000Z"), new Date("0050-01-02T00:00:00Z"), new Date("1970-01-01T01:02:00.000Z"), "123",               null],
         [2, new Date("2026-11-16T10:34:56.789Z"), null,                             new Date("1970-01-01T23:59:59.500Z"), "-9007199254740993", Buffer.from([0xAB, 0xFF])],
         [3, new Date("2026-11-16T14:04:00.000Z"), new Date("2026-11-16T00:00:00Z"), null,                                 null,                null],
         [4, new Date("2026-11-16T00:00:00.000Z"), null,                             null,                                 "4",                 null],
         [5, null,                                 null,                             null,                                 "5",                 null] ];
      NodeAssert.deepStrictEqual(rows, expectedRows); }

   await conn.catalog.dropTable(tableName); }

// Tests that an invalid value fails the import with an error message that contains the column name and the
// line number, counting comment lines and blank lines, and that no rows are imported in that case.
// The invalid date (February 30) would be silently rolled over into March by the JavaScript `Date`.
async function testInvalidValue (conn: Connection, tempDir: string) {
   const tableName = "#tempTediousPlusTestImportInvalid";
   await createValuesTestTable(conn, tableName);
   const filePath = NodePath.join(tempDir, "invalidValue.jsonl");
   await writeLines(filePath, [
      `// Line 1 is a comment, line 3 is blank.`,
      `{"id": 1, "cDate": "2026-02-28"}`,
      ``,
      `{"id": 2, "cDate": "2026-02-30"}` ]);
   const promise = conn.transfer.importTable(tableName, {input: {type: "file", path: filePath}});
   const expectedError = new Error(`Invalid value for column "cDate" at line 4: Date/time component out of range.`);
   await NodeAssert.rejects(promise, expectedError);
   const rowCount = await conn.queryScalar(`select count(*) from ${tableName}`, {dataType: "number"});
   assert(rowCount == 0);
   await conn.catalog.dropTable(tableName); }

//------------------------------------------------------------------------------

suite("Import", () => {
   const conn = new Connection(connectionConfig);
   let tempDir: NodeFs.DisposableTempDir | undefined;
   function getTempDirPath() : string {
      assert(tempDir !== undefined, "The temporary directory has not been created.");
      return tempDir.path; }
   before(async () => {
      const tempDirPrefix = NodePath.join(NodeOs.tmpdir(), "tedious-plus-test-");
      tempDir = await NodeFs.mkdtempDisposable(tempDirPrefix);
      await conn.open(); });
   after(async () => {
      try {
         await conn.close(); }
       finally {
         await tempDir?.remove(); }});
   test("round trip with object rows and file", () => testRoundTrip(conn, getTempDirPath(), "object", "file"));
   test("round trip with array rows and ZIP archive", () => testRoundTrip(conn, getTempDirPath(), "array", "zip"));
   test("hand-written values", () => testHandWrittenValues(conn, getTempDirPath()));
   test("invalid value", () => testInvalidValue(conn, getTempDirPath())); });
