import {suite, test, before, after} from "node:test";
import * as NodeAssert from "node:assert";
import * as NodeTimersPromises from "node:timers/promises";
import * as Tedious from "tedious";
import {ConnectionPromises, type ArrayRow, type ObjectRow} from "../src/Index.ts";
import {assert, toBareObject} from "../src/utils/Utils.ts";
import {dummyCallback} from "../src/utils/TediousFixes.ts";
import {connectionConfig} from "./Config.ts";
import {assertType, type TypeEqual} from "./TestUtils.ts";
import "./ExitWatchdog.ts";

// Tests the basic functionality of the ConnectionPromises module.
async function testBasic (connection: Tedious.Connection) {
   const tempTableName = "#tempTediousPlusTestConnPromises";

   // Test execSqlBatch().
   {  const sql = `
         drop table if exists ${tempTableName};
         create table ${tempTableName} (i int, s varchar(50));
         insert into ${tempTableName} values (1, 'one'), (2, 'two'), (3, 'three');`;
      const request = new Tedious.Request(sql, dummyCallback);
      await ConnectionPromises.execSqlBatch(connection, request); }

   // Test execSql().
   {  const sql = `select * from ${tempTableName} order by i`;
      const request = new Tedious.Request(sql, dummyCallback);
      const result = await ConnectionPromises.execSql(connection, request);
      assertType<TypeEqual<typeof result.rows, ObjectRow[]>>();
      assert(result.rowCount == 3);
      assert(result.metadata.length == 2);
      const expectedRows = [
         {i: 1, s: "one"},
         {i: 2, s: "two"},
         {i: 3, s: "three"} ];
      const expectedRowsBare = expectedRows.map(toBareObject);
      NodeAssert.deepStrictEqual(result.rows, expectedRowsBare); }

   // Test execSqlIterator().
   {  const sql = `select * from ${tempTableName} order by i`;
      const request = new Tedious.Request(sql, dummyCallback);
      const iterator = ConnectionPromises.execSqlIterator(connection, request);
      let rowCount = 0;
      for await (const row of iterator) {
         rowCount++;
         assertType<TypeEqual<typeof row, ObjectRow>>();
         const expectedRow = {i: rowCount, s: ["one", "two", "three"][rowCount - 1]};
         NodeAssert.deepStrictEqual(row, toBareObject(expectedRow));
         assert(iterator.metadata.length == 2); }
      assert(rowCount == 3); }

   // Verify that execSqlIterator() returns the correct row type at compile-time.
   {  const request = new Tedious.Request("select 1", dummyCallback);
      const iterator = ConnectionPromises.execSqlIterator(connection, request, {rowType: "ArrayRow"});
      for await (const _row of iterator) {
         assertType<TypeEqual<typeof _row, ArrayRow>>(); }}

   // Test rowCount for non-query SQL with execSql().
   {  const sql = `delete from ${tempTableName}`;
      const request = new Tedious.Request(sql, dummyCallback);
      const result = await ConnectionPromises.execSql(connection, request);
      assert(result.rowCount == 3); }

   // Clean up.
   {  const sql = `drop table ${tempTableName}`;
      const request = new Tedious.Request(sql, dummyCallback);
      await ConnectionPromises.execSql(connection, request); }}

// Tests ConnectionPromises.execBulkLoad().
async function testBulkLoad (connection: Tedious.Connection) {
   const tempTableName = "#tempTediousPlusTestBulkLoad";

   // Create the target table.
   {  const sql = `
         drop table if exists ${tempTableName};
         create table ${tempTableName} (i int, s varchar(50));`;
      const request = new Tedious.Request(sql, dummyCallback);
      await ConnectionPromises.execSqlBatch(connection, request); }

   // Load rows from a synchronous iterable, with rows in array and object format.
   {  const bulkLoad = createBulkLoad(connection, tempTableName);
      const rows = [[1, "one"], {i: 2, s: "two"}];
      const rowCount = await ConnectionPromises.execBulkLoad(connection, bulkLoad, rows);
      assert(rowCount == 2); }

   // Load rows from an async generator.
   {  const bulkLoad = createBulkLoad(connection, tempTableName);
      const rowCount = await ConnectionPromises.execBulkLoad(connection, bulkLoad, generateRows());
      assert(rowCount == 1); }

   // A row source that fails rejects the promise with its error.
   {  const bulkLoad = createBulkLoad(connection, tempTableName);
      const sourceError = new Error("Test error in row source.");
      const promise = ConnectionPromises.execBulkLoad(connection, bulkLoad, generateRowsWithError(sourceError));
      await NodeAssert.rejects(promise, (error) => error === sourceError); }

   // A row value that does not match the column data type rejects the promise.
   {  const bulkLoad = createBulkLoad(connection, tempTableName);
      const rows = [[5, "five"], ["notANumber", "six"]];
      const promise = ConnectionPromises.execBulkLoad(connection, bulkLoad, rows);
      await NodeAssert.rejects(promise); }

   // Verify that only the rows of the successful bulk loads are in the table.
   {  const sql = `select * from ${tempTableName} order by i`;
      const request = new Tedious.Request(sql, dummyCallback);
      const result = await ConnectionPromises.execSql(connection, request);
      const expectedRows = [
         {i: 1, s: "one"},
         {i: 2, s: "two"},
         {i: 3, s: "three"} ];
      const expectedRowsBare = expectedRows.map(toBareObject);
      NodeAssert.deepStrictEqual(result.rows, expectedRowsBare); }

   // Clean up.
   {  const sql = `drop table ${tempTableName}`;
      const request = new Tedious.Request(sql, dummyCallback);
      await ConnectionPromises.execSql(connection, request); }

   async function* generateRows () {
      await NodeTimersPromises.setImmediate();
      yield [3, "three"]; }

   async function* generateRowsWithError (error: Error) {
      await NodeTimersPromises.setImmediate();
      yield [4, "four"];
      await NodeTimersPromises.setImmediate();
      throw error; }}

function createBulkLoad (connection: Tedious.Connection, tableName: string) : Tedious.BulkLoad {
   const bulkLoad = connection.newBulkLoad(tableName, dummyCallback);
   bulkLoad.addColumn("i", Tedious.TYPES.Int, {nullable: true});
   bulkLoad.addColumn("s", Tedious.TYPES.VarChar, {length: 50, nullable: true});
   return bulkLoad; }

suite("ConnectionPromises", () => {
   const connection = new Tedious.Connection(connectionConfig);
   before(() => ConnectionPromises.connect(connection));
   after(() => ConnectionPromises.close(connection));
   test("basic functionality", () => testBasic(connection));
   test("bulk load", () => testBulkLoad(connection)); });
