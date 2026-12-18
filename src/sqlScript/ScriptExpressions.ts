/**
* Substitution of the expressions `${...}` in the batches of SQL scripts.
*
* @internal @module
*/

import {countLineBreaks} from "../utils/Utils.ts";
import {type ScriptBatch, SqlScriptError} from "./ScriptSplitter.ts";

/**
* The variables for the expressions of an SQL script, as an object or a `Map`.
*/
export type ScriptVariables = Record<string, unknown> | Map<string, unknown>;

/**
* The variables, prepared for the evaluation of the expressions.
*/
export interface PreparedVariables {
   names:                              string[];
   values:                             unknown[]; }

/**
* A batch after the substitution of the expressions.
*/
export interface SubstitutedBatch {
   sql:                                string;                                 // the SQL text with the values of the expressions
   mapLine:                            (batchLine: number) => number; }        // maps a line number within `sql` (e.g. from a server error) to the line number in the script

// The line information of an inserted value, for the line mapping.
interface InsertedValue {
   valueStartLine:                     number;                                 // the line within the substituted batch at which the value starts
   valueLineBreaks:                    number;                                 // the number of line breaks in the value
   exprLineBreaks:                     number;                                 // the number of line breaks in the original expression text, including "${" and "}"
   exprLineNumber:                     number; }                               // the line number of "${" in the script

const identifierRegex   = /^[\p{ID_Start}$_][\p{ID_Continue}$\u200C\u200D]*$/u;
const objectStringRegex = /^\[object [^\]]*\]$/;                               // the default string representation of objects, e.g. "[object Object]" or "[object Map]"

/**
* Prepares the variables for the evaluation of the expressions and checks the variable names.
*
* @throws Error
*    If a variable name is not a valid JavaScript identifier.
*/
export function prepareVariables (variables: ScriptVariables) : PreparedVariables {
   const entries = (variables instanceof Map) ? [...variables] : Object.entries(variables);
   const names  = entries.map(e => e[0]);
   const values = entries.map(e => e[1]);
   for (const name of names) {
      checkVariableName(name); }
   return {names, values}; }

// The regex ensures that the name is a single identifier (not e.g. "a,b" or "a = 1", which `new Function()` would
// accept as parameter declarations). The compilation rejects reserved words (e.g. "class") and names that are not
// allowed in strict mode (e.g. "eval").
function checkVariableName (name: string) {
   if (typeof name == "string" && identifierRegex.test(name) && isAllowedParameterName(name)) {
      return; }
   throw new Error(`Invalid variable name "${String(name)}". Variable names must be valid JavaScript identifiers.`); }

function isAllowedParameterName (name: string) : boolean {
   try {
      compileExpression([name], "0");
      return true; }
    catch {
      return false; }}

/**
* Replaces the expressions of a batch by their values.
*
* @param batch
*    A batch returned by `splitScript()`.
* @param variables
*    The variables for the evaluation of the expressions.
* @throws SqlScriptError
*    If the evaluation of an expression fails or its value is `undefined`.
*/
export function substituteExpressions (batch: ScriptBatch, variables: PreparedVariables) : SubstitutedBatch {
   const parts: string[] = [];
   const insertedValues: InsertedValue[] = [];
   let pos = 0;                                                                // position in `batch.sql`
   let line = 1;                                                               // line within the substituted batch
   for (const expr of batch.expressions) {
      const textBefore = batch.sql.substring(pos, expr.offset);
      const exprSource = batch.sql.substring(expr.offset, expr.offset + expr.length);
      const value = evaluateExpression(exprSource, expr.lineNumber, variables);
      line += countLineBreaks(textBefore);
      const valueLineBreaks = countLineBreaks(value);
      insertedValues.push({valueStartLine: line, valueLineBreaks, exprLineBreaks: countLineBreaks(exprSource), exprLineNumber: expr.lineNumber});
      line += valueLineBreaks;
      parts.push(textBefore, value);
      pos = expr.offset + expr.length; }
   parts.push(batch.sql.substring(pos));
   const sql = parts.join("");
   const mapLine = (batchLine: number) => mapBatchLine(batchLine, batch.lineNumber, insertedValues);
   return {sql, mapLine}; }

// Maps a line within a substituted batch to the line in the script.
// A line within an inserted multi-line value is mapped to the line of the expression.
function mapBatchLine (batchLine: number, batchStartLine: number, insertedValues: InsertedValue[]) : number {
   let correction = 0;
   for (const v of insertedValues) {
      if (batchLine < v.valueStartLine) {
         break; }
      if (batchLine <= v.valueStartLine + v.valueLineBreaks) {
         return v.exprLineNumber; }
      correction += v.exprLineBreaks - v.valueLineBreaks; }
   return batchStartLine + batchLine - 1 + correction; }

// Evaluates an expression and returns its value as a string.
function evaluateExpression (exprSource: string, lineNumber: number, variables: PreparedVariables) : string {
   const exprText = exprSource.substring(2, exprSource.length - 1);            // without "${" and "}"
   try {
      const fn = compileExpression(variables.names, exprText);
      const value = fn(...variables.values);
      if (value === undefined) {
         throw new Error("The value is undefined."); }
      // eslint-disable-next-line @typescript-eslint/no-base-to-string -- the value is converted as in template literals, plain objects are rejected below
      const s = String(value);
      if (typeof value == "object" && objectStringRegex.test(s)) {
         throw new Error("The value is an object without a string representation."); }
      return s; }
    catch (error) {
      const message = (error instanceof Error) ? error.message : String(error);
      throw new SqlScriptError(`Error in expression "${exprSource}": ${message}`, lineNumber, {cause: error}); }}

// The expression text is enclosed in line breaks, so that a `//` comment at its end does not comment out the `);`.
function compileExpression (names: string[], exprText: string) : (...args: unknown[]) => unknown {
   const body = '"use strict"; return (\n' + exprText + '\n);';
   // eslint-disable-next-line no-new-func -- evaluation of the expressions in SQL scripts, which are trusted code like the calling program
   return <(...args: unknown[]) => unknown>new Function(...names, body); }
