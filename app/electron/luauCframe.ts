/**
 * Studio's execute_luau reports "Unable to cast Vector3 to CoordinateFrame" when generated
 * code assigns a position to a CFrame property. A Vector3 is not a CFrame, but CFrame.new(v)
 * is the intended placement in almost every such script. This preflight repair wraps those
 * values in a small Luau helper, including values held in variables, so the call does not fail.
 *
 * It deliberately scans outside strings and comments only. CFrame.new(...) and genuine CFrame
 * expressions still work because the helper returns them unchanged.
 */

const HELPER_NAME = "__cframe_or_vector";

const HELPER = `-- CFrame properties accept a CFrame, not a Vector3.
local function ${HELPER_NAME}(value)
    if typeof(value) == "CFrame" then return value end
    if typeof(value) == "Vector3" then return CFrame.new(value) end
    error("Expected a CFrame or Vector3, got " .. typeof(value), 2)
end`;

const CFrame_PROPERTIES = ["CFrame", "WorldCFrame", "WorldPivot", "C0", "C1", "Grip"];
const CFrame_METHODS = ["PivotTo", "SetPrimaryPartCFrame"];

function skipQuoted(code: string, start: number): number {
  const quote = code[start];
  let index = start + 1;
  while (index < code.length) {
    if (code[index] === "\\") {
      index += 2;
      continue;
    }
    if (code[index] === quote) return index + 1;
    index += 1;
  }
  return code.length;
}

function skipComment(code: string, start: number): number {
  // Long comments/strings use --[[ ... ]] or --[=[ ... ]=].
  const long = /^--\[(=*)\[/.exec(code.slice(start));
  if (long) {
    const close = `]${long[1]}]`;
    const end = code.indexOf(close, start + long[0].length);
    return end === -1 ? code.length : end + close.length;
  }
  const end = code.indexOf("\n", start);
  return end === -1 ? code.length : end;
}

/** Returns the index just after the assignment expression, leaving comments/semicolons out. */
function expressionEnd(code: string, start: number): number {
  let depth = 0;
  for (let index = start; index < code.length; index += 1) {
    const character = code[index];
    if (character === '"' || character === "'" || character === "`") {
      index = skipQuoted(code, index) - 1;
      continue;
    }
    if (character === "-" && code[index + 1] === "-") {
      if (depth === 0) return index;
      index = skipComment(code, index) - 1;
      continue;
    }
    if (character === "(" || character === "[" || character === "{") {
      depth += 1;
      continue;
    }
    if (character === ")" || character === "]" || character === "}") {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth === 0 && (character === ";" || character === "\n" || character === "\r")) return index;
  }
  return code.length;
}

/**
 * The end of an assignment expression, stopping before a comment, newline or semicolon at
 * depth zero. Exported so the chat preflight shares one string/comment-aware scanner.
 */
export function luauExpressionEnd(code: string, start: number): number {
  return expressionEnd(code, start);
}

/** Finds the matching close parenthesis for an opening one, skipping strings/comments. */
function matchingParen(code: string, open: number): number {
  let depth = 0;
  for (let index = open; index < code.length; index += 1) {
    const character = code[index];
    if (character === '"' || character === "'" || character === "`") {
      index = skipQuoted(code, index) - 1;
      continue;
    }
    if (character === "-" && code[index + 1] === "-") {
      index = skipComment(code, index) - 1;
      continue;
    }
    if (character === "(") depth += 1;
    else if (character === ")") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function isSpace(character: string | undefined): boolean {
  return character === " " || character === "\t" || character === "\r" || character === "\n";
}

function atWord(code: string, start: number, word: string): boolean {
  if (!code.startsWith(word, start)) return false;
  const after = code[start + word.length];
  return after === undefined || !/[A-Za-z0-9_]/.test(after);
}

export function repairLuauCframe(code: string): string {
  // Keep this idempotent if a call is normalized or retried more than once.
  if (code.includes(`local function ${HELPER_NAME}`)) return code;
  let output = "";
  let changed = false;
  let index = 0;
  while (index < code.length) {
    const character = code[index];
    if (character === '"' || character === "'" || character === "`") {
      const end = skipQuoted(code, index);
      output += code.slice(index, end);
      index = end;
      continue;
    }
    if (character === "-" && code[index + 1] === "-") {
      const end = skipComment(code, index);
      output += code.slice(index, end);
      index = end;
      continue;
    }

    // part.CFrame = Vector3.new(...) and the other CFrame-valued properties.
    if (character === ".") {
      const property = CFrame_PROPERTIES.find((name) => atWord(code, index + 1, name));
      if (property) {
        let after = index + 1 + property.length;
        while (isSpace(code[after])) after += 1;
        if (code[after] === "=" && code[after + 1] !== "=") {
          let start = after + 1;
          while (isSpace(code[start])) start += 1;
          const end = expressionEnd(code, start);
          const expression = code.slice(start, end);
          if (expression.trim()) {
            output += code.slice(index, start);
            output += `${HELPER_NAME}(${expression})`;
            index = end;
            changed = true;
            continue;
          }
        }
      }
    }

    // model:PivotTo(Vector3.new(...)) and SetPrimaryPartCFrame(Vector3.new(...)).
    if (character === ":") {
      const method = CFrame_METHODS.find((name) => atWord(code, index + 1, name));
      if (method) {
        let open = index + 1 + method.length;
        while (isSpace(code[open])) open += 1;
        if (code[open] === "(") {
          const close = matchingParen(code, open);
          if (close > open + 1) {
            const argument = code.slice(open + 1, close);
            output += code.slice(index, open + 1);
            output += `${HELPER_NAME}(${argument})`;
            index = close;
            changed = true;
            continue;
          }
        }
      }
    }

    output += character;
    index += 1;
  }
  return changed ? `${HELPER}\n\n${output}` : code;
}
