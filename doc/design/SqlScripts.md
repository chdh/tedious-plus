# SQL scripts: design notes

Design notes from the implementation of the SQL scripts feature (`conn.sqlScript`). They record the design decisions,
their reasons and the rejected alternatives. The source code is authoritative. The API is documented in the doc comments.

## Goal

Execute SQL scripts from files or strings. A script is split into batches, which are sent to the server one after the
other. Existing scripts written for SQL Workbench/J (`;` as the delimiter) or for SSMS / sqlcmd (`GO` as the delimiter)
should run without changes. Optionally, scripts can contain JavaScript expressions `${...}`, as in template literals.

## Module structure

| Module | Content |
| ------ | ------- |
| `src/connExt/SqlScript.ts` | `SqlScriptConnExt` (`conn.sqlScript.exec()`, `execFile()`): execution, messages, error messages. |
| `src/sqlScript/ScriptSplitter.ts` (internal) | Lexer, `splitScript()`, `SqlScriptError`. Pure and synchronous, without database access. |
| `src/sqlScript/ScriptExpressions.ts` (internal) | Evaluation and substitution of the expressions, line mapping. |
| `src/utils/Utils.ts` | `readTextFile()`: reading and decoding of the script file. |

The name "SQL script" (not "script" or "scripting") distinguishes the feature from the `scripting-deployment`
directory, which is about JavaScript scripts that use this package.

## Delimiter modes

The delimiter mode (`"GO"`, the default, or `";"`) is specified by an option. It is not detected automatically,
because a script would otherwise change its behavior when a single `GO` line is added.

- `"GO"`: The text between `GO` lines is a batch, as in SSMS. A script without `GO` lines is a single batch.
- `";"`: Each statement is a batch. Consequences: variables are not visible in the following statements, procedures,
  functions and triggers cannot be created (their bodies contain `;`), and a `GO` line is sent to the server.

## Lexer instead of an SQL parser

The delimiters are detected by a small lexer written from scratch. The available NPM packages are complete SQL parsers
(e.g. `node-sql-parser`). They are much larger, support T-SQL only partially, and know neither `GO` (a client command,
not T-SQL) nor the `${...}` expressions. A parser would also fail on syntax it does not know, whereas the lexer passes
such text on and the server reports the error. And the package should continue to depend only on `tedious`.

The lexer only recognizes the parts of the text in which delimiters must be ignored: string literals (`''` escaped),
quoted identifiers (`[...]` with `]]`, `"..."` with `""`), line comments, nested block comments, and expressions.

- `"..."` is a quoted identifier with `QUOTED_IDENTIFIER ON` and a string literal with `OFF`. The lexer treats both
  the same way, because in both cases only the delimiters within it have to be ignored.
- An unterminated string literal or comment is not a lexer error. The rest of the script is sent unchanged and the
  server reports the error. Therefore, a batch that contains only an unterminated block comment is sent, not skipped.
- Only `\n` is counted as a line break (this covers CRLF).

## Splitting

- A `GO` line (`/^\s*go\s*(?:--.*)?$/i`) is only recognized when the lexer is in the normal state at the start of
  the line. The `GO` line is not part of any batch.
- In `";"` mode, the `;` is kept at the end of the statement, because some statements require it (e.g. `MERGE`).
  A `--` comment after the `;` on the same line belongs to the statement, so that each batch is an unchanged part of
  the script and an end-of-line comment stays with its statement. Other text after the `;` starts the next statement.
- Batches that contain only white space and comments are skipped.
- The batch text is trimmed, and `ScriptBatch.lineNumber` is the line of its first non-white-space character.
  The server's line numbers can still be mapped exactly to the script, and `lineNumber` is the line of the statement
  (or of a comment before it), not the line of the preceding delimiter. This matters for errors in called procedures,
  for which `lineNumber` is reported (see "Error messages").

## Expressions

- The substitution is only active when variables are passed. Without variables, `${` is ordinary text.
  T-SQL does not use `${` (`$` occurs only in `$action`, `$identity`, `$partition` and money literals).
- The expressions are evaluated after splitting, for each batch. The delimiters are detected in the original text,
  so that a value containing `;`, a `GO` line or `'` cannot change the splitting.
- In the lexer, an expression is skipped as a unit, so that a `'` or `;` within it does not affect the lexer state.
- An expression ends at the first `}`. Expressions containing `}` are not supported. Complex values can be computed
  in the calling code and passed as a variable. An unterminated `${` outside comments is an error.
- Expressions within comments are ignored completely, so commented-out code that uses a missing variable does not
  cause an error. Therefore, the substitution cannot be a regex replacement over the batch text. Instead, the splitter
  returns the positions of the expressions outside comments (`ScriptBatch.expressions`).
- Each expression is compiled with `new Function(...names, '"use strict"; return (\n' + expr + '\n);')`. It sees only
  the passed variables and the globals. The line breaks prevent a `//` comment at the end of an expression from
  commenting out the `);`.
- Variable names are checked before the execution: a regex ensures that a name is a single identifier (`new Function()`
  would also accept e.g. `"a,b"` as two parameters), and compiling an empty strict-mode function with the name
  rejects reserved words (e.g. `class`) and `eval` / `arguments`.
- The value is inserted as `String(value)`, as in template literals. `undefined` is an error, to detect typos in
  property names (`${cfg.tabelName}`). An object without a string representation of its own (`[object Object]`,
  `[object Map]`) is also an error, to detect mistakes like `${cfg}` instead of `${cfg.tableName}`.
- The values are inserted without SQL quoting. Helper functions for quoting are not implemented yet.
- There is no escape for a literal `${`. If needed, `${"$"}{` can be used.

## Line mapping

An expression whose value contains line breaks, or whose text spans several lines, shifts the lines of the substituted
batch against the script. The substitution records the shift of each expression, and `SubstitutedBatch.mapLine()` maps
a line of the batch as sent to the script line. A line within an inserted multi-line value is mapped to the line of the
expression. This was implemented instead of only documenting the limitation, because multi-line values are realistic
(e.g. generated SQL fragments), and a wrong line number in an error message is misleading.

## Execution

- The batches are executed with `conn.execSql()` without parameters, i.e. with Tedious `execSqlBatch()`, in the scope
  of the session. Local temporary tables and changed settings persist from one batch to the next. `sp_executesql`
  must not be used, because temporary tables would be dropped at the end of each batch.
- The execution stops after the first batch that fails, like `sqlcmd -b`. SSMS and `sqlcmd` without `-b` continue
  with the next batch, which is not suitable for a program.
- Within a batch, the behavior after an error depends on `XACT_ABORT`. With `OFF` (the SQL Server default, set by
  Tedious at login unless the connection option `abortTransactionOnError` is `true`), many runtime errors terminate
  only the statement, and the batch continues. With `ON`, most runtime errors terminate the batch and roll back the
  open transaction.
- The script is not wrapped in a transaction. A transaction opened by the script may remain open after an error.
  It is not rolled back automatically, because that would interfere with callers that wrap `exec()` in a transaction
  of their own. `set xact_abort on` is recommended for scripts that use transactions.
- Result sets are discarded. `ConnectionPromises.execSqlBatch()` does not buffer rows (`RequestMonitor` without a
  row type), so a `select` of a large table in a script does not fill the memory.

## Messages

- Messages of `PRINT` and low-severity `RAISERROR` are `infoMessage` events of the Tedious connection, independent of
  the result sets. A listener is registered for the duration of the script. Only one request can be active on a
  connection, so all messages received during this time belong to the script. Other info messages (e.g. "Changed
  database context", "The statement has been terminated.") are passed on unfiltered.
- The callback gets only the message text, so that `{onMessage: console.log}` works.
- The callback runs within the token handler of Tedious, so an exception must not get into Tedious. It is stored and
  rethrown unchanged after the current batch. Only the first exception is stored, and the callback is not called again.
  It takes precedence over an error of the batch, because it is an error of the caller.

## Error messages

Format: `Error in SQL script "create.sql" at line 57: Invalid column name 'xyz'.`, with the original error as `cause`.
Without a file name for scripts given as a string.

- Errors detected in the script itself (unterminated `${`, failing expression) are thrown as the internal
  `SqlScriptError` (message without position, `lineNumber`). `SqlScriptConnExt` builds the final message, so the
  format is defined in one place and the splitter and the substitution do not need to know the file name.
- The script line is computed with `mapLine()` from the `lineNumber` of the Tedious `RequestError`, which relies on the
  server counting the lines of the batch text as sent.
- If `RequestError.procName` is set, the line number refers to the called procedure, so the start line of the batch
  is reported instead. The same applies when `lineNumber` is not set or 0.
- When a batch produces several errors (e.g. with `XACT_ABORT OFF`, when several statements fail), Tedious passes an
  `AggregateError`. The first `RequestError` is used, because later errors are often consequences of the first one.
  "The statement has been terminated." (3621) is an info message with severity 0, not an error.
- All errors of a batch are wrapped with the script position, also timeouts and connection errors (with the start
  line of the batch), so that the message tells which batch failed.

## Reading the file

- Scripts are small, so the file is read completely (`readTextFile()`). Streaming is not needed.
- A BOM (UTF-8, UTF-16 LE as saved by older SSMS versions, UTF-16 BE) determines the encoding and takes precedence over
  the `encoding` option, because it is unambiguous.
- The `encoding` option takes a WHATWG label for `TextDecoder` (e.g. `"windows-1252"` for old scripts). Note: `"latin1"`
  means `windows-1252` in WHATWG, unlike with Node's `Buffer`.
- Decoding uses `fatal: true`, so that a file in a different encoding (e.g. Windows-1252 read as UTF-8) is reported
  as an error, instead of silently corrupting characters into U+FFFD, which would end up in the database.

## Not implemented

- `GO n` (repeating a batch n times) and other sqlcmd commands (`:r`, `:setvar`, ...).
- Automatic detection of the delimiter mode (see "Delimiter modes").
- Reading scripts from an entry of a ZIP archive.
- Expressions that contain `}`.
- Helper functions for SQL quoting in expressions (e.g. `sqlString()`, `sqlIdent()`). They may be added later.
- Script line numbers, message numbers or severities in the `onMessage` callback.
