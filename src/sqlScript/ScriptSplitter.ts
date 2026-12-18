/**
* Lexer and splitter for SQL scripts.
*
* The lexer does not parse SQL. It only recognizes the parts of the text in which delimiters must be ignored:
* string literals, quoted identifiers, comments and expressions `${...}`.
*
* @internal @module
*/

import {countLineBreaks} from "../utils/Utils.ts";

/**
* The delimiter mode of an SQL script.
*
* - `"GO"`: The text between `GO` lines is a batch.
* - `";"`: Each statement terminated by `;` is a batch.
*/
export type ScriptDelimiter = "GO" | ";";

/**
* An expression `${...}` within a batch.
*/
export interface ScriptExpression {
   offset:                             number;                                 // position of "${" within `ScriptBatch.sql`
   length:                             number;                                 // length including "${" and "}"
   lineNumber:                         number; }                               // line number of "${" in the script, starting at 1

/**
* A batch of an SQL script.
*/
export interface ScriptBatch {
   sql:                                string;                                 // the SQL text of the batch
   lineNumber:                         number;                                 // the line number of the first line of `sql` in the script, starting at 1
   expressions:                        ScriptExpression[]; }                   // the expressions outside comments, empty if `hasExpressions` is false

/**
* An error detected in the text of an SQL script.
*
* The message does not contain the script position. The caller adds it to the final error message.
*/
export class SqlScriptError extends Error {

   /**
   * The line number in the script, starting at 1.
   */
   public  lineNumber:                 number;

   public constructor (message: string, lineNumber: number, options?: ErrorOptions) {
      super(message, options);
      this.name       = "SqlScriptError";
      this.lineNumber = lineNumber; }}

/**
* Splits an SQL script into batches.
*
* Batches that contain only white space and comments are omitted. The text of a batch is trimmed.
* In `";"` mode, the `;` is kept at the end of a statement, together with a `--` comment that follows
* it on the same line.
*
* @param script
*    The text of the SQL script.
* @param delimiter
*    The delimiter mode.
* @param hasExpressions
*    `true` to recognize expressions `${...}` (when variables are passed). The expressions remain unchanged
*    in the text of the batches. Their positions are returned in `ScriptBatch.expressions`.
* @throws SqlScriptError
*    If an expression is not terminated.
*/
export function splitScript (script: string, delimiter: ScriptDelimiter, hasExpressions: boolean) : ScriptBatch[] {
   const splitter = new ScriptSplitter(script, delimiter, hasExpressions);
   return splitter.split(); }

type LexerState = "normal" | "stringLiteral" | "bracketIdentifier" | "quotedIdentifier" | "lineComment" | "blockComment";

const goLineRegex                = /^\s*go\s*(?:--.*)?$/i;
const commentAfterSemicolonRegex = /[^\S\n]*--[^\n]*/y;                        // white space and a line comment after a `;`, on the same line

class ScriptSplitter {

   private script:                     string;
   private delimiter:                  ScriptDelimiter;
   private hasExpressions:             boolean;
   private batches:                    ScriptBatch[] = [];
   private pos:                        number = 0;                             // current position in the script
   private lineNumber:                 number = 1;                             // line number at `pos`
   private state:                      LexerState = "normal";
   private commentDepth:               number = 0;                             // nesting depth of block comments
   private batchStart:                 number = 0;                             // start position of the current batch in the script, before trimming
   private batchStartLine:             number = 1;                             // line number at `batchStart`
   private batchHasContent:            boolean = false;                        // true if the current batch contains text other than white space and comments
   private batchExpressions:           ScriptExpression[] = [];                // expressions of the current batch, with offsets within the script

   public constructor (script: string, delimiter: ScriptDelimiter, hasExpressions: boolean) {
      this.script         = script;
      this.delimiter      = delimiter;
      this.hasExpressions = hasExpressions; }

   public split() : ScriptBatch[] {
      this.processLineStart();
      while (this.pos < this.script.length) {
         this.processChar(); }
      if (this.state == "blockComment") {
         this.batchHasContent = true; }                                        // an unterminated block comment is sent, so that the server reports the error
      this.endBatch(this.script.length);
      return this.batches; }

   private processChar() {
      const c = this.script[this.pos];
      if (c == "\n") {
         this.processLineBreak();
         return; }
      switch (this.state) {
         case "normal":            this.processNormalChar(c);       break;
         case "stringLiteral":     this.processQuotedChar(c, "'");  break;
         case "bracketIdentifier": this.processQuotedChar(c, "]");  break;
         case "quotedIdentifier":  this.processQuotedChar(c, '"');  break;
         case "lineComment":       this.pos++;                      break;
         case "blockComment":      this.processBlockCommentChar(c); break; }}

   private processLineBreak() {
      this.pos++;
      this.lineNumber++;
      if (this.state == "lineComment") {
         this.state = "normal"; }
      this.processLineStart(); }

   // Recognizes a `GO` line. Called at the start of each line.
   private processLineStart() {
      if (this.delimiter != "GO" || this.state != "normal") {
         return; }
      const lineEnd = this.findLineEnd();
      const line = this.script.substring(this.pos, lineEnd);
      if (!goLineRegex.test(line)) {
         return; }
      this.endBatch(this.pos);
      this.pos = lineEnd;                                                      // the line break after the GO line is processed normally
      this.startBatch(); }

   // Returns the position of the line break (`\n` or `\r\n`) at the end of the current line, or the end of the script.
   private findLineEnd() : number {
      const i = this.script.indexOf("\n", this.pos);
      if (i < 0) {
         return this.script.length; }
      if (i > this.pos && this.script[i - 1] == "\r") {
         return i - 1; }
      return i; }

   private processNormalChar (c: string) {
      const next = this.script[this.pos + 1];
      if (c == "-" && next == "-") {
         this.state = "lineComment";
         this.pos += 2;
         return; }
      if (c == "/" && next == "*") {
         this.state = "blockComment";
         this.commentDepth = 1;
         this.pos += 2;
         return; }
      if (this.isExpressionStart(c, next)) {
         this.processExpression();
         return; }
      this.pos++;
      if (isWhiteSpace(c)) {
         return; }
      this.batchHasContent = true;
      switch (c) {
         case "'": this.state = "stringLiteral";     break;
         case "[": this.state = "bracketIdentifier"; break;
         case '"': this.state = "quotedIdentifier";  break;
         case ";": this.processSemicolon();          break; }}

   // Called after a `;` in the normal state has been consumed.
   private processSemicolon() {
      if (this.delimiter != ";") {
         return; }
      commentAfterSemicolonRegex.lastIndex = this.pos;
      if (commentAfterSemicolonRegex.test(this.script)) {
         this.pos = commentAfterSemicolonRegex.lastIndex; }                    // the comment belongs to the statement
      this.endBatch(this.pos);
      this.startBatch(); }

   // Processes a character within a string literal or a quoted identifier.
   // A doubled closing character is an escaped character, not the end.
   private processQuotedChar (c: string, closingChar: string) {
      const next = this.script[this.pos + 1];
      if (this.isExpressionStart(c, next)) {
         this.processExpression();
         return; }
      if (c == closingChar && next == closingChar) {
         this.pos += 2;
         return; }
      if (c == closingChar) {
         this.state = "normal"; }
      this.pos++; }

   private processBlockCommentChar (c: string) {
      const next = this.script[this.pos + 1];
      if (c == "/" && next == "*") {
         this.commentDepth++;
         this.pos += 2;
         return; }
      if (c == "*" && next == "/") {
         this.commentDepth--;
         this.pos += 2;
         if (this.commentDepth == 0) {
            this.state = "normal"; }
         return; }
      this.pos++; }

   private isExpressionStart (c: string, next: string | undefined) : boolean {
      return this.hasExpressions && c == "$" && next == "{"; }

   // Skips an expression as a unit. The expression ends at the first `}`.
   private processExpression() {
      const start = this.pos;
      const end = this.script.indexOf("}", start + 2);
      if (end < 0) {
         throw new SqlScriptError('Unterminated expression "${".', this.lineNumber); }
      const length = end + 1 - start;
      this.batchExpressions.push({offset: start, length, lineNumber: this.lineNumber});
      this.batchHasContent = true;
      this.lineNumber += countLineBreaks(this.script.substring(start, end));
      this.pos = end + 1; }

   private startBatch() {
      this.batchStart       = this.pos;
      this.batchStartLine   = this.lineNumber;
      this.batchHasContent  = false;
      this.batchExpressions = []; }

   // Ends the current batch at the specified position and adds it to the result, if it is not empty.
   private endBatch (endPos: number) {
      if (!this.batchHasContent) {
         return; }
      const rawText = this.script.substring(this.batchStart, endPos);
      const sql = rawText.trim();
      const leadingLength = rawText.length - rawText.trimStart().length;
      const leadingText = rawText.substring(0, leadingLength);
      const lineNumber = this.batchStartLine + countLineBreaks(leadingText);
      const sqlStart = this.batchStart + leadingLength;
      const expressions = this.batchExpressions.map(e => ({...e, offset: e.offset - sqlStart}));
      this.batches.push({sql, lineNumber, expressions}); }}

// Uses the same definition of white space as `String.trim()`.
function isWhiteSpace (c: string) : boolean {
   return /\s/.test(c); }
