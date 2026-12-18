import {suite, test} from "node:test";
import * as NodeAssert from "node:assert";
import {splitScript, SqlScriptError} from "../src/sqlScript/ScriptSplitter.ts";
import {type ScriptVariables, prepareVariables, substituteExpressions} from "../src/sqlScript/ScriptExpressions.ts";

//--- Test helpers -------------------------------------------------------------

function lines (...a: string[]) : string {
   return a.join("\n"); }

// Splits a script with expressions and returns the substituted SQL texts of the batches.
function substitute (script: string, variables: ScriptVariables) : string[] {
   const preparedVariables = prepareVariables(variables);
   const batches = splitScript(script, "GO", true);
   return batches.map(b => substituteExpressions(b, preparedVariables).sql); }

//--- Substitution -------------------------------------------------------------

suite("substituteExpressions", () => {

   test("substitution of variables and expressions, with an object and with a Map", () => {
      const script = `select \${a}, '\${b.c}', \${n + 1} from t`;
      const expected = ["select x, 'y', 3 from t"];
      NodeAssert.deepStrictEqual(substitute(script, {a: "x", b: {c: "y"}, n: 2}), expected);
      NodeAssert.deepStrictEqual(substitute(script, new Map<string, unknown>([["a", "x"], ["b", {c: "y"}], ["n", 2]])), expected); });

   test("a value that contains ; or a GO line does not split the batch", () => {
      const script = lines(`select '\${v}'`, "GO", "select 2");
      NodeAssert.deepStrictEqual(substitute(script, {v: "a;\nGO\nb"}), [
         "select 'a;\nGO\nb'",
         "select 2"]); });

   test("a failing expression throws a SqlScriptError with the line in the script", () => {
      const script = lines("select 1", "GO", "select", `\${x.y.z}`, "GO", "select", "", `\${x.tabelName}`, "GO", `select \${x}`);
      const variables = prepareVariables({x: {}});
      const batches = splitScript(script, "GO", true);
      NodeAssert.throws(() => substituteExpressions(batches[1], variables), (e) =>
         e instanceof SqlScriptError && e.lineNumber == 4 && e.cause instanceof TypeError &&
         e.message.startsWith(`Error in expression "\${x.y.z}": `));
      NodeAssert.throws(() => substituteExpressions(batches[2], variables), (e) =>
         e instanceof SqlScriptError && e.lineNumber == 8 &&
         e.message == `Error in expression "\${x.tabelName}": The value is undefined.`);
      NodeAssert.throws(() => substituteExpressions(batches[3], variables), (e) =>
         e instanceof SqlScriptError && e.lineNumber == 10 &&
         e.message == `Error in expression "\${x}": The value is an object without a string representation.`); });

   test("line mapping with a multi-line value and a multi-line expression", () => {
      const script = lines(
         "select 1",
         "GO",
         "select",
         `  \${a},`,
         `  \${b +`,
         `  ""}`,
         "from t");
      const variables = prepareVariables({a: "x,\ny,\nz", b: "q"});
      const batch = splitScript(script, "GO", true)[1];
      const substituted = substituteExpressions(batch, variables);
      NodeAssert.strictEqual(substituted.sql, "select\n  x,\ny,\nz,\n  q\nfrom t");
      const mappedLines = [1, 2, 3, 4, 5, 6].map(substituted.mapLine);
      NodeAssert.deepStrictEqual(mappedLines, [3, 4, 4, 4, 5, 7]); }); });

//--- Variable names -----------------------------------------------------------

suite("prepareVariables", () => {

   test("variable names must be valid JavaScript identifiers", () => {
      for (const name of ["$x", "_y", "ä1"]) {
         NodeAssert.doesNotThrow(() => prepareVariables({[name]: 1}), `name "${name}"`); }
      for (const name of ["a-b", "a,b", "a = 1", "1a", "class", "let", "eval", ""]) {
         NodeAssert.throws(() => prepareVariables({[name]: 1}), /Invalid variable name/, `name "${name}"`); }}); });
