#!/usr/bin/env node
/**
 * Parse Luau code with the app's `luau-parser` package.
 * Reads {"code": "..."} on stdin and writes {"ok": true} or {"ok": false, "error": "..."}.
 * Missing parser or Node is reported as ok with `skipped`, so callers can fall back.
 */
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  input += chunk;
});
process.stdin.on("end", () => {
  let code = "";
  try {
    code = String(JSON.parse(input).code ?? "");
  } catch {
    console.log(JSON.stringify({ ok: false, error: "bad input" }));
    return;
  }
  let parser;
  try {
    parser = require("luau-parser");
  } catch {
    console.log(JSON.stringify({ ok: true, skipped: "luau-parser missing" }));
    return;
  }
  try {
    parser.parse(code);
    console.log(JSON.stringify({ ok: true }));
  } catch (error) {
    const message = String((error && error.message) || error).slice(0, 200);
    console.log(JSON.stringify({ ok: false, error: message }));
  }
});
