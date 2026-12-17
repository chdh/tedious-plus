/**
* JSONL export: A row writer that converts the column values to JSON and writes one line per row.
*
* @internal @module
*/

import {Buffer} from 'node:buffer';
import {assert, getTypeName} from "../utils/Utils.ts";
import {type AsyncWriter, BufferedAsyncWriter} from "../io/AsyncWriter.ts";
import {type Tedious_ColumnMetadata} from "../utils/TediousFixes.ts";
import {type ArrayRowMetadata, convertArrayRowToObjectRow} from "../utils/TediousUtils.ts";
import {type ExportFormatTypeJsonlOptions} from "./ExportMain.ts";

/**
* Creates a header line for the JSONL array export.
*
* The header line has the form:
* ```json
* ["col1", "col2", "col3", ...]
* ```
*/
function genJsonArrayHeader (metadata: ArrayRowMetadata) : string {
   const colNames = metadata.map(e => e.colName);
   const json = JSON.stringify(colNames);
   assert(json !== undefined);
   return json; }

/**
* Verifies that the column names are unique. This is required for the JSONL object export,
* because a duplicate column name would overwrite a property of the row object.
*
* @throws Error
*    If a column name occurs more than once.
*/
function checkUniqueColumnNames (metadata: ArrayRowMetadata) : void {
   const colNames = new Set<string>();
   for (const colMetadata of metadata) {
      const colName = colMetadata.colName;
      if (colNames.has(colName)) {
         throw new Error(`Duplicate column name "${colName}". Column names must be unique for the JSONL object row shape.`); }
      colNames.add(colName); }}

/**
* Converts a Tedious database column value into a JavaScript value for `JSON.stringify()`.
*
* The conversion is described in `ExportFormatTypeJsonlOptions` in the module `ExportMain`.
*
* @throws Error
*    If the data type of the value is not supported.
*/
function jsonExportValueShaper (value: any, colMetadata: Tedious_ColumnMetadata) : any {
   if (value === undefined || value === null) {
      return null; }
   if (isBigIntColumn(colMetadata) || typeof value == "bigint") {
      return {$bigint: String(value)}; }                                       // Tedious delivers bigint values as strings
   switch (typeof value) {
      case "string":  return value;
      case "number":  return value;
      case "boolean": return value; }
   if (value instanceof Date) {
      return formatDateValue(value, colMetadata); }
   if (Buffer.isBuffer(value)) {
      return value.toString("hex"); }
   throw new Error(`Unsupported Tedious data type, metaDataType="${colMetadata.type.name}", valueType="${getTypeName(value)}".`); }

// Returns `true` for a column with the SQL data type `bigint`.
// SQL Server sends nullable `bigint` columns with the data type `IntN` and a data length of 8.
function isBigIntColumn (colMetadata: Tedious_ColumnMetadata) : boolean {
   switch (colMetadata.type.name) {
      case "BigInt": return true;
      case "IntN":   return colMetadata.dataLength == 8;
      default:       return false; }}

// Formats a date/time value. Only the column data types `date` and `time` need a special format.
// Tedious delivers `time` values as a `Date` on 1970-01-01.
//
// Note that for `DateTimeOffset` values the time zone information is not correct.
// See https://github.com/tediousjs/tedious/issues/1107#issuecomment-6917723157
function formatDateValue (value: Date, colMetadata: Tedious_ColumnMetadata) : string {
   const isoString = value.toISOString();
   switch (colMetadata.type.name) {
      case "Date": return isoString.substring(0, 10);                          // e.g. "2026-11-16"
      case "Time": return isoString.substring(11, 23);                         // e.g. "12:34:56.789"
      default:     return isoString; }}

/**
* Writes rows of column values in the JSONL format into a byte writer.
*
* `init()` must be called before `write()`. `close()` also closes the underlying byte writer.
*/
export class JsonRowWriter implements AsyncWriter<any[]> {
   private rowShape:                   "object" | "array";
   private out:                        BufferedAsyncWriter;
   private metadata:                   ArrayRowMetadata;

   /**
   * @param fileWriter
   *    The underlying byte writer, e.g. for a file or a ZIP entry.
   * @param metadata
   *    The metadata of the columns, in the order of the column values passed to `write()`.
   * @param options
   *    The JSONL format options.
   */
   public constructor (fileWriter: AsyncWriter<Uint8Array>, metadata: ArrayRowMetadata, options?: ExportFormatTypeJsonlOptions) {
      this.rowShape = options?.rowShape ?? "object";
      this.out = new BufferedAsyncWriter(fileWriter);
      this.metadata = metadata; }

   /**
   * Validates the options and the column names, and writes the header line for the `"array"` row shape.
   */
   public async init() : Promise<void> {
      switch (this.rowShape) {
         case "object": {
            checkUniqueColumnNames(this.metadata);
            break; }
         case "array": {
            const header = genJsonArrayHeader(this.metadata);
            await this.out.writeLine(header);
            break; }
         default: {
            throw new Error("Undefined export JSONL rowShape."); }}}

   /**
   * Writes the remaining buffered data and closes the underlying byte writer.
   */
   public async close() : Promise<void> {
      await this.out.close(); }

   /**
   * Discards the buffered data and aborts the underlying byte writer.
   *
   * @param error
   *    The error that caused the abort. It is passed on to the underlying byte writer.
   */
   public async abort (error?: unknown) : Promise<void> {
      await this.out.abort(error); }

   /**
   * Aborts the writer, unless it has already been closed.
   * Called implicitly at the end of the scope of an `await using` declaration.
   */
   public [Symbol.asyncDispose]() : Promise<void> {
      return this.abort(); }

   /**
   * Writes a row as a JSON line.
   *
   * @param row
   *    The column values of the row.
   */
   public async write (row: any[]) : Promise<void> {
      const metadata = this.metadata;
      const row2 = row.map((value, i) => jsonExportValueShaper(value, metadata[i]));
      switch (this.rowShape) {
         case "object": {
            const obj = convertArrayRowToObjectRow(row2, metadata);
            await this.out.writeJsonLine(obj);
            break; }
         case "array": {
            await this.out.writeJsonLine(row2);
            break; }}}}