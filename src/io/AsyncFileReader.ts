/**
* This module provides an unbuffered `AsyncFileReader` and a `BufferedAsyncFileReader` for reading files.
*
* @internal @module
*/

import * as NodeFsPromises from "node:fs/promises";
import {assert} from "../utils/Utils.ts";
import {type AsyncReader, type BufferedAsyncReaderOptions, BufferedAsyncReader} from "./AsyncReader.ts";

//--- Unbuffered file reader ---------------------------------------------------

/**
* Options for the {@link AsyncFileReader} constructor.
*/
export interface AsyncFileReaderOptions {

   /**
   * The maximum size of the byte arrays returned by `read()`, in bytes.
   *
   * @defaultValue 65536
   */
   blockSize?:                         number; }

/**
* An unbuffered reader for byte arrays from a file.
*
* Each `read()` reads the next block of the file directly. Use {@link BufferedAsyncFileReader} for reading
* text lines.
*
* Usage:
* ```js
* await using reader = new AsyncFileReader("data.bin");
* await reader.open();
* while (true) {
*    const data = await reader.read();
*    if (!data) {
*       break;
*    }
*    process(data);
* }
* ```
*
* Behavior:
*
* - `open()` must be called before `read()`.
* - `read()` returns a new byte array for each block, which may be kept by the caller.
*   At the end of the file, `undefined` is returned.
* - Only one operation may be pending at a time. A call before the promise of the previous call has settled
*   is rejected.
* - `close()` closes the file. It is called implicitly at the end of the scope of an `await using` declaration.
*/
export class AsyncFileReader implements Required<AsyncReader<Uint8Array>>, AsyncDisposable {

   private filePath:                   string;
   private blockSize:                  number;
   private fileHandle:                 NodeFsPromises.FileHandle | undefined;
   private openCalled:                 boolean = false;
   private busy:                       boolean = false;
   private finished:                   boolean = false;                        // set at the end of the file, after an error and by close()
   private closed:                     boolean = false;

   /**
   * Creates a file reader. The file is opened by {@link open}.
   *
   * @param filePath
   *    The path of the file to be read.
   * @param options
   *    Optional settings, e.g. the block size.
   */
   public constructor (filePath: string, options?: AsyncFileReaderOptions) {
      this.filePath  = filePath;
      this.blockSize = options?.blockSize ?? 64 * 1024;
      assert(Number.isInteger(this.blockSize) && this.blockSize > 0, "The blockSize option must be a positive integer."); }

   /**
   * Opens the file.
   */
   public async open() : Promise<void> {
      if (this.openCalled) {
         throw new Error("AsyncFileReader: open() called more than once."); }
      this.openCalled = true;
      const fileHandle = await NodeFsPromises.open(this.filePath, "r");
      if (this.closed) {                                                       // close() has been called while opening
         await fileHandle.close();
         throw new Error("AsyncFileReader: Closed while opening."); }
      this.fileHandle = fileHandle; }

   /**
   * Reads the next block of the file.
   *
   * @returns
   *    A promise for a byte array of at most the block size, or `undefined` at the end of the file.
   */
   public async read() : Promise<Uint8Array | undefined> {
      this.checkNotBusy();
      if (this.finished) {
         return undefined; }
      if (!this.fileHandle) {
         throw new Error("AsyncFileReader: The file has not been opened."); }
      this.busy = true;
      try {
         return await this.readBlock(this.fileHandle); }
       catch (error) {
         this.finished = true;
         throw error; }
       finally {
         this.busy = false; }}

   /**
   * Closes the file. Can be called multiple times (idempotent).
   * A pending `read()` then returns `undefined`.
   */
   public async close() : Promise<void> {
      if (this.closed) {
         return; }
      this.closed   = true;
      this.finished = true;
      await this.takeFileHandle()?.close(); }                                  // FileHandle.close() waits for a pending read

   /**
   * Closes the reader. Called implicitly at the end of the scope of an `await using` declaration.
   */
   public [Symbol.asyncDispose]() : Promise<void> {
      return this.close(); }

   private async readBlock (fileHandle: NodeFsPromises.FileHandle) : Promise<Uint8Array | undefined> {
      const block = new Uint8Array(this.blockSize);
      const result = await fileHandle.read(block, 0, block.length, null);
      if (this.closed) {
         return undefined; }
      if (result.bytesRead === 0) {
         this.finished = true;
         return undefined; }
      return result.bytesRead < block.length ? block.subarray(0, result.bytesRead) : block; }

   private checkNotBusy() {
      if (this.busy) {
         throw new Error("AsyncFileReader: Called while a previous operation is still pending."); }}

   private takeFileHandle() : NodeFsPromises.FileHandle | undefined {
      const fileHandle = this.fileHandle;
      this.fileHandle = undefined;
      return fileHandle; }}

//--- Buffered file reader -----------------------------------------------------

/**
* Options for the {@link BufferedAsyncFileReader} constructor.
*/
export interface BufferedAsyncFileReaderOptions extends AsyncFileReaderOptions, BufferedAsyncReaderOptions {}

/**
* A buffered reader for bytes, text lines and JSON lines from a file.
*
* This is a {@link BufferedAsyncReader} with an {@link AsyncFileReader} as the underlying reader.
*
* Usage:
* ```js
* await using reader = new BufferedAsyncFileReader("data.jsonl");
* await reader.open();
* while (true) {
*    const value = await reader.readJsonLine();
*    if (value === undefined) {
*       break;
*    }
*    process(value);
* }
* ```
*
* `open()` must be called before reading. `close()` is called implicitly at the end of the scope of an
* `await using` declaration.
*/
export class BufferedAsyncFileReader extends BufferedAsyncReader {

   private fileReader:                 AsyncFileReader;

   /**
   * Creates a buffered file reader. The file is opened by {@link open}.
   *
   * @param filePath
   *    The path of the file to be read.
   * @param options
   *    Optional settings, e.g. the block size or the maximum line length.
   */
   public constructor (filePath: string, options?: BufferedAsyncFileReaderOptions) {
      const fileReader = new AsyncFileReader(filePath, options);
      super(fileReader, options);
      this.fileReader = fileReader; }

   /**
   * Opens the file.
   */
   public open() : Promise<void> {
      return this.fileReader.open(); }}
