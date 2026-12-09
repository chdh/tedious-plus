import {suite, test, before, after} from "node:test";
import * as NodeAssert from "node:assert";
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import {assert} from "../src/utils/Utils.ts";
import {AsyncFileReader, BufferedAsyncFileReader} from "../src/io/AsyncFileReader.ts";
import {BufferedAsyncFileWriter} from "../src/io/AsyncFileWriter.ts";

var tempDir: NodeFs.DisposableTempDir | undefined;

before(async () => {
   const tempDirPrefix = NodePath.join(NodeOs.tmpdir(), "tedious-plus-test-");
   tempDir = await NodeFs.mkdtempDisposable(tempDirPrefix); });

after(async () => {
   await tempDir?.remove(); });

function getTempFilePath (fileName: string) : string {
   assert(tempDir !== undefined, "The temporary directory has not been created.");
   return NodePath.join(tempDir.path, fileName); }

function bytes (length: number) : Uint8Array {
   return Uint8Array.from({length}, (_, i) => (i * 7) & 0xFF); }

//--- AsyncFileReader ----------------------------------------------------------

suite("AsyncFileReader", () => {

   test("reads the file in blocks of the block size", async () => {
      const filePath = getTempFilePath("blocks.bin");
      const data = bytes(10);
      await NodeFs.writeFile(filePath, data);
      await using reader = new AsyncFileReader(filePath, {blockSize: 4});
      await reader.open();
      NodeAssert.deepStrictEqual(await reader.read(), data.subarray(0, 4));
      NodeAssert.deepStrictEqual(await reader.read(), data.subarray(4, 8));
      NodeAssert.deepStrictEqual(await reader.read(), data.subarray(8, 10));
      NodeAssert.strictEqual(await reader.read(), undefined); });

   test("close() during a pending read() lets the read return undefined", async () => {
      const filePath = getTempFilePath("pending.bin");
      await NodeFs.writeFile(filePath, bytes(1000));
      const reader = new AsyncFileReader(filePath);
      await reader.open();
      const pendingRead = reader.read();
      await reader.close();
      NodeAssert.strictEqual(await pendingRead, undefined); }); });

//--- BufferedAsyncFileReader --------------------------------------------------

suite("BufferedAsyncFileReader", () => {

   test("round trip with BufferedAsyncFileWriter", async () => {
      const filePath = getTempFilePath("roundTrip.jsonl");
      {  await using writer = new BufferedAsyncFileWriter(filePath, {blockSize: 16});
         await writer.open();
         await writer.writeLine("header äöü");
         await writer.writeJsonLine({id: 1, name: "abc"});
         await writer.writeLine("");
         await writer.writeJsonLine([2, "😀"]);
         await writer.close(); }
      await using reader = new BufferedAsyncFileReader(filePath, {blockSize: 5});
      await reader.open();
      NodeAssert.strictEqual(await reader.readLine(), "header äöü");
      NodeAssert.deepStrictEqual(await reader.peekJsonLine(), {id: 1, name: "abc"});
      NodeAssert.deepStrictEqual(await reader.readJsonLine(), {id: 1, name: "abc"});
      NodeAssert.deepStrictEqual(await reader.readJsonLine(), [2, "😀"]);
      NodeAssert.strictEqual(reader.lineNumber, 4);
      NodeAssert.strictEqual(await reader.readJsonLine(), undefined); }); });
