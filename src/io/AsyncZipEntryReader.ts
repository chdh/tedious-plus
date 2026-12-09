/**
* This module provides an unbuffered `AsyncZipEntryReader` and a `BufferedAsyncZipEntryReader` for reading
* an entry (subfile) from a ZIP archive.
*
* It uses the experimental ZIP API of Node.js (`node:zlib`, since Node.js 26.8).
*
* @internal @module
*/

import * as NodeZlib from "node:zlib";
import {type AsyncReader, type BufferedAsyncReaderOptions, BufferedAsyncReader} from "./AsyncReader.ts";

//--- Unbuffered ZIP entry reader ----------------------------------------------

/**
* Options for the {@link AsyncZipEntryReader} constructor.
*/
export interface AsyncZipEntryReaderOptions {

   /**
   * Options for reading the content of the ZIP entry, e.g. whether the CRC-32 checksum is verified.
   * They are passed to `zlib.ZipEntry.contentIterator()`.
   */
   contentOptions?:                    NodeZlib.ZipEntryContentIterOptions; }

/**
* An unbuffered reader for byte arrays from an entry (subfile) of a ZIP archive.
*
* The data is read from the ZIP archive and decompressed while it is read.
* Each reader reads one entry. To read multiple entries, use a separate reader for each entry.
* Use {@link BufferedAsyncZipEntryReader} for reading text lines.
*
* Usage:
* ```js
* await using reader = new AsyncZipEntryReader("archive.zip", "data.bin");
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
* - `read()` returns the decompressed data in chunks of varying size, which may be kept by the caller.
*   At the end of the entry, `undefined` is returned.
* - The CRC-32 checksum can only be verified at the end of the entry. A corrupt entry is therefore reported
*   by the last `read()` failing, after the data has already been returned.
* - Only one operation may be pending at a time. A call before the promise of the previous call has settled
*   is rejected.
* - `close()` closes the ZIP archive. It is called implicitly at the end of the scope of an `await using` declaration.
*/
export class AsyncZipEntryReader implements Required<AsyncReader<Uint8Array>>, AsyncDisposable {

   private zipFilePath:                string;
   private entryName:                  string;
   private contentOptions:             NodeZlib.ZipEntryContentIterOptions | undefined;
   private zipFile:                    NodeZlib.ZipFile | undefined;
   private contentIterator:            AsyncIterator<Uint8Array> | undefined;
   private openCalled:                 boolean = false;
   private busy:                       boolean = false;
   private finished:                   boolean = false;                        // set at the end of the entry, after an error and by close()
   private closed:                     boolean = false;

   /**
   * Creates a ZIP entry reader. The ZIP archive is opened by {@link open}.
   *
   * @param zipFilePath
   *    The path of the ZIP archive.
   * @param entryName
   *    The name of the entry within the ZIP archive.
   * @param options
   *    Optional settings, e.g. whether the CRC-32 checksum is verified.
   */
   public constructor (zipFilePath: string, entryName: string, options?: AsyncZipEntryReaderOptions) {
      this.zipFilePath    = zipFilePath;
      this.entryName      = entryName;
      this.contentOptions = options?.contentOptions; }

   /**
   * Opens the ZIP archive and starts reading the entry.
   */
   public async open() : Promise<void> {
      if (this.openCalled) {
         throw new Error("AsyncZipEntryReader: open() called more than once."); }
      this.openCalled = true;
      const zipFile = await NodeZlib.ZipFile.open(this.zipFilePath);
      try {
         if (!zipFile.has(this.entryName)) {
            throw new Error(`AsyncZipEntryReader: The ZIP archive contains no entry named "${this.entryName}".`); }
         const entry = await zipFile.get(this.entryName);
         if (this.closed) {                                                    // close() has been called while opening
            throw new Error("AsyncZipEntryReader: Closed while opening."); }
         this.contentIterator = entry.contentIterator(this.contentOptions); }
       catch (error) {
         await zipFile.close();
         throw error; }
      this.zipFile = zipFile; }

   /**
   * Reads the next chunk of the entry.
   *
   * @returns
   *    A promise for a byte array, or `undefined` at the end of the entry.
   */
   public async read() : Promise<Uint8Array | undefined> {
      this.checkNotBusy();
      if (this.finished) {
         return undefined; }
      if (!this.contentIterator) {
         throw new Error("AsyncZipEntryReader: The ZIP archive has not been opened."); }
      this.busy = true;
      try {
         return await this.readChunk(this.contentIterator); }
       catch (error) {
         this.finished = true;
         if (this.closed) {                                                    // an error caused by close() is not reported
            return undefined; }
         throw error; }
       finally {
         this.busy = false; }}

   /**
   * Closes the ZIP archive. Can be called multiple times (idempotent).
   * A pending `read()` then returns `undefined`.
   */
   public async close() : Promise<void> {
      if (this.closed) {
         return; }
      this.closed   = true;
      this.finished = true;
      const zipFile = this.takeZipFile();
      if (!zipFile) {
         return; }
      try {
         await this.contentIterator?.return?.(); }
       finally {
         await zipFile.close(); }}

   /**
   * Closes the reader. Called implicitly at the end of the scope of an `await using` declaration.
   */
   public [Symbol.asyncDispose]() : Promise<void> {
      return this.close(); }

   private async readChunk (contentIterator: AsyncIterator<Uint8Array>) : Promise<Uint8Array | undefined> {
      const result = await contentIterator.next();
      if (this.closed) {
         return undefined; }
      if (result.done) {
         this.finished = true;
         return undefined; }
      return result.value; }

   private checkNotBusy() {
      if (this.busy) {
         throw new Error("AsyncZipEntryReader: Called while a previous operation is still pending."); }}

   private takeZipFile() : NodeZlib.ZipFile | undefined {
      const zipFile = this.zipFile;
      this.zipFile = undefined;
      return zipFile; }}

//--- Buffered ZIP entry reader ------------------------------------------------

/**
* Options for the {@link BufferedAsyncZipEntryReader} constructor.
*/
export interface BufferedAsyncZipEntryReaderOptions extends AsyncZipEntryReaderOptions, BufferedAsyncReaderOptions {}

/**
* A buffered reader for bytes, text lines and JSON lines from an entry (subfile) of a ZIP archive.
*
* This is a {@link BufferedAsyncReader} with an {@link AsyncZipEntryReader} as the underlying reader.
*
* Usage:
* ```js
* await using reader = new BufferedAsyncZipEntryReader("archive.zip", "data.jsonl");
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
export class BufferedAsyncZipEntryReader extends BufferedAsyncReader {

   private zipEntryReader:             AsyncZipEntryReader;

   /**
   * Creates a buffered ZIP entry reader. The ZIP archive is opened by {@link open}.
   *
   * @param zipFilePath
   *    The path of the ZIP archive.
   * @param entryName
   *    The name of the entry within the ZIP archive.
   * @param options
   *    Optional settings, e.g. whether the CRC-32 checksum is verified, or the maximum line length.
   */
   public constructor (zipFilePath: string, entryName: string, options?: BufferedAsyncZipEntryReaderOptions) {
      const zipEntryReader = new AsyncZipEntryReader(zipFilePath, entryName, options);
      super(zipEntryReader, options);
      this.zipEntryReader = zipEntryReader; }

   /**
   * Opens the ZIP archive and starts reading the entry.
   */
   public open() : Promise<void> {
      return this.zipEntryReader.open(); }}
