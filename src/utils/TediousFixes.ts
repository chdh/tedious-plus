/**
* This module provides temporary workarounds for problems with the current Tedious API.
*
* @internal @module
*/

import * as Tedious from "tedious";
import {createBareObject} from "./Utils.ts";

// Temporary solution for as long as the Tedious package does not export these
// types in an ordinary manner:

import {type Column as Tedious_Column} from "tedious/lib/token/row-token-parser.js";
import {type ColumnMetadata as Tedious_ColumnMetadata} from "tedious/lib/token/colmetadata-token-parser.js";
export {type Options as Tedious_BulkLoadOptions} from "tedious/lib/bulk-load.js";
export type {Tedious_Column, Tedious_ColumnMetadata};
export type Tedious_ArrayRow = Tedious_Column[];
export type Tedious_ObjectRow = Record<string, Tedious_Column>;
export type Tedious_ComboRow = Tedious_ArrayRow & Tedious_ObjectRow;
   // The actual Type at runtime depends on config.options.useColumnNames.
export type Tedious_BulkLoadRow = unknown[] | Record<string, unknown>;
export type Tedious_ArrayRowMetadata = Tedious_ColumnMetadata[];
export type Tedious_ObjectRowMetadata = Record<string, Tedious_ColumnMetadata>;
export type Tedious_ComboRowMetadata = Tedious_ArrayRowMetadata & Tedious_ObjectRowMetadata;
   // The actual Type at runtime depends on config.options.useColumnNames.
export type Tedious_DataType = typeof Tedious.TYPES.Bit;
   // The type of a Tedious data type object, e.g. `Tedious.TYPES.Int`.

// This interface exists as `ColumnOptions` in Tedious src/bulk-load.ts, but is not exported there.
// It should be replaced by the Tedious type when Tedious exports it in the future.
// Note that a `collation` option is missing which would probably be relevant for Char and VarChar columns
// that use a different collation than the database collation.
export interface Tedious_BulkLoadColumnOptions {
   length?:                  number;
   precision?:               number;
   scale?:                   number;
   objName?:                 string;
   nullable?:                boolean; }

// The current Tedious implementation does not pass the `error` and `rowCount` values to the `requestCompleted` event.
// In some cases (e.g. EINVALIDSTATE, ECLOSE, socket errors) the error is only passed to the completion callback
// of the request and not stored in `request.error`.
// Therefore the completion callback of the request is intercepted for the duration of one execution.
// Hopefully the PR #1820 will fix that. See https://github.com/tediousjs/tedious/pull/1820
export type Tedious_RequestCompletionCallback = (error: Error | null | undefined, rowCount?: number, rows?: any) => void;
export function interceptRequestCompletion (request: Tedious.Request, handler: Tedious_RequestCompletionCallback) {
   const originalCallback = request.userCallback;                              // (warning: `userCallback` is an internal field)
   request.userCallback = interceptedCallback;
   function interceptedCallback (error: Error | null | undefined, rowCount?: number, rows?: any) {
      request.userCallback = originalCallback;
         // The original callback is restored first, so that the request can be re-executed from within a callback.
      try {
         handler(error, rowCount, rows); }
       finally {
         originalCallback.call(request, error, rowCount, rows); }}}

// Same as `interceptRequestCompletion()` but for `BulkLoad`.
export type Tedious_BulkLoadCompletionCallback = (err: Error | undefined | null, rowCount?: number) => void;
export function interceptBulkLoadCompletion (bulkLoad: Tedious.BulkLoad, handler: Tedious_BulkLoadCompletionCallback) {
   const originalCallback = bulkLoad.callback;                                 // (warning: `callback` is an internal field)
   bulkLoad.callback = interceptedCallback;
   function interceptedCallback (error: Error | undefined | null, rowCount?: number) {
      bulkLoad.callback = originalCallback;
      try {
         handler(error, rowCount); }
       finally {
         originalCallback.call(bulkLoad, error, rowCount); }}}

// Currently the callback argument of the `Request` constructor and of `Connection.newBulkLoad()` is not optional.
// This dummy function is used where the parameter is required.
// Hopefully the PR #1820 will fix that. See https://github.com/tediousjs/tedious/pull/1820
export function dummyCallback() {}

// Returns `true` if the request is currently being executed on a connection.
// Returns `false` if the request has not yet been executed or if its execution has already completed.
// Tedious sets `connection.request` when the request is sent and clears it before the completion callback is called.
export function isRequestActive (request: Tedious.Request) : boolean {
   const connection = request.connection;
   return !!connection && connection.request === request; }                    // (warning: `request` is an internal field)

// Verifies that the connection options are compatible with this package.
// Returns an error message, or `undefined` otherwise.
export function checkConnectionOptions (tediousConnection: Tedious.Connection | undefined) : string | undefined {
   const options = tediousConnection?.config?.options;
   if (!options) {
      return undefined; }
   if (options.useColumnNames) {
      return "The Tedious connection option useColumnNames is not compatible with this package."; }
   if (options.rowCollectionOnDone) {
      return "The Tedious connection option rowCollectionOnDone is not compatible with this package."; }
   if (options.rowCollectionOnRequestCompletion) {
      return "The Tedious connection option rowCollectionOnRequestCompletion is not compatible with this package."; }
   return undefined; }

// Verifies that the connection options are compatible for import/export.
export function checkConnectionOptionsForImportExport (tediousConnection: Tedious.Connection) {
   const options = tediousConnection.config?.options;
   if (!options) {
      return; }
   if (!options.useUTC) {
      throw new Error("The Tedious connection option useUTC=false is not supported for data import/export."); }}

// This is a copy of the function `toColumnsMap()` in Tedious/src/token/row-token-parser.ts.
// It converts a `Tedious_ArrayRow` into a `Tedious_ObjectRow`.
export function convertTediousArrayRowToTediousObjectRow (arrayRow: Tedious_ArrayRow) : Tedious_ObjectRow {
   const columnsMap: Tedious_ObjectRow = createBareObject();
   for (const column of arrayRow) {
      columnsMap[column.metadata.colName] ??= column; }
   return columnsMap; }

// This is a copy of a code sequence in Tedious/src/token/handler.ts in function `onColMetadata()`.
// It converts a `Tedious_ArrayRowMetadata` into a `Tedious_ObjectRowMetadata`.
export function convertArrayRowMetadataToObjectRowMetadata (arrayRowMetadata: Tedious_ArrayRowMetadata) : Tedious_ObjectRowMetadata {
   const obj: Tedious_ObjectRowMetadata = createBareObject();
   for (const col of arrayRowMetadata) {
      obj[col.colName] ??= col; }
   return obj; }

// Returns `true` if a field has the data type `rowversion`.
export function isRowversion (colMetadata: Tedious_ColumnMetadata) : boolean {
   return colMetadata.userType == 0x50; }

// Returns `true` if a field is nullable.
export function isNullable (colMetadata: Tedious_ColumnMetadata) : boolean {
   return (colMetadata.flags & 1) != 0; }                  // lowest bit in flags is fNullable (TDS specs 2.2.7.4 COLMETADATA)

// Converts a nullable "N" data type (e.g. `IntN`) into the corresponding concrete data type (e.g. `Int`).
// SQL Server uses the "N" data types in the column metadata for nullable columns and for all `decimal` and `numeric`
// columns. They are not implemented in Tedious and cannot be used e.g. for `BulkLoad.addColumn()`.
export function convertNullableDataType (dataType: Tedious_DataType, dataLength: number | undefined) : Tedious_DataType {
   const types = Tedious.TYPES;
   switch (dataType.name) {
      case "IntN":      return selectDataTypeByLength(dataType, dataLength, {1: types.TinyInt, 2: types.SmallInt, 4: types.Int, 8: types.BigInt});
      case "FloatN":    return selectDataTypeByLength(dataType, dataLength, {4: types.Real, 8: types.Float});
      case "MoneyN":    return selectDataTypeByLength(dataType, dataLength, {4: types.SmallMoney, 8: types.Money});
      case "DateTimeN": return selectDataTypeByLength(dataType, dataLength, {4: types.SmallDateTime, 8: types.DateTime});
      case "BitN":      return types.Bit;
      case "DecimalN":  return types.Decimal;
      case "NumericN":  return types.Numeric;
      default:          return dataType; }}

function selectDataTypeByLength (dataType: Tedious_DataType, dataLength: number | undefined, typesByLength: Record<number, Tedious_DataType>) : Tedious_DataType {
   const selectedType = (dataLength === undefined) ? undefined : typesByLength[dataLength];
   if (!selectedType) {
      throw new Error(`Unexpected data length ${dataLength} for data type ${dataType.name}.`); }
   return selectedType; }

// Converts `ColumnMetadata.dataLength` to `BulkLoadOptions.length`.
export function convertDataLengthToTypeLength (dataLength: number | undefined, dataType: Tedious_DataType) : number | undefined {
   if (dataLength === undefined) {
      return undefined; }
   switch (dataType.name) {
      case "NVarChar":
      case "NChar":
      case "NText": {
         return Math.floor(dataLength / 2); }
      default: {
         return dataLength; }}}
