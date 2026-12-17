/**
* This module provides an `AsyncReader` interface for procedural reading of a sequence of values,
* adapters to convert between async iterables and async readers, and a `BufferedAsyncReader` for
* reading bytes, text lines and JSON lines.
*
* @internal @module
*/

import {assert} from "../utils/Utils.ts";

//--- Interface ----------------------------------------------------------------

/**
* Basic functionality of an async reader, for procedural processing of a sequence of values.
*
* The end of the sequence is signaled by `undefined`, so `undefined` cannot be a legitimate value.
*/
export interface AsyncReader<T> {

   /**
   * Reads the next value.
   *
   * After the end has been reached, after an error or after `close()`, `undefined` is returned.
   * `read()` must not be called again before the promise of the previous call has settled.
   *
   * @returns
   *    A promise for the next value, or `undefined` at the end of the sequence.
   *    The promise is rejected if the value cannot be read.
   */
   read() : Promise<T | undefined>;

   /**
   * Terminates the reading and releases the resources of the reader.
   *
   * Must be idempotent: it may be called multiple times, and also after the end has been reached or
   * after `read()` has failed. In these cases it must succeed without further effect, apart from
   * releasing resources that have not yet been released. Users of a reader, such as
   * {@link AsyncReaderIterator}, may therefore call it whenever they are done with the reader,
   * regardless of how the reading ended.
   */
   close() : Promise<void>;

   /**
   * Closes the reader, like `close()`. Called implicitly at the end of the scope of an `await using`
   * declaration.
   */
   [Symbol.asyncDispose]() : Promise<void>; }

//--- Iterator -> Reader -------------------------------------------------------

/**
* A reader for the values of an async iterable, for procedural processing (as an alternative to a
* `for await` loop).
*
* Usage:
* ```js
* await using reader = new AsyncIteratorReader(iterable);
* const firstValue = await reader.read();
* const secondValue = await reader.read();
* ```
*
* Behavior:
*
* - `read()` returns `undefined` at the end of the iteration. If `undefined` can be a legitimate value
*   of the iterable, use `readResult()` instead.
* - After the end has been reached, after an error or after `close()`, `read()` returns `undefined`
*   without accessing the underlying iterator again.
* - If the underlying iterator fails, the promise returned by `read()` is rejected. The iteration is then
*   considered finished, as in a `for await` loop.
* - `close()` terminates the iteration early by calling `return()` on the underlying iterator. This has
*   the same effect as exiting a `for await` loop early. `close()` is called implicitly at the end of the
*   scope of an `await using` declaration.
* - `read()` must not be called again before the promise of the previous call has settled.
* - The remaining values can also be consumed with a `for await` loop over the reader. Exiting that loop
*   early closes the reader.
*/
export class AsyncIteratorReader<T> implements AsyncReader<T>, AsyncDisposable {

   private iterator:                   AsyncIterator<T>;
   private finished:                   boolean = false;
   private reading:                    boolean = false;

   /**
   * Creates a reader for an async iterable.
   *
   * @param iterable
   *    The async iterable whose values are to be read.
   */
   public constructor (iterable: AsyncIterable<T>) {
      this.iterator = iterable[Symbol.asyncIterator](); }

   /**
   * Returns `true` if the iteration has finished, i.e. the end has been reached, an error has occurred
   * or the reader has been closed.
   */
   public get done() : boolean {
      return this.finished; }

   /**
   * Reads the next value.
   *
   * @returns
   *    A promise for the next value, or `undefined` if the iteration has finished.
   */
   public async read() : Promise<T | undefined> {
      const result = await this.readResult();
      return result.done ? undefined : result.value; }

   /**
   * Reads the next value and returns it as an `IteratorResult`.
   * Use this method instead of `read()` if `undefined` can be a legitimate value of the iterable.
   */
   public async readResult() : Promise<IteratorResult<T, undefined>> {
      if (this.finished) {
         return {done: true, value: undefined}; }
      if (this.reading) {
         throw new Error("AsyncIteratorReader: read() called while a previous read is still pending."); }
      this.reading = true;
      try {
         const result = await this.iterator.next();
         if (result.done) {
            this.finished = true;
            return {done: true, value: undefined}; }
         return result; }
       catch (error) {
         this.finished = true;
         throw error; }
       finally {
         this.reading = false; }}

   /**
   * Terminates the iteration early. Has no effect if the iteration has already finished, so it can be
   * called multiple times (idempotent).
   *
   * Calls `return()` on the underlying iterator, if available, and waits for its completion.
   */
   public async close() : Promise<void> {
      if (this.finished) {
         return; }
      this.finished = true;
      await this.iterator.return?.(); }

   /**
   * Closes the reader. Called implicitly at the end of the scope of an `await using` declaration.
   */
   public [Symbol.asyncDispose]() : Promise<void> {
      return this.close(); }

   /**
   * Allows the remaining values to be consumed with a `for await` loop.
   * Exiting the loop early closes the reader.
   */
   public async *[Symbol.asyncIterator]() : AsyncGenerator<T, void, undefined> {
      try {
         while (true) {
            const result = await this.readResult();
            if (result.done) {
               return; }
            yield result.value; }}
       finally {
         await this.close(); }}}

//--- Reader -> Iterator -------------------------------------------------------

/**
* An async iterator for the values of an {@link AsyncReader}.
*
* The object can be used in a `for await` loop.
*
* Usage:
* ```js
* for await (const value of new AsyncReaderIterator(reader)) {
*    console.log(value);
* }
* ```
*
* Behavior:
*
* - The iteration ends when `read()` returns `undefined`.
* - If `read()` fails, the promise returned by `next()` is rejected, i.e. the error is thrown within
*   the `for await` loop. The iteration is then considered finished.
* - The reader is closed exactly once by this object, however the iteration ends: at the end of the
*   values, after an error of `read()`, or when the `for await` loop is exited early (by `break`,
*   `return` or an exception in the loop body), in which case `return()` is called implicitly.
*   Since `close()` must be idempotent (see {@link AsyncReader.close}), the reader may also be
*   closed elsewhere, e.g. by an `await using` declaration.
* - `next()` must not be called again before the promise of the previous call has settled. A
*   `for await` loop never does that.
*/
export class AsyncReaderIterator<T> implements AsyncIteratorObject<T> {

   private reader:                     AsyncReader<T>;
   private finished:                   boolean = false;

   /**
   * Creates an async iterator for a reader.
   *
   * @param reader
   *    The reader whose values are to be iterated.
   */
   public constructor (reader: AsyncReader<T>) {
      this.reader = reader; }

   /**
   * Returns the next value of the reader as an `IteratorResult`.
   */
   public async next() : Promise<IteratorResult<T, undefined>> {
      if (this.finished) {
         return {done: true, value: undefined}; }
      let value: T | undefined;
      try {
         value = await this.reader.read(); }
       catch (error) {
         this.finished = true;
         try {
            await this.reader.close(); }
          catch {
            /* The error of read() takes precedence over an error of close(). */ }
         throw error; }
      if (value === undefined) {
         this.finished = true;
         await this.reader.close();
         return {done: true, value: undefined}; }
      return {done: false, value}; }

   /**
   * Terminates the iteration early and closes the reader. Has no effect if the iteration has already
   * finished, because the reader has then already been closed. Called implicitly when a `for await`
   * loop is exited early.
   */
   public async return() : Promise<IteratorResult<T, undefined>> {
      if (!this.finished) {
         this.finished = true;
         await this.reader.close(); }
      return {done: true, value: undefined}; }

   /**
   * Returns this object, so that it can be used in a `for await` loop.
   */
   public [Symbol.asyncIterator]() : this {
      return this; }

   /**
   * Terminates the iteration. Called implicitly at the end of the scope of an `await using` declaration.
   */
   public async [Symbol.asyncDispose]() : Promise<void> {
      await this.return(); }}

//--- Buffered reader ----------------------------------------------------------

/**
* Options for the {@link BufferedAsyncReader} constructor.
*/
export interface BufferedAsyncReaderOptions {

   /**
   * The maximum length of a text line in bytes, without the line terminator.
   * Reading a longer line fails. This prevents that a file without line terminators is loaded
   * completely into memory.
   *
   * @defaultValue 67108864 (64 MiB)
   */
   maxLineLength?:                     number; }

const lf          = 0x0A;
const cr          = 0x0D;
const textDecoder = new TextDecoder("utf-8", {fatal: true});

interface Lookahead {
   line:                               string;                                 // the decoded text line, without the line terminator
   size:                               number;                                 // the number of bytes of the line, including the line terminator
   jsonParsed:                         boolean;                                // true when `json` contains the parsed line
   json:                               unknown; }

/**
* A buffering wrapper for an `AsyncReader<Uint8Array>`, for reading bytes, text lines and JSON lines.
*
* The blocks of the underlying reader are collected in an internal buffer, from which the data is served.
* Text is decoded as UTF-8.
*
* Usage:
* ```js
* const reader = new BufferedAsyncReader(byteReader);
* const header = await reader.readLine();
* while (true) {
*    const value = await reader.readJsonLine();
*    if (value === undefined) {
*       break;
*    }
*    process(value);
* }
* await reader.close();
* ```
*
* Behavior:
*
* - Lines are terminated by LF or CRLF. The last line of the data may have no line terminator.
* - The `peek` methods return the same data as the corresponding `read` methods, without consuming it.
*   The methods can be mixed freely.
* - At the end of the data, `undefined` is returned.
* - The byte arrays returned by `readBytes()` and `peekBytes()` may be kept by the caller.
*   They must not be modified.
* - Only one operation may be pending at a time. A call before the promise of the previous call has settled
*   is rejected.
* - `close()` closes the underlying reader. It is called implicitly at the end of the scope of an
*   `await using` declaration.
*/
export class BufferedAsyncReader implements AsyncDisposable {

   private reader:                     AsyncReader<Uint8Array>;
   private maxLineLength:              number;
   private buffer:                     Uint8Array = new Uint8Array(0);         // the content is never modified, only appended in the free space behind bufferEnd
   private position:                   number = 0;                             // read position within the buffer
   private bufferEnd:                  number = 0;                             // end of the valid data within the buffer
   private endOfData:                  boolean = false;                        // the underlying reader has returned undefined
   private readFailed:                 boolean = false;                        // the underlying reader has failed
   private readError:                  unknown;
   private lookahead:                  Lookahead | undefined;                  // the next line, when it has already been decoded
   private lineCount:                  number = 0;                             // number of lines consumed, for error messages
   private busy:                       boolean = false;
   private closed:                     boolean = false;

   /**
   * Creates a buffered reader.
   *
   * @param reader
   *    The underlying reader from which the blocks are read. It must return a new byte array for each block.
   * @param options
   *    Optional settings, e.g. the maximum line length.
   */
   public constructor (reader: AsyncReader<Uint8Array>, options?: BufferedAsyncReaderOptions) {
      this.reader = reader;
      this.maxLineLength = options?.maxLineLength ?? 64 * 1024 * 1024;
      assert(Number.isInteger(this.maxLineLength) && this.maxLineLength > 0, "The maxLineLength option must be a positive integer."); }

   /**
   * The number of the line last read by `readLine()` or `readJsonLine()`, starting at 1.
   * 0 before the first line has been read. Can be used for error messages.
   */
   public get lineNumber() : number {
      return this.lineCount; }

   /**
   * Reads bytes.
   *
   * @param length
   *    The number of bytes to be read.
   * @returns
   *    A promise for a byte array of `length` bytes, or less at the end of the data,
   *    or `undefined` if no bytes are left.
   */
   public readBytes (length: number) : Promise<Uint8Array | undefined> {
      return this.runOperation(async () => {
         const data = await this.getBytes(length);
         if (data) {
            this.position += data.length;
            this.lookahead = undefined; }
         return data; }); }

   /**
   * Returns the next bytes without consuming them.
   *
   * @param length
   *    The number of bytes to be returned.
   * @returns
   *    A promise for a byte array of `length` bytes, or less at the end of the data,
   *    or `undefined` if no bytes are left.
   */
   public peekBytes (length: number) : Promise<Uint8Array | undefined> {
      return this.runOperation(() => this.getBytes(length)); }

   /**
   * Reads a text line.
   *
   * @returns
   *    A promise for the text of the line without the line terminator, or `undefined` at the end of the data.
   */
   public readLine() : Promise<string | undefined> {
      return this.runOperation(async () => {
         const lookahead = await this.getLookahead();
         if (!lookahead) {
            return undefined; }
         this.consumeLookahead();
         return lookahead.line; }); }

   /**
   * Returns the next text line without consuming it.
   *
   * @returns
   *    A promise for the text of the line without the line terminator, or `undefined` at the end of the data.
   */
   public peekLine() : Promise<string | undefined> {
      return this.runOperation(async () => {
         const lookahead = await this.getLookahead();
         return lookahead?.line; }); }

   /**
   * Reads a JSON line, e.g. of the JSON Lines format (JSONL).
   * Blank lines and comment lines (starting with `//`, optionally preceded by white space) are skipped.
   *
   * @returns
   *    A promise for the value of the line, parsed with `JSON.parse()`, or `undefined` at the end of the data.
   */
   public readJsonLine() : Promise<unknown> {
      return this.runOperation(async () => {
         const lookahead = await this.getJsonLookahead();
         if (!lookahead) {
            return undefined; }
         this.consumeLookahead();
         return lookahead.json; }); }

   /**
   * Returns the value of the next JSON line without consuming the line.
   * Blank lines and comment lines before it are skipped, as with `readJsonLine()`.
   *
   * @returns
   *    A promise for the value of the line, parsed with `JSON.parse()`, or `undefined` at the end of the data.
   */
   public peekJsonLine() : Promise<unknown> {
      return this.runOperation(async () => {
         const lookahead = await this.getJsonLookahead();
         return lookahead?.json; }); }

   /**
   * Closes the underlying reader. Can be called multiple times (idempotent).
   */
   public async close() : Promise<void> {
      if (this.closed) {
         return; }
      this.closed    = true;
      this.buffer    = new Uint8Array(0);
      this.position  = 0;
      this.bufferEnd = 0;
      this.lookahead = undefined;
      await this.reader.close(); }

   /**
   * Closes the reader. Called implicitly at the end of the scope of an `await using` declaration.
   */
   public [Symbol.asyncDispose]() : Promise<void> {
      return this.close(); }

   // Runs a read operation. Concurrent operations and operations after close() are rejected.
   private async runOperation<T> (operation: () => Promise<T>) : Promise<T> {
      this.checkNotBusy();
      if (this.closed) {
         throw new Error("BufferedAsyncReader: Called after close()."); }
      this.busy = true;
      try {
         return await operation(); }
       finally {
         this.busy = false; }}

   private checkNotBusy() {
      if (this.busy) {
         throw new Error("BufferedAsyncReader: Called while a previous operation is still pending."); }}

   // Returns a view of the next `length` unread bytes, or less at the end of the data, without consuming them.
   private async getBytes (length: number) : Promise<Uint8Array | undefined> {
      assert(Number.isInteger(length) && length > 0, "BufferedAsyncReader: The length must be a positive integer.");
      while (this.bufferEnd - this.position < length && !this.endOfData) {
         await this.fill(); }
      const n = Math.min(length, this.bufferEnd - this.position);
      return n ? this.buffer.subarray(this.position, this.position + n) : undefined; }

   // Returns the next line without consuming it.
   private async getLookahead() : Promise<Lookahead | undefined> {
      if (this.lookahead) {
         return this.lookahead; }
      let searched = 0;                                                        // number of unread bytes already searched for a line terminator
      while (true) {
         const unreadBytes = this.buffer.subarray(this.position, this.bufferEnd);
         const lfIndex = unreadBytes.indexOf(lf, searched);
         if (lfIndex >= 0) {
            this.lookahead = this.decodeLine(unreadBytes, lfIndex, lfIndex + 1);
            return this.lookahead; }
         this.checkLineLength(unreadBytes.length - 1);                         // the last byte may be the CR of a CRLF
         if (this.endOfData) {
            if (!unreadBytes.length) {
               return undefined; }
            this.lookahead = this.decodeLine(unreadBytes, unreadBytes.length, unreadBytes.length);
            return this.lookahead; }
         searched = unreadBytes.length;
         await this.fill(); }}

   // Returns the next line that is neither blank nor a comment line, with its parsed JSON value, without consuming it.
   // Blank lines and comment lines before it are consumed.
   private async getJsonLookahead() : Promise<Lookahead | undefined> {
      while (true) {
         const lookahead = await this.getLookahead();
         if (!lookahead) {
            return undefined; }
         if (!isBlank(lookahead.line) && !isCommentLine(lookahead.line)) {
            this.parseJson(lookahead);
            return lookahead; }
         this.consumeLookahead(); }}

   private consumeLookahead() {
      this.position += this.lookahead!.size;
      this.lookahead = undefined;
      this.lineCount++; }

   // Decodes a line from the unread bytes. `lineEnd` is the position of the line terminator.
   private decodeLine (unreadBytes: Uint8Array, lineEnd: number, size: number) : Lookahead {
      const hasCr = lineEnd < size && lineEnd > 0 && unreadBytes[lineEnd - 1] === cr;
      const textEnd = hasCr ? lineEnd - 1 : lineEnd;
      this.checkLineLength(textEnd);
      let line: string;
      try {
         line = textDecoder.decode(unreadBytes.subarray(0, textEnd)); }
       catch (error) {
         throw new Error(`BufferedAsyncReader: Invalid UTF-8 encoding at line ${this.lineCount + 1}.`, {cause: error}); }
      return {line, size, jsonParsed: false, json: undefined}; }

   private parseJson (lookahead: Lookahead) {
      if (lookahead.jsonParsed) {
         return; }
      try {
         lookahead.json = JSON.parse(lookahead.line); }
       catch (error) {
         throw new Error(`BufferedAsyncReader: Invalid JSON at line ${this.lineCount + 1}: ${(error as Error).message}`, {cause: error}); }
      lookahead.jsonParsed = true; }

   private checkLineLength (length: number) {
      if (length > this.maxLineLength) {
         throw new Error(`BufferedAsyncReader: Line ${this.lineCount + 1} exceeds the maximum line length of ${this.maxLineLength} bytes.`); }}

   // Reads the next block from the underlying reader and appends it to the buffer.
   // An error of the underlying reader is kept, because the reader would return `undefined` afterwards,
   // which would look like the end of the data.
   private async fill() : Promise<void> {
      if (this.readFailed) {
         throw this.readError; }
      let block: Uint8Array | undefined;
      try {
         block = await this.reader.read(); }
       catch (error) {
         this.readFailed = true;
         this.readError  = error;
         throw error; }
      if (this.closed) {                                                       // close() has been called while reading
         throw new Error("BufferedAsyncReader: Closed."); }
      if (!block) {
         this.endOfData = true;
         return; }
      this.append(block); }

   // Appends a block to the buffer. The content of the buffer is never modified, so that views returned by
   // readBytes() and peekBytes() remain valid. When there is not enough free space, a new buffer is allocated,
   // whose size is at least doubled for long lines, so that the copying effort remains linear.
   private append (block: Uint8Array) {
      const unread = this.bufferEnd - this.position;
      if (!unread) {
         this.buffer    = block;
         this.position  = 0;
         this.bufferEnd = block.length;
         return; }
      if (this.bufferEnd + block.length <= this.buffer.length) {
         this.buffer.set(block, this.bufferEnd);
         this.bufferEnd += block.length;
         return; }
      const newBuffer = new Uint8Array(Math.max(unread + block.length, 2 * unread));
      newBuffer.set(this.buffer.subarray(this.position, this.bufferEnd));
      newBuffer.set(block, unread);
      this.buffer    = newBuffer;
      this.position  = 0;
      this.bufferEnd = unread + block.length; }}

// Returns true if the string is empty or contains only white space.
function isBlank (s: string) : boolean {
   return !/\S/.test(s); }

// Returns true if the string starts with `//`, optionally preceded by white space.
function isCommentLine (s: string) : boolean {
   return /^\s*\/\//.test(s); }
