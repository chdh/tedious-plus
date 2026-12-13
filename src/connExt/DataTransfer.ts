/**
* Data transfer functions, e.g. for exporting query results and tables, and for importing tables.
*
* @module
*/

import {type Connection, type BasicRequestOptions, type CommonRequestOptions} from "../Connection.ts";
import * as TediousFixes from "../utils/TediousFixes.ts";
import * as ExportMain from "../dataTransfer/ExportMain.ts";
import * as ImportMain from "../dataTransfer/ImportMain.ts";

/**
* Options for {@link DataTransferConnExt.exportQuery}.
*/
export type ExportQueryOptions = CommonRequestOptions & ExportMain.ExportOptions;

/**
* Options for {@link DataTransferConnExt.exportTable}.
*/
export type ExportTableOptions = BasicRequestOptions & ExportMain.ExportOptions;

/**
* Data transfer functions for a database connection.
*
* This class is accessed via {@link Connection.transfer}.
*/
export class DataTransferConnExt {

   private connection:                 Connection;

   /**
   * Creates a `DataTransferConnExt` object. Applications use {@link Connection.transfer} instead.
   */
   public constructor (connection: Connection) {
      this.connection = connection; }

   //--- Export ----------------------------------------------------------------

   /**
   * Executes an SQL query and exports the rows of the result set into a file or into an entry of a ZIP archive.
   *
   * The rows are written as they arrive from the server, so large result sets can be exported without
   * buffering them in memory. The output format is JSON Lines (JSONL), with one line per row
   * (see {@link ExportMain.ExportFormatTypeJsonlOptions}).
   *
   * Usage:
   * ```js
   * await conn.transfer.exportQuery("select * from t1", {output: {type: "file", path: "t1.jsonl"}});
   * await conn.transfer.exportQuery("select * from t2", {output: {type: "zip", zipPath: "export.zip", entryName: "t2.jsonl", ifExists: "addEntry"}});
   * ```
   *
   * The Tedious connection option `useUTC` must not be set to `false`.
   *
   * When the export fails, the state of the output file is undefined. It may be incomplete or invalid.
   *
   * @param sql
   *    The SQL query to be executed.
   * @param options
   *    The output file, optional settings for the columns and the format, request options and SQL parameters.
   * @returns
   *    A promise for the number of rows exported. The promise is rejected when the query or the export fails.
   */
   public async exportQuery (sql: string, options: ExportQueryOptions) : Promise<number> {
      TediousFixes.checkConnectionOptionsForImportExport(this.connection.tediousConnection);
      await using iterator = this.connection.queryIterator(sql, {...options, rowType: "ArrayRow"});
      const metadata = await iterator.getMetadata();
      const rowCount = await ExportMain.exportRows(iterator, metadata, options);
      return rowCount; }

   /**
   * Exports the rows of a table into a file or into an entry of a ZIP archive.
   *
   * The rows are exported in the order of the primary key. Unlike with {@link DataTransferConnExt.exportQuery},
   * the columns are ordered by name and `rowversion` columns are omitted by default
   * (options `columns.orderByName` and `columns.omitRowversion`). Otherwise, the notes of `exportQuery()` apply.
   *
   * Supported are user-defined tables of the current database, tables of another database on the same server,
   * and temporary tables (see `CatalogConnExt.resolveTable()`).
   *
   * Usage:
   * ```js
   * await conn.transfer.exportTable("dbo.t1", {output: {type: "file", path: "t1.jsonl"}});
   * ```
   *
   * @param tableName
   *    The name of the table, e.g. `t1`, `dbo.t1` or `#t1`.
   * @param options
   *    The output file, optional settings for the columns and the format, and request options.
   * @returns
   *    A promise for the number of rows exported. The promise is rejected when the table is not found or the export fails.
   */
   public async exportTable (tableName: string, options: ExportTableOptions) : Promise<number> {
      const columnsOptions: ExportMain.ExportColumnsOptions = {...options.columns};
      columnsOptions.orderByName    ??= true;
      columnsOptions.omitRowversion ??= true;
      const exportOptions = {...options, columns: columnsOptions};
      const table = await this.connection.catalog.resolveTable(tableName);
      const orderByCols = await this.connection.catalog.getPrimaryKeyColumnsSql(table);
      const sql = `select * from ${table.quotedName}` +
         (orderByCols ? ` order by ${orderByCols}` : "");
      const rowCount = await this.exportQuery(sql, exportOptions);
      return rowCount; }

   //--- Import ----------------------------------------------------------------

   /**
   * Imports rows from a file or from an entry of a ZIP archive into an existing table.
   *
   * The input format is JSON Lines (JSONL), as written by {@link DataTransferConnExt.exportTable}
   * (see {@link ImportMain.ImportFormatTypeJsonlOptions}). The columns are matched by name. Columns of the table
   * that are not contained in the input get their default values. The values of identity columns are kept.
   *
   * The rows are inserted with a single bulk load. When the import fails, no rows are inserted.
   *
   * Usage:
   * ```js
   * await conn.transfer.importTable("dbo.t1", {input: {type: "file", path: "t1.jsonl"}});
   * await conn.transfer.importTable("dbo.t2", {input: {type: "zip", zipPath: "export.zip", entryName: "t2.jsonl"}});
   * ```
   *
   * The Tedious connection option `useUTC` must not be set to `false`.
   *
   * Supported are user-defined tables of the current database, tables of another database on the same server,
   * and temporary tables (see `CatalogConnExt.resolveTable()`).
   *
   * @param tableName
   *    The name of the table, e.g. `t1`, `dbo.t1` or `#t1`.
   * @param options
   *    The input file or ZIP archive entry, and optional settings for the format and the bulk load.
   * @returns
   *    A promise for the number of rows imported. The promise is rejected when the table is not found or the import fails.
   */
   public async importTable (tableName: string, options: ImportMain.ImportTableOptions) : Promise<number> {
      TediousFixes.checkConnectionOptionsForImportExport(this.connection.tediousConnection);
      const rowCount = await ImportMain.importTable(this.connection, tableName, options);
      return rowCount; }}
