import {suite, test, before, after} from "node:test";
import * as NodeAssert from "node:assert";
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import {Buffer} from "node:buffer";
import {Connection} from "../src/Index.ts";
import {assert} from "../src/utils/Utils.ts";
import {connectionConfig} from "./Config.ts";
import "./ExitWatchdog.ts";

function lines (...a: string[]) : string {
   return a.join("\n"); }

suite("SqlScript", () => {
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

   //--- Error messages --------------------------------------------------------

   test("an error is mapped to the script line of the first error, with leading comments in the batch", async () => {
      const script = lines(
         "set xact_abort off",                                                 // so that the batch continues after the first constraint violation
         "drop table if exists #tempSqlScriptPk",
         "create table #tempSqlScriptPk (id int primary key)",
         "GO",
         "-- comment",
         "/* multi-line",
         "   comment */",
         "insert into #tempSqlScriptPk values (1)",
         "insert into #tempSqlScriptPk values (1)",
         "insert into #tempSqlScriptPk values (1)");
      await NodeAssert.rejects(conn.sqlScript.exec(script), (e) =>
         e instanceof Error &&
         /^Error in SQL script at line 9: Violation of PRIMARY KEY constraint/.test(e.message) &&
         e.cause instanceof AggregateError);                                   // the two constraint violations
      await conn.execSql("set xact_abort on"); });                             // restores the setting of the test configuration

   test("an error is mapped to the script line, with a batch that starts in the middle of a line", async () => {
      const script = lines(
         "select 1; select",
         "   1 +",
         "   from sys.objects;");
      await NodeAssert.rejects(conn.sqlScript.exec(script, {delimiter: ";"}),
         {message: /^Error in SQL script at line 3: Incorrect syntax near the keyword 'from'\.$/}); });

   //--- Execution -------------------------------------------------------------

   test("a local temporary table created in one batch is visible in the next batch", async () => {
      const script = lines(
         "drop table if exists #tempSqlScriptBatches",
         "create table #tempSqlScriptBatches (id int)",
         "GO",
         "insert into #tempSqlScriptBatches values (1)",
         "GO",
         "insert into #tempSqlScriptBatches select id + 1 from #tempSqlScriptBatches");
      const batchCount = await conn.sqlScript.exec(script);
      NodeAssert.strictEqual(batchCount, 3);
      const rowCount = await conn.queryScalar("select count(*) from #tempSqlScriptBatches");
      NodeAssert.strictEqual(rowCount, 2); });

   test("a MERGE statement in ; mode", async () => {
      const script = lines(
         "drop table if exists #tempSqlScriptMerge;",
         "create table #tempSqlScriptMerge (id int primary key, v int);",
         "merge into #tempSqlScriptMerge as t",
         "   using (values (1, 10), (2, 20)) as s (id, v) on t.id = s.id",
         "   when matched then update set v = s.v",
         "   when not matched then insert (id, v) values (s.id, s.v);");
      const batchCount = await conn.sqlScript.exec(script, {delimiter: ";"});
      NodeAssert.strictEqual(batchCount, 3);
      const sum = await conn.queryScalar("select sum(v) from #tempSqlScriptMerge");
      NodeAssert.strictEqual(sum, 30); });

   //--- Messages --------------------------------------------------------------

   test("onMessage receives the messages of several batches in the order of the script", async () => {
      const script = lines(
         "print 'a'",
         "raiserror('b', 0, 1) with nowait",
         "print 'c'",
         "GO",
         "print 'd'");
      const messages: string[] = [];
      await conn.sqlScript.exec(script, {onMessage: (message) => messages.push(message)});
      NodeAssert.deepStrictEqual(messages, ["a", "b", "c", "d"]); });

   test("an exception thrown by onMessage rejects the promise and stops the script", async () => {
      const script = lines(
         "drop table if exists #tempSqlScriptStop",
         "print 'x'",
         "GO",
         "create table #tempSqlScriptStop (id int)");
      const onMessage = () => {
         throw new Error("callback failed"); };
      await NodeAssert.rejects(conn.sqlScript.exec(script, {onMessage}), {message: "callback failed"});
      const objectId = await conn.queryScalar("select object_id('tempdb..#tempSqlScriptStop')");
      NodeAssert.strictEqual(objectId, null); });

   //--- Reading the file ------------------------------------------------------

   test("execFile() with a Windows-1252 file and the encoding option", async () => {
      await conn.execSql("drop table if exists #tempSqlScriptEncoding; create table #tempSqlScriptEncoding (s nvarchar(10));");
      const filePath = NodePath.join(getTempDirPath(), "windows1252.sql");
      const fileData = Buffer.concat([
         Buffer.from("insert into #tempSqlScriptEncoding values (N'\u00E4\u00F6\u00FC", "latin1"),
         Buffer.from([0x80]),                                                  // the euro sign in Windows-1252, which does not exist in ISO-8859-1
         Buffer.from("')", "latin1")]);
      await NodeFs.writeFile(filePath, fileData);
      await NodeAssert.rejects(conn.sqlScript.execFile(filePath), /cannot be decoded with the encoding "utf-8"/);
      await conn.sqlScript.execFile(filePath, {encoding: "windows-1252"});
      const s = await conn.queryScalar("select s from #tempSqlScriptEncoding");
      NodeAssert.strictEqual(s, "\u00E4\u00F6\u00FC\u20AC"); }); });
