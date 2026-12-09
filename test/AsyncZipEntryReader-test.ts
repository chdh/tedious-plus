import {suite, test, before, after} from "node:test";
import * as NodeAssert from "node:assert";
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import {assert} from "../src/utils/Utils.ts";
import type * as NodeZlib from "node:zlib";
import {AsyncZipEntryReader, BufferedAsyncZipEntryReader} from "../src/io/AsyncZipEntryReader.ts";
import {AsyncZipEntryWriter, BufferedAsyncZipEntryWriter} from "../src/io/AsyncZipEntryWriter.ts";

var tempDir: NodeFs.DisposableTempDir | undefined;

before(async () => {
   const tempDirPrefix = NodePath.join(NodeOs.tmpdir(), "tedious-plus-test-");
   tempDir = await NodeFs.mkdtempDisposable(tempDirPrefix); });

after(async () => {
   await tempDir?.remove(); });

//--- Test helpers -------------------------------------------------------------

function getTempFilePath (fileName: string) : string {
   assert(tempDir !== undefined, "The temporary directory has not been created.");
   return NodePath.join(tempDir.path, fileName); }

function bytes (length: number, seed: number = 0) : Uint8Array {
   return Uint8Array.from({length}, (_, i) => (i * 7 + seed + (i >> 8)) & 0xFF); }

function concat (blocks: Uint8Array[]) : Uint8Array {
   const result = new Uint8Array(blocks.reduce((n, block) => n + block.length, 0));
   let pos = 0;
   for (const block of blocks) {
      result.set(block, pos);
      pos += block.length; }
   return result; }

// Writes an entry in several parts.
async function writeEntry (zipFilePath: string, entryName: string, data: Uint8Array, append: boolean, entryOptions?: NodeZlib.ZipEntryCreateStreamOptions) : Promise<void> {
   const partSize = 10000;
   await using writer = new AsyncZipEntryWriter(zipFilePath, entryName, {append, entryOptions});
   await writer.open();
   for (let pos = 0; pos < data.length; pos += partSize) {
      await writer.write(data.slice(pos, pos + partSize)); }
   await writer.close(); }

// Reads all chunks of an entry. `chunks` receives the chunks read before an error.
async function readEntryChunks (zipFilePath: string, entryName: string, chunks: Uint8Array[] = []) : Promise<Uint8Array[]> {
   await using reader = new AsyncZipEntryReader(zipFilePath, entryName);
   await reader.open();
   while (true) {
      const chunk = await reader.read();
      if (!chunk) {
         return chunks; }
      chunks.push(chunk); }}

//--- AsyncZipEntryReader ------------------------------------------------------

suite("AsyncZipEntryReader", () => {

   test("round trip with AsyncZipEntryWriter, compressed and stored", async () => {
      const zipFilePath = getTempFilePath("roundTrip.zip");
      const data1 = bytes(300000, 1);
      const data2 = bytes(200000, 2);
      await writeEntry(zipFilePath, "compressed.bin", data1, false);
      await writeEntry(zipFilePath, "stored.bin", data2, true, {method: "store"});
      const chunks1 = await readEntryChunks(zipFilePath, "compressed.bin");
      const chunks2 = await readEntryChunks(zipFilePath, "stored.bin");
      NodeAssert.deepStrictEqual(concat(chunks1), data1);
      NodeAssert.deepStrictEqual(concat(chunks2), data2); });

   test("a corrupt entry is reported by the last read() after the data", async () => {
      const zipFilePath = getTempFilePath("corrupt.zip");
      const marker = new TextEncoder().encode("MARKER-0123456789");
      const data = concat([bytes(100000), marker, bytes(100000)]);
      await writeEntry(zipFilePath, "stored.bin", data, false, {method: "store"});
      const zipFileContent = await NodeFs.readFile(zipFilePath);
      const markerPos = zipFileContent.indexOf(marker);
      NodeAssert.ok(markerPos >= 0);
      zipFileContent[markerPos] ^= 0xFF;
      await NodeFs.writeFile(zipFilePath, zipFileContent);
      const chunks: Uint8Array[] = [];
      await NodeAssert.rejects(readEntryChunks(zipFilePath, "stored.bin", chunks), {code: "ERR_ZIP_ENTRY_CORRUPT"});
      NodeAssert.strictEqual(concat(chunks).length, data.length); });

   test("close() during a pending read() lets the read return undefined", async () => {
      const zipFilePath = getTempFilePath("pending.zip");
      await writeEntry(zipFilePath, "data.bin", bytes(300000), false);
      const reader = new AsyncZipEntryReader(zipFilePath, "data.bin");
      await reader.open();
      const pendingRead = reader.read();
      await reader.close();
      NodeAssert.strictEqual(await pendingRead, undefined); }); });

//--- BufferedAsyncZipEntryReader ----------------------------------------------

suite("BufferedAsyncZipEntryReader", () => {

   test("round trip with BufferedAsyncZipEntryWriter", async () => {
      const zipFilePath = getTempFilePath("roundTrip.jsonl.zip");
      {  await using writer = new BufferedAsyncZipEntryWriter(zipFilePath, "data.jsonl", {blockSize: 16});
         await writer.open();
         await writer.writeLine("header äöü");
         await writer.writeJsonLine({id: 1, name: "abc"});
         await writer.writeLine("");
         await writer.writeJsonLine([2, "😀"]);
         await writer.close(); }
      await using reader = new BufferedAsyncZipEntryReader(zipFilePath, "data.jsonl");
      await reader.open();
      NodeAssert.strictEqual(await reader.readLine(), "header äöü");
      NodeAssert.deepStrictEqual(await reader.peekJsonLine(), {id: 1, name: "abc"});
      NodeAssert.deepStrictEqual(await reader.readJsonLine(), {id: 1, name: "abc"});
      NodeAssert.deepStrictEqual(await reader.readJsonLine(), [2, "😀"]);
      NodeAssert.strictEqual(reader.lineNumber, 4);
      NodeAssert.strictEqual(await reader.readJsonLine(), undefined); }); });
