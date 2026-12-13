/**
* Main module for database data import. It provides the import options and the main import function.
*
* @module
*/

import {type AsyncReader, AsyncReaderIterator} from "../io/AsyncReader.ts";
import {AsyncFileReader} from "../io/AsyncFileReader.ts";
import {AsyncZipEntryReader} from "../io/AsyncZipEntryReader.ts";
import {type BulkLoadColumnDef} from "../utils/TediousUtils.ts";
import {type TableRef} from "../connExt/Catalog.ts";
import {type Connection, type BulkLoadOptions} from "../Connection.ts";
import {JsonRowSource} from "./ImportJson.ts";

/**
* Options for the JSON Lines format (JSONL), with one JSON value per line, encoded as UTF-8.
*
* Both row shapes of the export are supported (see `ExportFormatTypeJsonlOptions` in the module `ExportMain`):
*
* - A header line with an array of column names, followed by lines with arrays of column values.
* - Lines with objects. The column names are taken from the keys of the first object, so the first object
*   must contain all keys. Keys that are omitted in later objects are imported as `NULL`.
*
* Blank lines and comment lines (starting with `//`) are skipped.
*
* The column values are expected in the representation written by the export. In addition, `bigint` values
* can be given as numbers, and date/time values without a time zone are interpreted as UTC.
*/
export interface ImportFormatTypeJsonlOptions {

   /**
   * The format type.
   */
   type:                               "jsonl"; }

/**
* Options for the import format.
*/
export type ImportFormatOptions = ImportFormatTypeJsonlOptions;

/**
* Options for importing from a file.
*/
export interface ImportInputTypeFileOptions {

   /**
   * The input type.
   */
   type:                               "file";

   /**
   * The path of the input file.
   */
   path:                               string; }

/**
* Options for importing from an entry (subfile) of a ZIP archive.
*/
export interface ImportInputTypeZipOptions {

   /**
   * The input type.
   */
   type:                               "zip";

   /**
   * The path of the ZIP archive.
   */
   zipPath:                            string;

   /**
   * The name of the entry within the ZIP archive.
   */
   entryName:                          string; }

/**
* Options for the import input.
*/
export type ImportInputOptions = ImportInputTypeFileOptions | ImportInputTypeZipOptions;

/**
* Options for the bulk load, which is used to insert the rows.
*/
export interface ImportBulkLoadOptions {

   /**
   * The number of milliseconds before the import is considered failed, or 0 for no timeout.
   * The timeout applies to the whole import, because the server responds only after all rows have been sent.
   *
   * @defaultValue 3600000 (1 hour)
   */
   timeoutMs?:                         number;

   /**
   * `true` to check the constraints of the table (T-SQL `CHECK_CONSTRAINTS`).
   *
   * @defaultValue true
   */
   checkConstraints?:                  boolean;

   /**
   * `true` to fire the insert triggers of the table (T-SQL `FIRE_TRIGGERS`).
   *
   * @defaultValue false
   */
   fireTriggers?:                      boolean;

   /**
   * `true` to keep `NULL` values, `false` to replace them by the default values of the columns (T-SQL `KEEP_NULLS`).
   *
   * @defaultValue true
   */
   keepNulls?:                         boolean;

   /**
   * `true` to lock the table with a bulk update (BU) lock during the import, which makes the import faster (T-SQL `TABLOCK`).
   *
   * @defaultValue true
   */
   lockTable?:                         boolean;

   /**
   * The order of the rows in the input file, e.g. `{id: "ASC"}`. When it matches the clustered index of the table,
   * the server can skip sorting the rows (T-SQL `ORDER`).
   */
   order?:                             Record<string, "ASC" | "DESC">; }

/**
* Options for the table import.
*/
export interface ImportTableOptions {

   /**
   * The import format.
   *
   * @defaultValue `{type: "jsonl"}`
   */
   format?:                            ImportFormatOptions;

   /**
   * The input file or ZIP archive entry.
   */
   input:                              ImportInputOptions;

   /**
   * Options for the bulk load, which is used to insert the rows.
   */
   bulkLoad?:                          ImportBulkLoadOptions; }

const defaultBulkLoadTimeoutMs = 3600 * 1000;

async function createInputFile (options: ImportInputOptions) : Promise<Required<AsyncReader<Uint8Array>>> {
   switch (options.type) {
      case "file": {
         const fileReader = new AsyncFileReader(options.path);
         await fileReader.open();
         return fileReader; }
      case "zip": {
         const zipReader = new AsyncZipEntryReader(options.zipPath, options.entryName);
         await zipReader.open();
         return zipReader; }
      default: {
         throw new Error("Undefined import input type."); }}}

/** @internal */
export interface RowSource extends Required<AsyncReader<any[]>> {
   columnNames:                        string[];                               // column names of the input data source
   rowCount:                           number;                                 // intended for future progress indicator
   setColumnDefs (columnDefs: BulkLoadColumnDef[]) : void; }                   // sets the column definitions of the database table, must be called before read()

async function createRowSource (inputFile: AsyncReader<Uint8Array>, options?: ImportFormatOptions) : Promise<RowSource> {
   switch (options?.type ?? "jsonl") {
      case "jsonl": {
         const rowSource = new JsonRowSource(inputFile);
         await rowSource.init();
         return rowSource; }
      default: {
         throw new Error("Undefined import format type."); }}}

function genBulkLoadOptions (options?: ImportBulkLoadOptions) : BulkLoadOptions {
   return {
      timeoutMs:                       options?.timeoutMs ?? defaultBulkLoadTimeoutMs,
      checkConstraints:                options?.checkConstraints ?? true,
      fireTriggers:                    options?.fireTriggers ?? false,
      keepNulls:                       options?.keepNulls ?? true,
      lockTable:                       options?.lockTable ?? true,
      order:                           options?.order }; }

/**
* Imports rows of tabular data from a file into a database table.
*
* This is the function used by `DataTransferConnExt.importTable()`.
*
* @param conn
*    The database connection.
* @param table
*    The table name or a resolved table.
* @param options
*    The input file or ZIP archive entry, and optional settings for the format and the bulk load.
* @returns
*    A promise for the number of rows imported.
*/
export async function importTable (conn: Connection, table: TableRef, options: ImportTableOptions) : Promise<number> {
   let inputFile: Required<AsyncReader<Uint8Array>> | undefined = undefined;
   let rowSource: RowSource | undefined = undefined;
   try {
      inputFile = await createInputFile(options.input);
      rowSource = await createRowSource(inputFile, options.format);
      const columnNames = rowSource.columnNames;
      const resolvedTable = await conn.catalog.toResolvedTable(table);
      const columnDefs = await conn.catalog.getBulkLoadColumnDefs(resolvedTable, columnNames);
      rowSource.setColumnDefs(columnDefs);
      const rowSourceIterator = new AsyncReaderIterator(rowSource);
      const bulkLoadOptions = genBulkLoadOptions(options.bulkLoad);
      const rowCount = await conn.bulkLoad(resolvedTable, columnDefs, rowSourceIterator, bulkLoadOptions);
      await rowSource.close();
      await inputFile.close();                                                 // already closed by rowSource.close(), only as a safeguard
      return rowCount; }
    catch (error) {
      await closeAfterError(rowSource);
      await closeAfterError(inputFile);                                        // also needed when createRowSource() has failed
      throw error; }}

// Closes a reader after an error.
async function closeAfterError (reader: AsyncReader<unknown> | undefined) : Promise<void> {
   try {
      await reader?.close?.(); }
    catch {
      /* The original error takes precedence over an error of close(). */ }}
