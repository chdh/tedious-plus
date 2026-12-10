/**
* Catalog functions for tables, e.g. for resolving table names and querying primary keys.
*
* @module
*/

import {type Connection} from "../Connection.ts";
import * as Utils from "../utils/Utils.ts";
import * as TediousFixes from "../utils/TediousFixes.ts";
import {type Tedious_ColumnMetadata} from "../utils/TediousFixes.ts";
import {type ArrayRowMetadata, type BulkLoadColumnDef} from "../utils/TediousUtils.ts";

const maxIdentifierLength = 128;

/**
* A column of an index, e.g. of the primary key.
*/
export interface IndexColumn {

   /**
   * The column name.
   */
   columnName:                         string;

   /**
   * `true` if the column is sorted in descending order within the index.
   */
   isDescendingKey:                    boolean; }

/**
* A table name resolved by {@link CatalogConnExt.resolveTable}.
*/
export interface ResolvedTable {

   /**
   * The object ID of the table.
   */
   objectId:                           number;

   /**
   * The ID of the database that contains the table.
   */
   databaseId:                         number;

   /**
   * The quoted name of the table, for use in SQL code, e.g. `[dbo].[t1]`, `[otherDb].[dbo].[t1]` or `tempdb..[#t1]`.
   * The database name is only included when the original table name contains one.
   */
   quotedName:                         string;

   /**
   * The prefix for the catalog views of the database that contains the table, e.g. `""`, `"[otherDb]."` or `"tempdb."`.
   */
   catalogPrefix:                      string;

   /**
   * The table name that was passed to {@link CatalogConnExt.resolveTable}, e.g. for use in error messages.
   */
   originalName:                       string; }

/**
* A table, given by its name (see {@link CatalogConnExt.resolveTable}) or as an already resolved table.
* Passing a resolved table avoids resolving the name again.
*/
export type TableRef = string | ResolvedTable;

// The parts of a table name and the result of the catalog lookup, as returned by `queryTableNameInfo()`.
interface TableNameInfo {
   serverPart:                         string | null;
   databasePart:                       string | null;
   objectPart:                         string | null;
   isTemporary:                        boolean;
   databaseId:                         number | null;
   databaseName:                       string | null;
   objectId:                           number | null;
   schemaName:                         string | null;
   objectName:                         string | null; }

/**
* Catalog functions for a database connection.
*
* This class is accessed via {@link Connection.catalog}.
*
* Usage:
* ```js
* const pkColumns = await conn.catalog.getPrimaryKeyColumns("dbo.t1");
* await conn.catalog.dropTable("#tmp", true);
* ```
*/
export class CatalogConnExt {

   private connection:                 Connection;

   /**
   * Creates a `CatalogConnExt` object. Applications use {@link Connection.catalog} instead.
   */
   public constructor (connection: Connection) {
      this.connection = connection; }

   //--- Tables ----------------------------------------------------------------

   // Splits a table name into its parts and looks up the table in the catalog.
   // Temporary tables (names starting with "#") are looked up in tempdb.
   private async queryTableNameInfo (tableName: string) : Promise<TableNameInfo> {
      const sql = `
         declare @databasePart sysname = PARSENAME(@tableName, 3);
         declare @objectPart sysname = PARSENAME(@tableName, 1);
         declare @isTemporary bit = iif(left(@objectPart, 1) = '#', 1, 0);
         declare @lookupName nvarchar(4000) = iif(@isTemporary = 1, 'tempdb..' + QUOTENAME(@objectPart), @tableName);
         declare @databaseId int = case
            when @databasePart is not null then DB_ID(@databasePart)
            when @isTemporary = 1 then DB_ID('tempdb')
            else DB_ID() end;
         declare @objectId int = OBJECT_ID(@lookupName, 'U');
         select
            PARSENAME(@tableName, 4) as serverPart,
            @databasePart as databasePart,
            @objectPart as objectPart,
            @isTemporary as isTemporary,
            @databaseId as databaseId,
            DB_NAME(@databaseId) as databaseName,
            @objectId as objectId,
            OBJECT_SCHEMA_NAME(@objectId, @databaseId) as schemaName,
            OBJECT_NAME(@objectId, @databaseId) as objectName `;
      const rows = await this.connection.queryRows(sql, {params: {tableName}});
      return <TableNameInfo>rows[0]; }

   /**
   * Resolves a table name.
   *
   * Supported are user-defined tables of the current database, tables of another database on the same server,
   * and temporary tables. The table name is written as in SQL, e.g. `t1`, `dbo.t1`, `[otherDb].[dbo].[t1]` or `#t1`.
   *
   * @param tableName
   *    The name of the table.
   * @returns
   *    A promise for the resolved table. The promise is rejected when the table does not exist or is not accessible.
   */
   public async resolveTable (tableName: string) : Promise<ResolvedTable> {
      const info = await this.queryTableNameInfo(tableName);
      if (!info.objectPart) {
         throw new Error(`Invalid table name "${tableName}".`); }
      if (info.serverPart) {
         throw new Error(`Table name "${tableName}" must not contain a server name.`); }
      if (info.databaseId === null || !info.databaseName) {
         throw new Error(`Database "${info.databasePart}" of table "${tableName}" not found.`); }
      if (info.isTemporary && info.databaseName != "tempdb") {
         throw new Error(`Temporary table "${tableName}" must not be qualified with a database other than tempdb.`); }
      if (info.objectId === null) {
         throw new Error(`No accessible user-defined table found with name "${tableName}".`); }
      if (info.isTemporary) {
         const quotedName = "tempdb.." + quoteIdentifier(info.objectPart);
         return {objectId: info.objectId, databaseId: info.databaseId, quotedName, catalogPrefix: "tempdb.", originalName: tableName}; }
      if (!info.schemaName || !info.objectName) {
         throw new Error(`Object name could not be retrieved for table "${tableName}".`); }
      const quotedLocalName = quoteIdentifier(info.schemaName) + "." + quoteIdentifier(info.objectName);
      if (!info.databasePart) {
         return {objectId: info.objectId, databaseId: info.databaseId, quotedName: quotedLocalName, catalogPrefix: "", originalName: tableName}; }
      const catalogPrefix = quoteIdentifier(info.databaseName) + ".";
      const quotedName = catalogPrefix + quotedLocalName;
      return {objectId: info.objectId, databaseId: info.databaseId, quotedName, catalogPrefix, originalName: tableName}; }

   /**
   * Resolves the table name if the table is not already resolved.
   * @internal
   */
   public async toResolvedTable (table: TableRef) : Promise<ResolvedTable> {
      if (typeof table == "string") {
         return this.resolveTable(table); }
      return table; }

   //--- Primary key and columns -----------------------------------------------

   /**
   * Returns the primary key columns of a table, in the order of the key.
   *
   * @param table
   *    The table name or a resolved table.
   * @returns
   *    A promise for the primary key columns, or an empty array if the table has no primary key.
   */
   public async getPrimaryKeyColumns (table: TableRef) : Promise<IndexColumn[]> {
      const resolvedTable = await this.toResolvedTable(table);
      const prefix = resolvedTable.catalogPrefix;
      const sql = `
         select
               c.name as columnName,
               b.is_descending_key as isDescendingKey
            from ${prefix}sys.indexes a
               inner join ${prefix}sys.index_columns b on a.object_id = b.object_id and a.index_id = b.index_id
               inner join ${prefix}sys.columns c on b.object_id = c.object_id and b.column_id = c.column_id
            where
               a.object_id = @objectId and
               a.is_primary_key = 1 and
               b.key_ordinal > 0
            order by
               b.key_ordinal `;
      const rows = await this.connection.queryRows(sql, {params: {objectId: resolvedTable.objectId}});
      return <IndexColumn[]>rows; }

   /**
   * Returns the primary key columns of a table as an SQL column list, e.g. `[c], [a] desc`.
   * The column list can be used in an `order by` clause.
   *
   * @param table
   *    The table name or a resolved table.
   * @returns
   *    A promise for the column list, or an empty string if the table has no primary key.
   */
   public async getPrimaryKeyColumnsSql (table: TableRef) : Promise<string> {
      const cols = await this.getPrimaryKeyColumns(table);
      return genSqlForIndexColumns(cols); }

   /**
   * Returns the column metadata of a table, in the same format as the metadata of a query result.
   *
   * The metadata is retrieved by executing `select top 0 <columns> from <table>`.
   *
   * @param table
   *    The table name or a resolved table.
   * @param columnNames
   *    The names of the columns, as an array or as a comma-separated list, or `"*"` for all columns of the table.
   *    The default is `"*"`.
   * @returns
   *    A promise for the column metadata, in the order of the specified columns.
   */
   public async getColumnMetadata (table: TableRef, columnNames?: string[] | string) : Promise<ArrayRowMetadata> {
      const resolvedTable = await this.toResolvedTable(table);
      const colsSql = genSqlForSelectList(columnNames);
      const sql = `select top 0 ${colsSql} from ${resolvedTable.quotedName}`;
      const res = await this.connection.query(sql);
      return res.metadata; }

   /**
   * Returns the column definitions for a bulk load, derived from the column metadata of a table.
   *
   * @param table
   *    The table name or a resolved table.
   * @param columnNames
   *    The names of the columns, as an array or as a comma-separated list, or `"*"` for all columns of the table.
   *    The default is `"*"`.
   * @returns
   *    A promise for the column definitions, in the order of the specified columns.
   */
   public async getBulkLoadColumnDefs (table: TableRef, columnNames?: string[] | string) : Promise<BulkLoadColumnDef[]> {
      const colMeta = await this.getColumnMetadata(table, columnNames);
      return colMeta.map(createBulkLoadColumnDef); }

   //--- Drop ------------------------------------------------------------------

   private async dropDbObject (objType: string, objName: string, mayNotExist: boolean) : Promise<void> {
      const ifExistsClause = mayNotExist ? " if exists" : "";
      const sql = `drop ${objType}${ifExistsClause} ${objName}`;
      await this.connection.execSql(sql); }

   /**
   * Drops a table.
   *
   * @param tableName
   *    The name of the table. It is inserted unchanged into the `drop table` statement.
   * @param mayNotExist
   *    `true` to ignore that the table does not exist.
   */
   public async dropTable (tableName: string, mayNotExist = false) : Promise<void> {
      await this.dropDbObject("table", tableName, mayNotExist); }

   //...
   }

function quoteIdentifier (s: string) : string {
   if (!s) {
      throw new Error("Empty identifier"); }
   if (s.length > maxIdentifierLength) {
      throw new Error(`Identifier longer than ${maxIdentifierLength} chars.`); }
   return "[" + s.replaceAll("]", "]]") + "]"; }

function genSqlForIndexColumns (cols: IndexColumn[]) : string {
   const a = cols.map(e => quoteIdentifier(e.columnName) + (e.isDescendingKey ? " desc" : ""));
   return a.join(", "); }

function genSqlForColumnNames (columnNames: string[]) : string {
   const a = columnNames.map(quoteIdentifier);
   return a.join(", "); }

// Generates the select list for a list of column names, given as an array, as a comma-separated list or as "*".
function genSqlForSelectList (columnNames: string[] | string | undefined) : string {
   if (columnNames === undefined || columnNames === "*") {
      return "*"; }
   const names = Array.isArray(columnNames) ? columnNames : Utils.splitCommaSeparatedList(columnNames);
   if (names.length == 0) {
      throw new Error("No column names specified."); }
   return genSqlForColumnNames(names); }

// Creates a bulk load column definition out of the metadata of a column.
function createBulkLoadColumnDef (meta: Tedious_ColumnMetadata) : BulkLoadColumnDef {
   const dataType = TediousFixes.convertNullableDataType(meta.type, meta.dataLength);
   return {
      columnName:  meta.colName,
      dataType:    dataType,
      length:      TediousFixes.convertDataLengthToTypeLength(meta.dataLength, dataType),
      precision:   meta.precision,
      scale:       meta.scale,
      nullable:    TediousFixes.isNullable(meta) }; }
