import {suite, test} from "node:test";
import * as NodeAssert from "node:assert";
import {type AsyncReader, AsyncIteratorReader, AsyncReaderIterator, BufferedAsyncReader} from "../src/io/AsyncReader.ts";

//--- Test helpers -------------------------------------------------------------

// Creates an async generator as a test source. The returned state records whether the
// generator's finally block has run, i.e. whether the source has been terminated or completed.
function createSource (count: number, failAt?: number) {
   const state = {finalized: false};
   // eslint-disable-next-line @typescript-eslint/require-await -- test source with synchronous data
   async function* generate() {
      try {
         for (let i = 1; i <= count; i++) {
            if (i === failAt) {
               throw new Error(`fail at ${i}`); }
            yield i; }}
       finally {
         state.finalized = true; }}
   return {iterable: generate(), state}; }

// A reader that delivers 1..count, with optional failures, and counts the close() calls.
class TestReader implements AsyncReader<number> {

   public  closeCount:                 number = 0;
   private position:                   number = 0;
   private count:                      number;
   private options:                    {failReadAt?: number; failClose?: boolean};

   public constructor (count: number, options: {failReadAt?: number; failClose?: boolean} = {}) {
      this.count = count;
      this.options = options; }

   // eslint-disable-next-line @typescript-eslint/require-await -- implements the async interface synchronously
   public async read() : Promise<number | undefined> {
      this.position++;
      if (this.position === this.options.failReadAt) {
         throw new Error("read failed"); }
      return this.position <= this.count ? this.position : undefined; }

   // eslint-disable-next-line @typescript-eslint/require-await -- implements the async interface synchronously
   public async close() : Promise<void> {
      this.closeCount++;
      if (this.options.failClose) {
         throw new Error("close failed"); }}

   public [Symbol.asyncDispose]() : Promise<void> {
      return this.close(); }}

async function collect<T> (iterable: AsyncIterable<T>) : Promise<T[]> {
   const values: T[] = [];
   for await (const value of iterable) {
      values.push(value); }
   return values; }

// A byte reader that delivers data in blocks of a fixed size, as a new array for each block.
// With `holdReads`, read() waits until release() is called.
class BlockReader implements AsyncReader<Uint8Array> {

   public  holdReads:                  boolean = false;
   private data:                       Uint8Array;
   private blockSize:                  number;
   private position:                   number = 0;
   private pendingRead:                PromiseWithResolvers<void> | undefined;

   public constructor (data: Uint8Array | string, blockSize: number) {
      this.data      = typeof data === "string" ? encode(data) : data;
      this.blockSize = blockSize; }

   public async read() : Promise<Uint8Array | undefined> {
      if (this.holdReads) {
         this.pendingRead = Promise.withResolvers();
         await this.pendingRead.promise; }
      if (this.position >= this.data.length) {
         return undefined; }
      const block = this.data.slice(this.position, this.position + this.blockSize);
      this.position += block.length;
      return block; }

   public close() : Promise<void> {
      return Promise.resolve(); }

   public [Symbol.asyncDispose]() : Promise<void> {
      return this.close(); }

   // Resolves a pending read and stops holding subsequent reads.
   public release() {
      this.holdReads = false;
      this.pendingRead?.resolve(); }}

function encode (s: string) : Uint8Array {
   return new TextEncoder().encode(s); }

function decode (data: Uint8Array | undefined) : string | undefined {
   return data ? new TextDecoder().decode(data) : undefined; }

function bytes (length: number) : Uint8Array {
   return Uint8Array.from({length}, (_, i) => (i * 7) & 0xFF); }

async function readAllLines (reader: BufferedAsyncReader) : Promise<string[]> {
   const lines: string[] = [];
   while (true) {
      const line = await reader.readLine();
      if (line === undefined) {
         return lines; }
      lines.push(line); }}

//--- AsyncIteratorReader ------------------------------------------------------

suite("AsyncIteratorReader", () => {

   test("reads all values, then undefined", async () => {
      const {iterable, state} = createSource(3);
      const reader = new AsyncIteratorReader(iterable);
      NodeAssert.strictEqual(await reader.read(), 1);
      NodeAssert.strictEqual(await reader.read(), 2);
      NodeAssert.strictEqual(await reader.read(), 3);
      NodeAssert.strictEqual(reader.done, false);                              // end not yet detected
      NodeAssert.strictEqual(await reader.read(), undefined);
      NodeAssert.strictEqual(reader.done, true);
      NodeAssert.strictEqual(await reader.read(), undefined);                  // stays at the end
      NodeAssert.strictEqual(state.finalized, true); });

   test("close() terminates the source early", async () => {
      const {iterable, state} = createSource(3);
      const reader = new AsyncIteratorReader(iterable);
      NodeAssert.strictEqual(await reader.read(), 1);
      await reader.close();
      NodeAssert.strictEqual(state.finalized, true);
      NodeAssert.strictEqual(await reader.read(), undefined);
      await reader.close(); });                                                // idempotent, must not throw

   test("await using closes the reader", async () => {
      const {iterable, state} = createSource(3);
      {  await using reader = new AsyncIteratorReader(iterable);
         NodeAssert.strictEqual(await reader.read(), 1);
         NodeAssert.strictEqual(state.finalized, false); }
      NodeAssert.strictEqual(state.finalized, true); });

   test("an error of the source rejects read() and finishes the reader", async () => {
      const {iterable} = createSource(3, 2);
      const reader = new AsyncIteratorReader(iterable);
      NodeAssert.strictEqual(await reader.read(), 1);
      await NodeAssert.rejects(reader.read(), /fail at 2/);
      NodeAssert.strictEqual(reader.done, true);
      NodeAssert.strictEqual(await reader.read(), undefined); });

   test("a concurrent read() is rejected", async () => {
      const {iterable} = createSource(3);
      const reader = new AsyncIteratorReader(iterable);
      const first = reader.read();                                             // intentionally not awaited yet
      await NodeAssert.rejects(reader.read(), /still pending/);
      NodeAssert.strictEqual(await first, 1); });

   test("for await over the reader continues where read() stopped", async () => {
      const {iterable} = createSource(4);
      const reader = new AsyncIteratorReader(iterable);
      NodeAssert.strictEqual(await reader.read(), 1);
      NodeAssert.deepStrictEqual(await collect(reader), [2, 3, 4]); });

   test("break in for await over the reader closes it", async () => {
      const {iterable, state} = createSource(4);
      const reader = new AsyncIteratorReader(iterable);
      for await (const value of reader) {
         NodeAssert.strictEqual(value, 1);
         break; }
      NodeAssert.strictEqual(state.finalized, true);
      NodeAssert.strictEqual(reader.done, true); }); });

//--- AsyncReaderIterator ------------------------------------------------------

suite("AsyncReaderIterator", () => {

   test("iterates all values and closes the reader once at the end", async () => {
      const reader = new TestReader(3);
      NodeAssert.deepStrictEqual(await collect(new AsyncReaderIterator(reader)), [1, 2, 3]);
      NodeAssert.strictEqual(reader.closeCount, 1); });

   test("break closes the reader once", async () => {
      const reader = new TestReader(3);
      const iterator = new AsyncReaderIterator(reader);
      for await (const value of iterator) {
         NodeAssert.strictEqual(value, 1);
         break; }
      NodeAssert.strictEqual(reader.closeCount, 1);
      await iterator.return();                                                 // second termination has no effect
      NodeAssert.strictEqual(reader.closeCount, 1); });

   test("an error of read() is thrown in the loop and the reader is closed", async () => {
      const reader = new TestReader(3, {failReadAt: 2});
      const values: number[] = [];
      await NodeAssert.rejects(async () => {
         for await (const value of new AsyncReaderIterator(reader)) {
            values.push(value); }},
         /read failed/);
      NodeAssert.deepStrictEqual(values, [1]);
      NodeAssert.strictEqual(reader.closeCount, 1); });

   test("the error of read() takes precedence over an error of close()", async () => {
      const reader = new TestReader(3, {failReadAt: 2, failClose: true});
      await NodeAssert.rejects(collect(new AsyncReaderIterator(reader)), /read failed/);
      NodeAssert.strictEqual(reader.closeCount, 1); });

   test("an error of close() at the normal end is thrown", async () => {
      const reader = new TestReader(2, {failClose: true});
      await NodeAssert.rejects(collect(new AsyncReaderIterator(reader)), /close failed/); });

   test("round trip: iterable -> reader -> iterable", async () => {
      const {iterable, state} = createSource(3);
      const values = await collect(new AsyncReaderIterator(new AsyncIteratorReader(iterable)));
      NodeAssert.deepStrictEqual(values, [1, 2, 3]);
      NodeAssert.strictEqual(state.finalized, true); }); });

//--- BufferedAsyncReader ------------------------------------------------------

suite("BufferedAsyncReader", () => {

   test("lines are split correctly at all block boundaries", async () => {
      const testCases = [
         {text: "abc\r\n\näöü €\r\n😀x\na\rb\n\r\nlast", lines: ["abc", "", "äöü €", "😀x", "a\rb", "", "last"]},
         {text: "abc\n😀\r\n\r\n",                     lines: ["abc", "😀", ""]} ];
      for (const testCase of testCases) {
         const data = encode(testCase.text);
         for (let blockSize = 1; blockSize <= data.length; blockSize++) {
            const reader = new BufferedAsyncReader(new BlockReader(data, blockSize));
            NodeAssert.deepStrictEqual(await readAllLines(reader), testCase.lines, `block size ${blockSize}`); }}});

   test("a long line spanning many blocks", async () => {
      const longLine = "abcdefghijklmnopqrstuvwxyz".repeat(40000);
      const reader = new BufferedAsyncReader(new BlockReader(longLine + "\nnext\n", 100));
      NodeAssert.deepStrictEqual(await readAllLines(reader), [longLine, "next"]); });

   test("a line longer than maxLineLength fails", async () => {
      const testCases = [
         {text: "12345\r\n123456\n", blockSize: 3},
         {text: "12345\r\n123456\n", blockSize: 100},
         {text: "12345\r\n123456",   blockSize: 3},
         {text: "12345\r\n123456",   blockSize: 100} ];
      for (const testCase of testCases) {
         const reader = new BufferedAsyncReader(new BlockReader(testCase.text, testCase.blockSize), {maxLineLength: 5});
         NodeAssert.strictEqual(await reader.readLine(), "12345");
         await NodeAssert.rejects(reader.readLine(), /Line 2 exceeds the maximum line length/); }});

   test("JSON lines with blank lines", async () => {
      const reader = new BufferedAsyncReader(new BlockReader("{\"a\":1}\n\n  \r\n\t\n[2]\r\n\"x\"\n\n \n", 4));
      NodeAssert.deepStrictEqual(await reader.readJsonLine(), {a: 1});
      NodeAssert.strictEqual(reader.lineNumber, 1);
      NodeAssert.deepStrictEqual(await reader.readJsonLine(), [2]);
      NodeAssert.strictEqual(reader.lineNumber, 5);
      NodeAssert.strictEqual(await reader.readJsonLine(), "x");
      NodeAssert.strictEqual(reader.lineNumber, 6);
      NodeAssert.strictEqual(await reader.readJsonLine(), undefined); });

   test("invalid JSON fails with the line number, and the line can still be read as text", async () => {
      const reader = new BufferedAsyncReader(new BlockReader("1\n\n{bad\n2\n", 4));
      NodeAssert.strictEqual(await reader.readJsonLine(), 1);
      await NodeAssert.rejects(reader.readJsonLine(), /Invalid JSON at line 3/);
      NodeAssert.strictEqual(await reader.readLine(), "{bad");
      NodeAssert.strictEqual(await reader.readJsonLine(), 2); });

   test("peekLine() and peekJsonLine() do not consume the line", async () => {
      const reader = new BufferedAsyncReader(new BlockReader("first\n\n {\"a\":1}\n[2]\n", 4));
      NodeAssert.strictEqual(await reader.peekLine(), "first");
      NodeAssert.strictEqual(await reader.peekLine(), "first");
      NodeAssert.strictEqual(reader.lineNumber, 0);
      NodeAssert.strictEqual(await reader.readLine(), "first");
      NodeAssert.deepStrictEqual(await reader.peekJsonLine(), {a: 1});
      NodeAssert.strictEqual(reader.lineNumber, 2);                            // the blank line has been consumed
      NodeAssert.strictEqual(await reader.readLine(), " {\"a\":1}");           // the raw text of the peeked JSON line
      NodeAssert.strictEqual(await reader.peekLine(), "[2]");
      NodeAssert.deepStrictEqual(await reader.readJsonLine(), [2]);
      NodeAssert.strictEqual(reader.lineNumber, 4);
      NodeAssert.strictEqual(await reader.peekJsonLine(), undefined);
      NodeAssert.strictEqual(await reader.peekLine(), undefined); });

   test("readBytes() and peekBytes() mixed with lines", async () => {
      const reader = new BufferedAsyncReader(new BlockReader("line1\n0123456789line2\nxyz", 3));
      NodeAssert.strictEqual(await reader.readLine(), "line1");
      NodeAssert.strictEqual(decode(await reader.peekBytes(4)), "0123");
      NodeAssert.strictEqual(decode(await reader.readBytes(10)), "0123456789");
      NodeAssert.strictEqual(await reader.readLine(), "line2");
      NodeAssert.strictEqual(decode(await reader.readBytes(10)), "xyz");       // shorter at the end of the data
      NodeAssert.strictEqual(await reader.peekBytes(1), undefined);
      NodeAssert.strictEqual(await reader.readBytes(1), undefined); });

   test("readBytes() after peekLine() consumes part of the peeked line", async () => {
      const reader = new BufferedAsyncReader(new BlockReader("abc\ndef\n", 3));
      NodeAssert.strictEqual(await reader.peekLine(), "abc");
      NodeAssert.strictEqual(decode(await reader.readBytes(2)), "ab");
      NodeAssert.deepStrictEqual(await readAllLines(reader), ["c", "def"]); });

   test("returned byte arrays are not modified by subsequent reads", async () => {
      const data = bytes(10000);
      const reader = new BufferedAsyncReader(new BlockReader(data, 7));
      const results: {data: Uint8Array; position: number}[] = [];
      let position = 0;
      let length = 1;
      while (position < data.length) {
         const peeked = await reader.peekBytes(length * 3);                    // lets the buffer grow beyond the bytes read
         const read = await reader.readBytes(length);
         NodeAssert.ok(peeked && read);
         results.push({data: peeked, position}, {data: read, position});
         position += read.length;
         length = length % 50 + 1; }
      for (const result of results) {
         NodeAssert.deepStrictEqual(result.data, data.subarray(result.position, result.position + result.data.length)); }});

   test("close() during a pending operation lets the operation fail", async () => {
      const blockReader = new BlockReader("abc\n", 2);
      blockReader.holdReads = true;
      const reader = new BufferedAsyncReader(blockReader);
      const pendingRead = reader.readLine();
      await reader.close();
      blockReader.release();
      await NodeAssert.rejects(pendingRead, /BufferedAsyncReader: Closed\./); }); });
