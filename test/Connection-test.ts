import {suite, test, before, after} from "node:test";
import * as NodeAssert from "node:assert";
import * as Tedious from "tedious";
import {Connection, type ArrayRow, type ObjectRow} from "../src/Index.ts";
import {assert, toBareObject} from "../src/utils/Utils.ts";
import {connectionConfig} from "./Config.ts";
import {assertType, type TypeEqual} from "./TestUtils.ts";
import "./ExitWatchdog.ts";

// Tests the basic functionality of the Connection class.
async function testBasic (conn: Connection) {
   const tempTableName = "#tempTediousPlusTestConnection";

   // Test execSql() without parameters.
   {  const sql = `
         drop table if exists ${tempTableName};
         create table ${tempTableName} (i int, s varchar(50));
         insert into ${tempTableName} values (1, 'abc'), (2, 'def');`;
      await conn.execSql(sql); }

   // Test execSql() with parameters.
   {  const sql1 = `insert into ${tempTableName} values (@p1, @p2)`;
      const params = {p1: 4, p2: null};
      await conn.execSql(sql1, {params});

      const sql2 = `insert into ${tempTableName} values (@a, @b)`;
      const paramValues = [3, "ghi"];
      await conn.execSql(sql2, {paramValues});

      const paramDefs = {
         p1: {type: Tedious.TYPES.Int, value: 5},
         p2: {type: Tedious.TYPES.NVarChar, value: "jkl"} };
      await conn.execSql(sql1, {paramDefs});

      const paramDefArray = [
         {name: "p1", type: Tedious.TYPES.Int, value: 6},
         {name: "p2", type: Tedious.TYPES.NVarChar, value: "mno"} ];
      await conn.execSql(sql1, {paramDefArray}); }

   // Test queryRows().
   {  const rows = await conn.queryRows(`select * from ${tempTableName} order by i`);
      assertType<TypeEqual<typeof rows, ObjectRow[]>>();
      const expectedRows = [
         {i: 1, s: "abc"},
         {i: 2, s: "def"},
         {i: 3, s: "ghi"},
         {i: 4, s: null},
         {i: 5, s: "jkl"},
         {i: 6, s: "mno"} ];
      const expectedRowsBare = expectedRows.map(toBareObject);
      NodeAssert.deepStrictEqual(rows, expectedRowsBare); }
   {  const rows = await conn.queryRows(`select * from ${tempTableName} order by i`, {rowType: "ArrayRow"});
      assertType<TypeEqual<typeof rows, ArrayRow[]>>();
      const expectedRows = [
         [1, "abc"],
         [2, "def"],
         [3, "ghi"],
         [4, null],
         [5, "jkl"],
         [6, "mno"] ];
      NodeAssert.deepStrictEqual(rows, expectedRows); }

   // Test queryScalar():
   {  const value = await conn.queryScalar(`select s from ${tempTableName} where i = 1`);
      assertType<TypeEqual<typeof value, any>>();
      assert(value === "abc"); }
   {  const value: string = await conn.queryScalar(`select s from ${tempTableName} where i = 1`, {dataType: "string"});
      assertType<TypeEqual<typeof value, string>>();
      assert(value === "abc"); }
   {  const value: string | null = await conn.queryScalar(`select s from ${tempTableName} where i = 1`, {dataType: "string|null"});
      assertType<TypeEqual<typeof value, string | null>>();
      assert(value === "abc"); }
   {  const value: string | null = await conn.queryScalar(`select s from ${tempTableName} where i = 0`, {dataType: "string|null"});
      assertType<TypeEqual<typeof value, string | null>>();
      assert(value === null); }
   {  const value = await conn.queryScalar(`select 1`, {dataType: "unknown"});
      assertType<TypeEqual<typeof value, unknown>>();
      assert(value === 1); }
   {  const expectedError = new Error(`The query returned no value or NULL, which does not match the data type "string".`);
      await NodeAssert.rejects(f, expectedError);
      async function f() {
         const _value = await conn.queryScalar(`select s from ${tempTableName} where i = 4`, {dataType: "string"});
         assertType<TypeEqual<typeof _value, string>>(); }}

   // Test queryIterator():
   {  const sql = `select * from ${tempTableName} order by i`;
      const iterator = conn.queryIterator(sql);
      let rowCount = 0;
      for await (const row of iterator) {
         assertType<TypeEqual<typeof row, ObjectRow>>();
         rowCount++;
         assert(row.i == rowCount);
         assert(row.s === ["abc", "def", "ghi", null, "jkl", "mno"][rowCount - 1]);
         assert(iterator.metadata.length == 2); }
      assert(rowCount == 6); }

   // Verify that the iterator returns the correct row type at compile-time.
   {  const iterator = conn.queryIterator("select 1", {rowType: "ArrayRow"});
      for await (const _row of iterator) {
         assertType<TypeEqual<typeof _row, ArrayRow>>(); }}

   // Test execSql() rowCount.
   {  const rowCount = await conn.execSql(`delete from ${tempTableName} where i <= 2`);
      assert(rowCount == 2); }

   // Clean up.
   await conn.execSql(`drop table ${tempTableName}`); }

// Tests Connection.bulkLoad().
// The basic bulk load functionality is already tested for ConnectionPromises.execBulkLoad().
async function testBulkLoad (conn: Connection) {
   const tempTableName = "#tempTediousPlusTestConnBulkLoad";

   // Create a table with nullable columns of the data types for which SQL Server reports "N" data types
   // in the column metadata (e.g. `IntN`), with `decimal` and `numeric` columns and with string and binary columns.
   {  const sql = `
         drop table if exists ${tempTableName};
         create table ${tempTableName} (
            id                   int not null,
            cTinyInt             tinyint,
            cSmallInt            smallint,
            cInt                 int,
            cBigInt              bigint,
            cReal                real,
            cFloat               float,
            cSmallMoney          smallmoney,
            cMoney               money,
            cSmallDateTime       smalldatetime,
            cDateTime            datetime,
            cBit                 bit,
            cDecimal             decimal(10, 2),
            cNumeric             numeric(5, 1),
            cVarChar             varchar(10),
            cNVarChar            nvarchar(10),
            cNChar               nchar(3),
            cNVarCharMax         nvarchar(max),
            cVarBinary           varbinary(4) );`;
      await conn.execSql(sql); }

   const longString = "x".repeat(5000);

   // Load all columns with array rows.
   {  const rows = [
         [1, 255, -32768, 2147483647, 1234567890123, 1.5, 2.25, 12.34, 123456.78,
            new Date("2024-01-02T03:04:00Z"), new Date("2024-01-02T03:04:05.500Z"), true, 12345678.9, 1234.5,
            "abc", "äöü€", "xyz", longString, Buffer.from([1, 2, 3])],
         [2, ...Array(18).fill(null)] ];
      const rowCount = await conn.bulkLoad(tempTableName, "*", rows);
      assert(rowCount == 2); }

   // Verify the loaded values.
   {  const rows = await conn.queryRows(`select * from ${tempTableName} order by id`);
      const expectedRows = [
         {  id:                  1,
            cTinyInt:            255,
            cSmallInt:           -32768,
            cInt:                2147483647,
            cBigInt:             "1234567890123",                       // (Tedious returns bigint values as strings)
            cReal:               1.5,
            cFloat:              2.25,
            cSmallMoney:         12.34,
            cMoney:              123456.78,
            cSmallDateTime:      new Date("2024-01-02T03:04:00Z"),
            cDateTime:           new Date("2024-01-02T03:04:05.500Z"),
            cBit:                true,
            cDecimal:            12345678.9,
            cNumeric:            1234.5,
            cVarChar:            "abc",
            cNVarChar:           "äöü€",
            cNChar:              "xyz",
            cNVarCharMax:        longString,
            cVarBinary:          Buffer.from([1, 2, 3]) },
         {  id:                  2,
            cTinyInt:            null,
            cSmallInt:           null,
            cInt:                null,
            cBigInt:             null,
            cReal:               null,
            cFloat:              null,
            cSmallMoney:         null,
            cMoney:              null,
            cSmallDateTime:      null,
            cDateTime:           null,
            cBit:                null,
            cDecimal:            null,
            cNumeric:            null,
            cVarChar:            null,
            cNVarChar:           null,
            cNChar:              null,
            cNVarCharMax:        null,
            cVarBinary:          null } ];
      const expectedRowsBare = expectedRows.map(toBareObject);
      NodeAssert.deepStrictEqual(rows, expectedRowsBare); }

   // Load a subset of the columns, given as a comma-separated list with column names that differ in case
   // from the table, with object rows that use the column names as specified.
   {  const rows = [{ID: 3, CINT: 33, cnvarchar: "def"}];                      // eslint-disable-line @typescript-eslint/naming-convention
      const rowCount = await conn.bulkLoad(tempTableName, "ID, CINT, cnvarchar", rows);
      assert(rowCount == 1); }

   // Load a subset of the columns, given as an array, with array rows.
   {  const rows = [[4, 4.5]];
      const rowCount = await conn.bulkLoad(tempTableName, ["id", "cDecimal"], rows);
      assert(rowCount == 1); }

   // Verify the values loaded into the column subsets.
   {  const rows = await conn.queryRows(`select id, cInt, cNVarChar, cDecimal from ${tempTableName} where id >= 3 order by id`);
      const expectedRows = [
         {id: 3, cInt: 33,   cNVarChar: "def", cDecimal: null},
         {id: 4, cInt: null, cNVarChar: null,  cDecimal: 4.5} ];
      const expectedRowsBare = expectedRows.map(toBareObject);
      NodeAssert.deepStrictEqual(rows, expectedRowsBare); }

   // An unknown column name rejects the promise.
   {  const promise = conn.bulkLoad(tempTableName, "id, xyz", [[5, 5]]);
      const expectedError = new Error(`Column "xyz" not found in table "${tempTableName}".`);
      await NodeAssert.rejects(promise, expectedError); }

   // Clean up.
   await conn.execSql(`drop table ${tempTableName}`); }

// Tests Connection.bulkLoad() with an identity column.
// For the data import, the identity values of the loaded rows must be kept.
async function testBulkLoadIdentity (conn: Connection) {
   const tempTableName = "#tempTediousPlusTestConnBulkLoadIdentity";

   // Create the target table.
   {  const sql = `
         drop table if exists ${tempTableName};
         create table ${tempTableName} (
            id                   int identity(1, 1) not null,
            s                    varchar(10) );`;
      await conn.execSql(sql); }

   // When the identity column is included in the column list, the identity values of the rows are kept.
   // `set identity_insert on` is not necessary.
   {  const rows = [[101, "a"], [102, "b"]];
      const rowCount = await conn.bulkLoad(tempTableName, "id, s", rows);
      assert(rowCount == 2); }
   {  const rows = await conn.queryRows(`select id, s from ${tempTableName} order by id`, {rowType: "ArrayRow"});
      NodeAssert.deepStrictEqual(rows, [[101, "a"], [102, "b"]]); }

   // When the identity column is not included in the column list, new identity values are generated.
   // They continue after the highest identity value loaded before.
   {  const rows = [["c"]];
      const rowCount = await conn.bulkLoad(tempTableName, "s", rows);
      assert(rowCount == 1); }
   {  const rows = await conn.queryRows(`select id, s from ${tempTableName} order by id`, {rowType: "ArrayRow"});
      NodeAssert.deepStrictEqual(rows, [[101, "a"], [102, "b"], [103, "c"]]); }

   // Clean up.
   await conn.execSql(`drop table ${tempTableName}`); }

// Verifies that a type argument without the corresponding `rowType` or `dataType` option is rejected at compile-time.
// This function is never called. It is only checked by the compiler and exported to avoid an "unused" error.
export async function testTypeArgWithoutOptions (conn: Connection) {
   // @ts-expect-error -- type argument without rowType option
   await conn.query<"ArrayRow">("select 1");
   // @ts-expect-error -- type argument without rowType option
   await conn.queryRows<"ArrayRow">("select 1");
   // @ts-expect-error -- type argument without dataType option
   await conn.queryScalar<"string">("select 'abc'");
   // @ts-expect-error -- type argument without rowType option
   void conn.queryIterator<"ArrayRow">("select 1"); }

suite("Connection", () => {
   const conn = new Connection(connectionConfig);
   before(() => conn.open());
   after(() => conn.close());
   test("basic functionality", () => testBasic(conn));
   test("bulk load", () => testBulkLoad(conn));
   test("bulk load with identity column", () => testBulkLoadIdentity(conn)); });
