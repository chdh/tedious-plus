/**
* General utilities for this package.
*
* @module
*/

import * as NodeFs from "node:fs/promises";

/**
* Throws an exception if the passed condition is not `true`.
*
* This is a TypeScript assertion function. After a call, the compiler narrows `cond` to `true`.
*
* @param cond
*    The condition to be checked.
* @param msg
*    An optional message for the exception.
* @throws Error
*    If `cond` is not `true`.
*/
export function assert (cond: boolean, msg?: string) : asserts cond {
   if (!cond) {
      throw new Error(msg ?? "Assertion failed."); }}

/**
* Returns a promise that is resolved after the specified time.
*
* @param ms
*    The delay time in milliseconds.
*/
export function sleep (ms: number) : Promise<void> {
   const promise: PromiseWithResolvers<void> = Promise.withResolvers();
   setTimeout(promise.resolve, ms);
   return promise.promise; }

/**
* Waits until a promise is settled, but at most for the specified time.
*
* @param promise
*    The promise to wait for. Its result value or rejection reason is ignored.
* @param ms
*    The maximum time to wait, in milliseconds.
* @returns
*    `true` if the promise has been settled, `false` if the timeout has elapsed.
*/
export function waitWithTimeout (promise: Promise<unknown>, ms: number) : Promise<boolean> {
   const result: PromiseWithResolvers<boolean> = Promise.withResolvers();
   const timer = setTimeout(timeoutHandler, ms);
   promise.then(settledHandler, settledHandler);
   return result.promise;
   function timeoutHandler() {
      result.resolve(false); }
   function settledHandler() {
      clearTimeout(timer);
      result.resolve(true); }}

/**
* Returns the name of the data type of a value, for use in error messages.
*
* For objects, the name of the constructor is returned (e.g. "Date"), or "object" if there is none.
* For other values, the result of `typeof` is returned.
*/
export function getTypeName (value: unknown) : string {
   if (value === null) {
      return "null"; }
   if (typeof value == "object") {
      return value.constructor?.name ?? "object"; }
   return typeof value; }

const nodeInspectSymbol = Symbol.for("nodejs.util.inspect.custom");
const nodeInspectPropForBareObj = {
   value (this: object) {
      return { ...this }; },
   enumerable: false };

/**
* Creates a bare object with a `null` prototype instead of a normal `Object` prototype.
*/
export function createBareObject<T extends object = Record<string, unknown>> () : T {
   const obj = Object.create(null);
   Object.defineProperty(obj, nodeInspectSymbol, nodeInspectPropForBareObj);
      // This suppresses the "[Object: null prototype]" output e.g. with `console.log()`.
   return obj; }

/**
* Converts a normal object into a bare object.
*/
export function toBareObject<T extends object> (obj: T) : T {
   const obj2 = createBareObject<T>();
   Object.assign(obj2, obj);
   return obj2; }

/**
* Creates an UTC date value which can be used for SQL server.
*
* Note that month values are from 1 to 12 here!
*/
export function createUtcDate (year: number, month: number, day: number, hour = 0, minute = 0, second = 0) : Date {
   return new Date(Date.UTC(year, month - 1, day, hour, minute, second)); }

/** @internal */
export function splitCommaSeparatedList (s: string) : string[] {
   const a = s.split(",").map(e => e.trim());
   if (a.length == 1 && !a[0]) {
      return []; }
   return a; }

/**
* Reads a text file completely and decodes it.
*
* A BOM (UTF-8, UTF-16 LE or UTF-16 BE) determines the encoding and takes precedence over the `encoding` argument.
* The BOM is removed. Invalid character data is reported as an error, instead of being replaced by U+FFFD.
*
* @param path
*    The path of the file.
* @param encoding
*    The encoding of the file, if it has no BOM, as a WHATWG encoding label accepted by `TextDecoder`,
*    e.g. `"windows-1252"`. Note that the label `"latin1"` means `windows-1252`, unlike with Node's `Buffer`.
*    The default is `"utf-8"`.
* @returns
*    A promise for the content of the file.
*
* @internal
*/
export async function readTextFile (path: string, encoding?: string) : Promise<string> {
   const data = await NodeFs.readFile(path);
   const effectiveEncoding = detectBomEncoding(data) ?? encoding ?? "utf-8";
   const decoder = createTextDecoder(effectiveEncoding);
   try {
      return decoder.decode(data); }
    catch (error) {
      throw new Error(`File "${path}" cannot be decoded with the encoding "${decoder.encoding}".`, {cause: error}); }}

// Creates a `TextDecoder` that reports invalid character data as an error.
// The decoder removes a BOM of its encoding.
function createTextDecoder (encoding: string) : TextDecoder {
   try {
      return new TextDecoder(encoding, {fatal: true}); }
    catch (error) {
      throw new Error(`Unknown encoding "${encoding}".`, {cause: error}); }}

// Returns the encoding indicated by the BOM at the start of the data, or `undefined` if there is no BOM.
function detectBomEncoding (data: Uint8Array) : string | undefined {
   if (data[0] == 0xEF && data[1] == 0xBB && data[2] == 0xBF) {
      return "utf-8"; }
   if (data[0] == 0xFF && data[1] == 0xFE) {
      return "utf-16le"; }
   if (data[0] == 0xFE && data[1] == 0xFF) {
      return "utf-16be"; }
   return undefined; }

/** @internal */
export function countLineBreaks (s: string) : number {
   let count = 0;
   let i = s.indexOf("\n");
   while (i >= 0) {
      count++;
      i = s.indexOf("\n", i + 1); }
   return count; }
