# AGENTS.md

This file provides guidance for AI agents when working with code in this repository.

## Project overview

This project is currently in development.
It aims to provide a wrapper for the Tedious package for accessing the SQL Server.

It will provide:

- Async / promisified functions for all database operations that a typical application needs.
- An `AsyncIterator` to process the rows resulting from a database query.
- Utility and convenience functions.
- A connection pool.

The modules in `src/io` are general async I/O utilities, tailored to the needs of this package. They are
intentionally internal (`@internal`, not exported from `Index.ts`), so that their API can still change or be
replaced by Node.js Web Streams. Whether they will be moved into a separate package is decided later.

## Coding principles

- Prefer creating general purpose functions where appropriate instead of scrambling multiple
  functionalities into a single statement or a single function.
- Where it makes sense, separate a major general purpose function from the module of a specific feature and put it
  into a general module (e.g. `readTextFile()` in `utils/Utils.ts`, used by the SQL scripts feature). Such a function
  must not contain feature-specific parts, e.g. in its error messages.
- Split complex expressions into several statements, so that each statement performs only one
  significant operation (e.g. an `await`, a call with side effects, or a callback). Give
  intermediate values descriptive names. Prefer `async`/`await` with `try`/`catch` over
  `.then()`/`.catch()` with callbacks. This makes the source code easier to read.
- Some functions that return a `Promise` are declared `async` even when they don't contain an `await`.
  This has the purpose that exceptions occurring synchronously within the function are wrapped
  into the returned promise and are not delivered synchronously.
- Support the normal use cases, not exotic ones. Don't add complexity to handle situations that hardly
  occur in practice (e.g. column names that differ only in case). Users with such special needs can use
  the lower-level Tedious API directly.
- The `examples` directory must remain stand-alone. Users download it separately (see `examples/README.md`)
  and use the published `tedious-plus` package. Nothing in it may reference the rest of the project
  (no `paths` mappings to `../src`, no shared tsconfig, etc.), and the project's build and lint
  configuration must not reference it either.

## Code style

The codebase uses a distinctive, consistent style enforced partly by ESLint. Match it exactly:

- 3-space indentation; closing braces cuddled onto the last statement line (`return e; }`), never on their own line
- `if`/`else` bodies always braced, on the next line; `else` on a new line preceded by one space
- Module-level mutable state is declared with `var` (the `no-var` rule is off); locals use `const`/`let`
- Relative imports include the `.ts` extension (tsc's `rewriteRelativeImportExtensions` is enabled)
- File names are PascalCase (lint-enforced); aligned column formatting in declarations and interface comments
- No nested assignments (lint-enforced); explicit member accessibility required in classes
- Explicit `public`/`private` accessibility on all class members; `curly` bodies required.
- Interface fields are column-aligned.
- Groups of related consecutive assignments or declarations are column-aligned.
- A space is written between a function name and its parameter list, and before the colon of a
  return type: `function getIntArg (args: string[], argIndex: number) : number {`
- Continuation keywords (`else`, `catch`, `finally`) start a new line and are indented by one
  additional space, so that the closing brace of the preceding block remains appended to it.
- Sections within a module are introduced by a separator comment, padded with dashes to column 80.

## Tests

- Check error messages with `{message: /^...$/}` or with a validation function, not with a bare regex.
  `NodeAssert.rejects()` and `NodeAssert.throws()` match a bare regex against `String(error)`, which starts with
  `"Error: "`. `NodeAssert.throws()` does not return the error.
- The ESLint rule `no-template-curly-in-string` is enabled: Text containing `${...}` (e.g. SQL scripts with
  expressions in tests) must be written as a template literal with `\${`.

## Documentation

- Document the normal use of the API. Don't document exotic special cases and edge-case behavior
  (e.g. what happens when an object is used twice or in an unusual order). Users can look into the
  source code of this open-source project in such cases.
- Avoid overdocumentation. Keep doc comments short and focused on what a typical user needs to know.

## Code reviews

The design notes in `doc/design` explain the reasons for the design decisions of features. A decision that is
recorded and justified there should not be reported as an issue in code reviews.

The following known and accepted issues should not be reported in code reviews:

- ConnectionPromises.ts: `checkConnectionOptions()` is only called in `connect()` and not in the other
  functions.
- AsyncRowIterator.ts: The constructor accepts an explicit type argument without a matching `rowType` option
  (e.g. `new AsyncRowIterator<"ArrayRow">(request)`), which gives a wrong row type at runtime. A fix with a
  conditional rest parameter type was rejected as too complicated for the API. Only report it again if a
  newer TypeScript version allows a simple solution (e.g. constructor overloads with their own type parameters).
- ConnectionPromises.ts / AsyncRowIterator.ts: `RequestMonitor` and `RowIteratorController` contain similar
  code (event listeners, metadata and row handlers, request completion). Refactoring this duplication is
  deferred for now.
- AsyncZipEntryWriter.ts: After `abort()`, the state of the ZIP archive is undefined, because the experimental
  ZIP API of Node.js does not document what `ZipFile.addEntry()` leaves behind when the source of a streaming
  entry fails (in tests, the existing entries remain intact). This is documented and accepted, because a failed
  export is normally restarted as a whole. Only report it again if the Node.js documentation of
  `ZipFile.addEntry()` changes in this respect.
- Connection.ts: `bulkLoad()` does not handle the collations of `char`/`varchar`/`text` columns. Tedious encodes
  the values with the collation of the current database (`connection.databaseCollation`) and generates the
  `insert bulk` statement without a `COLLATE` clause. Characters that are not representable in the code page
  of the current database are lost, even if the target column (e.g. with a `_UTF8` collation, in another database
  or in a temporary table) could store them. A workaround would need the collation names (from `sys.columns`),
  the internal field `BulkLoad.columns[i].collation` and a `COLLATE` clause in the column declarations. This is
  primarily the responsibility of the Tedious package (missing `collation` option in `BulkLoad.addColumn()`).
  It is accepted, because `nvarchar` is normally used for such columns.
- Connection.ts: The following issues of `bulkLoad()` are deferred:
  - `"*"` also selects computed columns and `rowversion` columns, which cannot be loaded, so the bulk load fails.
    (That `"*"` includes the identity column is intended: the identity values of the rows are kept.)
  - Column data types that Tedious does not support for bulk load (`xml`, CLR types such as `geography`
    or `hierarchyid`, `sql_variant`) give the unclear Tedious error "not implemented" without the column name.
- README.md: The module table between the `API-MODULES:START` and `API-MODULES:END` markers is generated
  from the wiki pages by `node build.js updateWiki`. Don't edit it manually.
- Ignore the `wiki` and `apiDoc` directories.
