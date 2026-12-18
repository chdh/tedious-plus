import {suite, test} from "node:test";
import * as NodeAssert from "node:assert";
import {type ScriptBatch, type ScriptDelimiter, splitScript, SqlScriptError} from "../src/sqlScript/ScriptSplitter.ts";

//--- Test helpers -------------------------------------------------------------

function lines (...a: string[]) : string {
   return a.join("\n"); }

// Splits a script and returns the batches as [lineNumber, sql] pairs.
function split (script: string, delimiter: ScriptDelimiter, hasExpressions = false) : [number, string][] {
   const batches = splitScript(script, delimiter, hasExpressions);
   return batches.map(b => [b.lineNumber, b.sql]); }

// Returns the expressions of a batch as [lineNumber, text] pairs, with the text taken from the batch at `offset` and `length`.
function getExpressions (batch: ScriptBatch) : [number, string][] {
   return batch.expressions.map(e => [e.lineNumber, batch.sql.substring(e.offset, e.offset + e.length)]); }

//--- GO mode ------------------------------------------------------------------

suite("splitScript, GO mode", () => {

   test("GO lines with different case, white space and a trailing comment", () => {
      const script = lines(
         "select 1",
         "go",
         "select 2",
         "  Go  -- comment",
         "select 3",
         "GO--x",
         "select 4 go",
         "go select 5",
         "gogo");
      NodeAssert.deepStrictEqual(split(script, "GO"), [
         [1, "select 1"],
         [3, "select 2"],
         [5, "select 3"],
         [7, "select 4 go\ngo select 5\ngogo"]]); });

   test("GO within string literals and quoted identifiers, with escaped quotes", () => {
      const script = lines(
         "select 'it''s",
         "GO",
         "', [a]]",
         "GO",
         `], "b""`,
         "GO",
         `"`,
         "GO",
         "select 2");
      NodeAssert.deepStrictEqual(split(script, "GO"), [
         [1, lines("select 'it''s", "GO", "', [a]]", "GO", `], "b""`, "GO", `"`)],
         [9, "select 2"]]); });

   test("GO within nested block comments", () => {
      const script = lines(
         "/* outer /* inner */",
         "GO",
         "*/ select 1",
         "GO",
         "select 2");
      NodeAssert.deepStrictEqual(split(script, "GO"), [
         [1, "/* outer /* inner */\nGO\n*/ select 1"],
         [5, "select 2"]]); });

   test("-- within a string literal, /* within a line comment and -- within a block comment", () => {
      const script = lines(
         "select '--'",
         "GO",
         "select 2 -- /*",
         "GO",
         "/* -- */ select 3",
         "GO",
         "select 4");
      NodeAssert.deepStrictEqual(split(script, "GO"), [
         [1, "select '--'"],
         [3, "select 2 -- /*"],
         [5, "/* -- */ select 3"],
         [7, "select 4"]]); });

   test("CRLF line endings", () => {
      const script = "select 1\r\nGO -- x\r\nselect 2\r\n\r\ngo\r\nselect 3\r\nfrom t\r\n";
      NodeAssert.deepStrictEqual(split(script, "GO"), [
         [1, "select 1"],
         [3, "select 2"],
         [6, "select 3\r\nfrom t"]]); });

   test("an unterminated string literal at the end of the script is sent unchanged", () => {
      const script = lines("select 1", "GO", "select 'abc", "GO");
      NodeAssert.deepStrictEqual(split(script, "GO"), [
         [1, "select 1"],
         [3, "select 'abc\nGO"]]); });

   test("an unterminated block comment at the end of the script is sent unchanged", () => {
      const script = lines("select 1", "GO", "/* abc", "GO", "");
      NodeAssert.deepStrictEqual(split(script, "GO"), [
         [1, "select 1"],
         [3, "/* abc\nGO"]]); });

   test("batches with only white space and comments are skipped, the text is trimmed", () => {
      const script = lines(
         "",
         "-- header comment",
         "select 1",
         "GO",
         "-- only a comment",
         "/* block",
         "comment */",
         "GO",
         "",
         "   select 2   ",
         "",
         "GO",
         "");
      NodeAssert.deepStrictEqual(split(script, "GO"), [
         [2, "-- header comment\nselect 1"],
         [10, "select 2"]]); }); });

//--- Semicolon mode -----------------------------------------------------------

suite("splitScript, ; mode", () => {

   test("multiple statements on one line, the ; is kept", () => {
      const script = lines("select 1; select 2;select 3;", "select 4");
      NodeAssert.deepStrictEqual(split(script, ";"), [
         [1, "select 1;"],
         [1, "select 2;"],
         [1, "select 3;"],
         [2, "select 4"]]); });

   test("; within string literals, quoted identifiers and comments", () => {
      const script = lines(
         `select 'a;''b', [c;]]d], "e;""f";`,
         "-- g;",
         "/* h; /* i; */ j; */ select 2;");
      NodeAssert.deepStrictEqual(split(script, ";"), [
         [1, `select 'a;''b', [c;]]d], "e;""f";`],
         [2, "-- g;\n/* h; /* i; */ j; */ select 2;"]]); });

   test("a -- comment after a ; belongs to the statement, other text starts the next statement", () => {
      const script = lines(
         "insert into t1 values (1);   -- comment; 1",
         "exec p1;",
         "select 1; /* c */ select 2;",
         "select 3;  \t",
         "-- trailing comment");
      NodeAssert.deepStrictEqual(split(script, ";"), [
         [1, "insert into t1 values (1);   -- comment; 1"],
         [2, "exec p1;"],
         [3, "select 1;"],
         [3, "/* c */ select 2;"],
         [4, "select 3;"]]); }); });

//--- Expressions --------------------------------------------------------------

suite("splitScript, expressions", () => {

   test("a ' or ; within an expression does not affect the lexer state, also within a string literal", () => {
      const line1 = `select \${f("'", ";")};`;
      const line2 = `select '\${g("'")}';`;
      const script = lines(line1, line2, "select 3;");
      NodeAssert.deepStrictEqual(split(script, ";", true), [
         [1, line1],
         [2, line2],
         [3, "select 3;"]]); });

   test("without expressions, an expression is ordinary text", () => {
      const script = lines(`select \${f(\`'\`)};`, "select 2;");               // the ' starts a string literal, which extends to the end of the script
      NodeAssert.deepStrictEqual(split(script, ";", false), [
         [1, script]]); });

   test("positions and line numbers of the expressions, expressions within comments are ignored", () => {
      const script = lines(
         `-- \${unterminated`,
         `select \${a}, '\${b}'`,
         `/* \${c */ from \${d +`,
         `e}  [\${f}]  "\${g}"`,
         "GO",
         `   \${h}`,
         "GO",
         `-- \${i}`);
      const batches = splitScript(script, "GO", true);
      NodeAssert.deepStrictEqual(batches.map(b => b.lineNumber), [1, 6]);
      NodeAssert.deepStrictEqual(getExpressions(batches[0]), [
         [2, `\${a}`],
         [2, `\${b}`],
         [3, `\${d +\ne}`],
         [4, `\${f}`],
         [4, `\${g}`]]);
      NodeAssert.deepStrictEqual(getExpressions(batches[1]), [
         [6, `\${h}`]]); });

   test("an unterminated expression throws a SqlScriptError with the line of the ${", () => {
      const script = lines("select 1", "GO", `select '\${a`, "'");
      NodeAssert.throws(() => splitScript(script, "GO", true), (error) => error instanceof SqlScriptError && error.lineNumber == 3); }); });
