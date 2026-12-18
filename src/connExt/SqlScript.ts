/**
* Execution of SQL scripts.
*
* @module
*/

import * as Tedious from "tedious";
import {type Connection, type BasicRequestOptions} from "../Connection.ts";
import {readTextFile} from "../utils/Utils.ts";
import {type ScriptBatch, splitScript, SqlScriptError} from "../sqlScript/ScriptSplitter.ts";
import {type PreparedVariables, type SubstitutedBatch, prepareVariables, substituteExpressions} from "../sqlScript/ScriptExpressions.ts";

/**
* Options for {@link SqlScriptConnExt.exec}.
*
* The option `timeoutMs` applies to each batch.
*/
export interface SqlScriptOptions extends BasicRequestOptions {

   /**
   * The delimiter mode.
   *
   * - `"GO"`: The text between `GO` lines is sent as one batch, as with SSMS and `sqlcmd`.
   *   A script without `GO` lines is sent as a single batch.
   * - `";"`: Each statement terminated by `;` is sent as a separate batch, as with SQL Workbench/J.
   *   Variables declared with `declare` are not visible in the following statements, and procedures, functions
   *   and triggers cannot be created in this mode, because their bodies contain `;`. A `GO` line is not recognized.
   *
   * @defaultValue "GO"
   */
   delimiter?:                         "GO" | ";";

   /**
   * Variables for JavaScript expressions in the script, as an object or a `Map`.
   *
   * When variables are passed, expressions in the form `${...}`, as in JS template literals, are replaced by their
   * values, e.g. `select * from ${tableName} where id > ${minId + 1}`. An expression ends at the first `}`.
   * Expressions within comments are ignored. Without variables, `${` is ordinary text.
   *
   * The values are inserted without SQL quoting. When a value is used within an SQL string literal
   * (e.g. `'${name}'`), `'` characters in the value must be doubled by the caller.
   * Values from untrusted sources must not be inserted, because of the risk of SQL injection.
   */
   variables?:                         Record<string, unknown> | Map<string, unknown>;

   /**
   * A callback for the messages of `PRINT` and of `RAISERROR` with a severity of 10 or lower,
   * e.g. `{onMessage: console.log}`. Without the callback, these messages are ignored.
   *
   * The server buffers the output of `PRINT`, so the messages usually arrive at the end of a batch.
   * `RAISERROR('...', 0, 1) WITH NOWAIT` sends a message immediately.
   */
   onMessage?:                         (message: string) => void; }

/**
* Options for {@link SqlScriptConnExt.execFile}.
*/
export interface SqlScriptFileOptions extends SqlScriptOptions {

   /**
   * The encoding of the script file, as a WHATWG encoding label, e.g. `"windows-1252"`.
   * A BOM (UTF-8, UTF-16 LE or UTF-16 BE) in the file takes precedence over this option.
   * Note that the label `"latin1"` means `windows-1252`, unlike with Node's `Buffer`.
   *
   * @defaultValue "utf-8"
   */
   encoding?:                          string; }

/**
* Functions for executing SQL scripts on a database connection.
*
* This class is accessed via {@link Connection.sqlScript}.
*/
export class SqlScriptConnExt {

   private connection:                 Connection;

   /**
   * Creates a `SqlScriptConnExt` object. Applications use {@link Connection.sqlScript} instead.
   */
   public constructor (connection: Connection) {
      this.connection = connection; }

   /**
   * Executes an SQL script given as a string.
   *
   * The script is split into batches (see option `delimiter`), which are executed one after the other in the scope
   * of the session. Local temporary tables (`#tmp`) and changed settings persist from one batch to the next.
   * Result sets of `select` statements are discarded.
   *
   * The execution stops after the first batch that fails, unlike with SSMS, which continues with the next batch.
   * The error message contains the line number in the script. Within a batch, many errors only terminate the current
   * statement, unless `XACT_ABORT` is `ON` (e.g. with the Tedious connection option `abortTransactionOnError`).
   *
   * The script is not executed within a transaction. When the script fails, a transaction opened by the script
   * may remain open on the connection. `set xact_abort on` is recommended for scripts that use transactions.
   *
   * Usage:
   * ```js
   * await conn.sqlScript.exec("create table t1 (id int)\nGO\ninsert into t1 values (1)");
   * await conn.sqlScript.exec("select * into ${target} from t1", {variables: {target: "t2"}});
   * ```
   *
   * @param script
   *    The text of the SQL script.
   * @param options
   *    Optional settings, e.g. the delimiter mode and the variables for expressions.
   * @returns
   *    A promise for the number of batches executed. The promise is rejected when the script fails.
   */
   public exec (script: string, options: SqlScriptOptions = {}) : Promise<number> {
      return this.execScript(script, undefined, options); }

   /**
   * Executes an SQL script from a text file.
   *
   * The notes of {@link SqlScriptConnExt.exec} apply.
   *
   * Usage:
   * ```js
   * await conn.sqlScript.execFile("scripts/create.sql");
   * await conn.sqlScript.execFile("scripts/update.sql", {delimiter: ";", onMessage: console.log});
   * ```
   *
   * @param path
   *    The path of the script file.
   * @param options
   *    Optional settings, e.g. the delimiter mode, the variables for expressions and the encoding of the file.
   * @returns
   *    A promise for the number of batches executed. The promise is rejected when the script fails.
   */
   public async execFile (path: string, options: SqlScriptFileOptions = {}) : Promise<number> {
      const script = await readTextFile(path, options.encoding);
      const batchCount = await this.execScript(script, path, options);
      return batchCount; }

   private async execScript (script: string, scriptName: string | undefined, options: SqlScriptOptions) : Promise<number> {
      const delimiter = options.delimiter ?? "GO";
      if (delimiter != "GO" && delimiter != ";") {
         throw new Error(`Invalid delimiter "${String(delimiter)}".`); }
      const hasExpressions = options.variables !== undefined;
      const variables = prepareVariables(options.variables ?? {});
      const batches = convertScriptErrors(scriptName, () => splitScript(script, delimiter, hasExpressions));
      using messageListener = new MessageListener(this.connection.tediousConnection, options.onMessage);
      for (const batch of batches) {
         await this.execBatch(batch, variables, scriptName, options.timeoutMs, messageListener); }
      return batches.length; }

   private async execBatch (batch: ScriptBatch, variables: PreparedVariables, scriptName: string | undefined, timeoutMs: number | undefined, messageListener: MessageListener) {
      const substitutedBatch = convertScriptErrors(scriptName, () => substituteExpressions(batch, variables));
      try {
         await this.connection.execSql(substitutedBatch.sql, {timeoutMs}); }
       catch (error) {
         messageListener.rethrowCallbackError();                               // the error of the callback takes precedence
         throw createBatchError(error, batch, substitutedBatch, scriptName); }
      messageListener.rethrowCallbackError(); }}

//--- Messages -----------------------------------------------------------------

// Passes the info messages of the Tedious connection to the `onMessage` callback while a script is executed.
// An exception of the callback must not get into Tedious. It is stored and rethrown after the current batch.
class MessageListener implements Disposable {

   private tediousConnection:          Tedious.Connection;
   private callback:                   ((message: string) => void) | undefined;
   private hasCallbackError:           boolean = false;
   private callbackError:              unknown;

   public constructor (tediousConnection: Tedious.Connection, callback: ((message: string) => void) | undefined) {
      this.tediousConnection = tediousConnection;
      this.callback          = callback;
      if (callback) {
         tediousConnection.addListener("infoMessage", this.infoMessageHandler); }}

   public [Symbol.dispose]() {
      this.tediousConnection.removeListener("infoMessage", this.infoMessageHandler); }

   public rethrowCallbackError() {
      if (this.hasCallbackError) {
         throw this.callbackError; }}

   // After an exception of the callback, the callback is not called again.
   private infoMessageHandler = (info: {message: string}) => {
      if (this.hasCallbackError) {
         return; }
      try {
         this.callback!(info.message); }
       catch (error) {
         this.hasCallbackError = true;
         this.callbackError    = error; }}; }

//--- Error messages -----------------------------------------------------------

function createScriptError (scriptName: string | undefined, lineNumber: number, message: string, cause: unknown) : Error {
   const scriptRef = (scriptName === undefined) ? "SQL script" : `SQL script "${scriptName}"`;
   return new Error(`Error in ${scriptRef} at line ${lineNumber}: ${message}`, {cause}); }

// Calls a function and converts a `SqlScriptError` thrown by it into an error with the script position.
function convertScriptErrors<T> (scriptName: string | undefined, f: () => T) : T {
   try {
      return f(); }
    catch (error) {
      if (error instanceof SqlScriptError) {
         throw createScriptError(scriptName, error.lineNumber, error.message, error); }
      throw error; }}

// Creates the error for a failed batch, with the script line of the first `RequestError`.
// For other errors (e.g. timeouts or connection errors), the line of the batch start is reported.
function createBatchError (error: unknown, batch: ScriptBatch, substitutedBatch: SubstitutedBatch, scriptName: string | undefined) : Error {
   const requestError = getFirstRequestError(error);
   const message = requestError?.message ?? getErrorMessage(error);
   const lineNumber = getScriptLineNumber(requestError, batch, substitutedBatch);
   return createScriptError(scriptName, lineNumber, message, error); }

// Tedious passes an `AggregateError` when a batch produces several errors. The first error is used, because later
// errors are often consequences of the first one.
function getFirstRequestError (error: unknown) : Tedious.RequestError | undefined {
   if (error instanceof Tedious.RequestError) {
      return error; }
   if (error instanceof AggregateError) {
      return error.errors.find(e => e instanceof Tedious.RequestError); }
   return undefined; }

// When the error occurred in a called procedure (`procName` is set), its line number refers to the procedure,
// so the line of the batch start is reported instead.
function getScriptLineNumber (requestError: Tedious.RequestError | undefined, batch: ScriptBatch, substitutedBatch: SubstitutedBatch) : number {
   if (!requestError?.lineNumber || requestError.procName) {
      return batch.lineNumber; }
   return substitutedBatch.mapLine(requestError.lineNumber); }

function getErrorMessage (error: unknown) : string {
   return (error instanceof Error) ? error.message : String(error); }
