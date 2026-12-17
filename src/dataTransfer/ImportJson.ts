/**
* Helper functions for JSONL import.
*
* @internal @module
*/

import {Buffer} from 'node:buffer';
import {type AsyncReader, BufferedAsyncReader} from "../io/AsyncReader.ts";
import {type BulkLoadColumnDef} from "../utils/TediousUtils.ts";
import {type RowSource} from "./ImportMain.ts";

/**
* Reads the rows of a JSONL file as arrays of column values.
*
* Two formats are supported:
* - A header line with an array of column names, followed by data lines with arrays of values
*   or with objects.
* - Data lines with objects. The column names are taken from the keys of the first object,
*   so the first object must contain all keys.
*
* Objects with keys that are not contained in the column names are rejected.
*/
export class JsonLinesReader implements AsyncReader<any[]> {

   /**
   * The column names. Available after `init()`.
   */
   public  columnNames:                string[];

   private reader:                     BufferedAsyncReader;
   private columnNameSet:              Set<string>;
   private hasArrayHeader:             boolean;

   public constructor (byteReader: AsyncReader<Uint8Array>) {
      this.reader = new BufferedAsyncReader(byteReader); }

   /**
   * The number of the line last read, starting at 1. Can be used for error messages.
   */
   public get lineNumber() : number {
      return this.reader.lineNumber; }

   /**
   * Determines the column names. Must be called before `read()`.
   */
   public async init() : Promise<void> {
      const headerProbe = await this.reader.peekJsonLine();
      if (headerProbe === undefined) {
         throw new Error("No JSON lines in input file."); }
      if (Array.isArray(headerProbe)) {
         void await this.reader.readJsonLine();                                // consume array header line
         this.processArrayHeaderLine(headerProbe);
         this.hasArrayHeader = true; }
       else if (typeof headerProbe == "object" && headerProbe !== null) {
         this.processObjectLineProbe(headerProbe);
         this.hasArrayHeader = false; }
       else {
         throw new Error(`Unsupported JSONL file format at line ${this.reader.lineNumber + 1}.`); }   // the probed line has not been consumed
      this.columnNameSet = new Set(this.columnNames); }

   // Called after the header line has been consumed.
   private processArrayHeaderLine (hdr: any[]) {
      const lineNumber = this.reader.lineNumber;
      if (hdr.length == 0) {
         throw new Error(`Empty JSONL array header at line ${lineNumber}.`); }
      const names = new Set<string>();
      for (let i = 0; i < hdr.length; i++) {
         const name = hdr[i];
         if (typeof name != "string" || name.trim() == "") {
            throw new Error(`Element ${i + 1} of JSONL array header at line ${lineNumber} is not a non-blank string.`); }
         if (names.has(name)) {
            throw new Error(`Duplicate column name "${name}" in JSONL array header at line ${lineNumber}.`); }
         names.add(name); }
      this.columnNames = hdr; }

   // Called before the probed line has been consumed.
   private processObjectLineProbe (probeObject: object) {
      this.columnNames = Object.keys(probeObject);
      if (this.columnNames.length == 0) {
         throw new Error(`Empty JSONL header probe object at line ${this.reader.lineNumber + 1}.`); }}

   /**
   * Reads the next row.
   *
   * @returns
   *    A promise for the column values of the row, in the order of `columnNames`, or `undefined` at the end of the data.
   */
   public async read() : Promise<any[] | undefined> {
      const r = await this.reader.readJsonLine();
      if (r === undefined) {
         return undefined; }
      const lineNumber = this.reader.lineNumber;
      if (Array.isArray(r)) {
         if (!this.hasArrayHeader) {
            throw new Error(`JSON array at line ${lineNumber} is not allowed without an array header line.`); }
         if (r.length != this.columnNames.length) {
            throw new Error(`Number of elements in JSON array at line ${lineNumber} does not match header line.`); }
         return r; }
      if (typeof r == "object" && r !== null) {
         this.checkObjectKeys(r, lineNumber);
         return this.columnNames.map(name => (<any>r)[name]); }
      throw new Error(`Invalid JSON data format at line ${lineNumber}.`); }

   // Verifies that all keys of a data object are contained in the column names.
   private checkObjectKeys (obj: object, lineNumber: number) {
      for (const key of Object.keys(obj)) {
         if (!this.columnNameSet.has(key)) {
            throw new Error(`JSON object at line ${lineNumber} contains the key "${key}", which is not contained in the first JSON line.`); }}}

   /**
   * Closes the underlying reader.
   */
   public close() : Promise<void> {
      return this.reader.close(); }

   /**
   * Closes the reader. Called implicitly at the end of the scope of an `await using` declaration.
   */
   public [Symbol.asyncDispose]() : Promise<void> {
      return this.close(); }}

// Converts a JSON value, which is not `null`, into a value for Tedious.
type ValueConverter = (value: unknown) => unknown;

/**
* Returns the converter for the JSON values of a column, or `undefined` if the values are passed to Tedious unchanged.
*
* The converters decode the JSON representations of the export (see `ExportFormatTypeJsonlOptions` in the module
* `ExportMain`) and reject JSON types that Tedious would silently convert into wrong values (e.g. `"false"` into `true`
* for `bit`). Range checks and the validation of strings and GUIDs are left to Tedious and the server.
*/
function getValueConverter (colDef: BulkLoadColumnDef) : ValueConverter | undefined {
   switch (colDef.dataType.name) {
      case "Bit":            return convertBoolean;
      case "TinyInt":
      case "SmallInt":
      case "Int":            return convertInteger;
      case "BigInt":         return convertBigInt;
      case "Decimal":
      case "Numeric":
      case "Float":
      case "Real":
      case "Money":
      case "SmallMoney":     return convertNumber;
      case "Date":           return convertDate;
      case "Time":           return convertTime;
      case "DateTime":
      case "DateTime2":
      case "SmallDateTime":
      case "DateTimeOffset": return convertDateTime;
      case "Binary":
      case "VarBinary":
      case "Image":          return convertBinary;
      default:               return undefined; }}

function convertBoolean (value: unknown) : boolean {
   if (typeof value != "boolean") {
      throw new Error("Boolean value expected."); }
   return value; }

function convertInteger (value: unknown) : number {
   if (typeof value != "number" || !Number.isInteger(value)) {
      throw new Error("Integer number expected."); }
   return value; }

function convertNumber (value: unknown) : number {
   if (typeof value != "number") {
      throw new Error("Number expected."); }
   return value; }

// Accepts an object of the form `{"$bigint": "123"}`, as written by the export, or a safe integer number.
function convertBigInt (value: unknown) : bigint {
   if (typeof value == "number" && Number.isSafeInteger(value)) {
      return BigInt(value); }
   const s = (typeof value == "object" && value !== null) ? (<any>value).$bigint : undefined;
   if (typeof s != "string" || !/^-?\d+$/.test(s)) {
      throw new Error(`Object of the form {"$bigint": "123"} or safe integer number expected.`); }
   return BigInt(s); }

const dateRegex     = /^(\d{4})-(\d{2})-(\d{2})$/;
const timeRegex     = /^(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?$/;
const dateTimeRegex = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|[+-]\d{2}:\d{2})?)?$/;

// Accepts a string of the form `YYYY-MM-DD`.
function convertDate (value: unknown) : Date {
   const m = (typeof value == "string") ? dateRegex.exec(value) : null;
   if (!m) {
      throw new Error(`Date string of the form "YYYY-MM-DD" expected.`); }
   return createUtcDate(Number(m[1]), Number(m[2]), Number(m[3]), 0, 0, 0, 0); }

// Accepts a string of the form `hh:mm[:ss[.fff]]`. Tedious expects time values as a `Date` on 1970-01-01.
function convertTime (value: unknown) : Date {
   const m = (typeof value == "string") ? timeRegex.exec(value) : null;
   if (!m) {
      throw new Error(`Time string of the form "hh:mm:ss.fff" expected.`); }
   return createUtcDate(1970, 1, 1, Number(m[1]), Number(m[2]), Number(m[3] ?? 0), parseMilliseconds(m[4])); }

// Accepts an ISO 8601 string of the form `YYYY-MM-DD[Thh:mm[:ss[.fff]][Z|±hh:mm]]`.
// A value without a time zone is interpreted as UTC, so that the database receives the date and time as written.
function convertDateTime (value: unknown) : Date {
   const m = (typeof value == "string") ? dateTimeRegex.exec(value) : null;
   if (!m) {
      throw new Error(`Date/time string in ISO 8601 format expected, e.g. "2026-11-16T12:34:56.789Z".`); }
   const date = createUtcDate(Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0), Number(m[6] ?? 0), parseMilliseconds(m[7]));
   const offsetMinutes = parseTimeZoneOffset(m[8]);
   return new Date(date.getTime() - offsetMinutes * 60000); }

// Returns the milliseconds of a fraction of a second, given as a string of digits. Digits beyond milliseconds are ignored.
function parseMilliseconds (fraction: string | undefined) : number {
   if (!fraction) {
      return 0; }
   const digits = (fraction + "00").substring(0, 3);
   return Number(digits); }

// Returns the offset in minutes of a time zone designator (`Z` or `±hh:mm`), or 0 if there is none.
function parseTimeZoneOffset (zone: string | undefined) : number {
   if (!zone || zone == "Z") {
      return 0; }
   const sign = (zone[0] == "-") ? -1 : 1;
   const hours = Number(zone.substring(1, 3));
   const minutes = Number(zone.substring(4, 6));
   if (hours > 14 || minutes > 59) {
      throw new Error(`Invalid time zone offset "${zone}".`); }
   return sign * (hours * 60 + minutes); }

// Creates a `Date` from UTC date/time components. Components out of range (e.g. February 30) are rejected,
// because `Date` would silently roll them over into the next month.
function createUtcDate (year: number, month: number, day: number, hours: number, minutes: number, seconds: number, ms: number) : Date {
   const date = new Date(0);
   date.setUTCFullYear(year, month - 1, day);                                  // unlike Date.UTC(), this does not map the years 0 to 99 to 1900 to 1999
   date.setUTCHours(hours, minutes, seconds, ms);
   const valid =
      date.getUTCFullYear() == year && date.getUTCMonth() == month - 1 && date.getUTCDate() == day &&
      date.getUTCHours() == hours && date.getUTCMinutes() == minutes && date.getUTCSeconds() == seconds;
   if (!valid) {
      throw new Error("Date/time component out of range."); }
   return date; }

// Accepts a string of hex digits, as written by the export.
// The string is checked first, because `Buffer.from()` silently stops at the first invalid character.
function convertBinary (value: unknown) : Buffer {
   if (typeof value != "string" || !/^(?:[0-9a-fA-F]{2})*$/.test(value)) {
      throw new Error("String of hex digits expected."); }
   return Buffer.from(value, "hex"); }

/** @internal */
export class JsonRowSource implements RowSource {
   public  columnNames:                string[];
   public  rowCount:                   number = 0;
   private reader:                     JsonLinesReader;
   private valueConverters:            (ValueConverter | undefined)[];

   public constructor (inputFile: AsyncReader<Uint8Array>) {
      this.reader = new JsonLinesReader(inputFile); }

   public async init() {
      await this.reader.init();
      this.columnNames = this.reader.columnNames; }

   public setColumnDefs (columnDefs: BulkLoadColumnDef[]) {
      this.valueConverters = columnDefs.map(getValueConverter); }

   public async read() : Promise<any[] | undefined> {
      const values = await this.reader.read();
      if (values === undefined) {
         return undefined; }
      this.rowCount++;
      return values.map((value, i) => this.convertValue(value, i)); }

   public close() : Promise<void> {
      return this.reader.close(); }

   public [Symbol.asyncDispose]() : Promise<void> {
      return this.close(); }

   private convertValue (value: unknown, columnIndex: number) : unknown {
      if (value === undefined || value === null) {
         return null; }
      const converter = this.valueConverters[columnIndex];
      if (!converter) {
         return value; }
      try {
         return converter(value); }
       catch (error) {
         const columnName = this.columnNames[columnIndex];
         throw new Error(`Invalid value for column "${columnName}" at line ${this.reader.lineNumber}: ${(error as Error).message}`, {cause: error}); }}}
