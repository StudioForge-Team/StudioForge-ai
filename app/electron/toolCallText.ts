/**
 * Some models (notably NVIDIA's Step 5 Preview through some gateways) print a tool call as
 * assistant text, e.g. `execute_luau{"code":"..."}`. The provider then reports no tool_calls,
 * so the turn ends with raw JSON in the chat and nothing happens in Studio. This module
 * recovers those calls so the normal tool path can execute them.
 */
export type TextToolCall = { name: string; arguments: string };

/** Normalize harmless provider syntax only when it resolves to one exact advertised name. */
export function normalizeToolName(rawName: string, allowed: Set<string>): string | null {
  let name = rawName.trim();
  const marker = name.indexOf("<|");
  if (marker >= 0) name = name.slice(0, marker).trim();
  if (allowed.has(name)) return name;
  if (name.toLowerCase().startsWith("functions.")) name = name.slice("functions.".length);
  return allowed.has(name) ? name : null;
}

function toolDefinitions(tools: Array<Record<string, unknown>>) {
  return tools.flatMap((tool) => {
    const fn = tool.function as Record<string, unknown> | undefined;
    if (typeof fn?.name !== "string") return [];
    return [{
      name: fn.name,
      description: typeof fn.description === "string" ? fn.description : "",
      parameters: fn.parameters ?? { type: "object", properties: {} },
    }];
  });
}

/** Tool schemas in prompt text, used only when a provider cannot accept native tool definitions. */
export function toolSchemaSection(tools: Array<Record<string, unknown>>): string {
  const definitions = toolDefinitions(tools);
  return definitions.length ? `Available tools and schemas:\n${JSON.stringify(definitions)}` : "";
}

/** Short names and argument keys keep a provider that ignores native tools usable without JSON bloat. */
function compactToolList(tools: Array<Record<string, unknown>>): string {
  const definitions = toolDefinitions(tools);
  if (!definitions.length) return "";
  const lines = definitions.map((item) => {
    const params = item.parameters && typeof item.parameters === "object"
      ? item.parameters as Record<string, unknown>
      : {};
    const properties = params.properties && typeof params.properties === "object"
      ? params.properties as Record<string, Record<string, unknown>>
      : {};
    const required = new Set(Array.isArray(params.required)
      ? params.required.filter((value): value is string => typeof value === "string")
      : []);
    const keys = Object.entries(properties).map(([key, value]) => {
      const type = value && typeof value.type === "string" ? value.type : "any";
      return `${key}${required.has(key) ? "*" : ""}:${type}`;
    });
    return `- ${item.name}(${keys.join(", ")})`;
  });
  return `Available tools (* means required; full schemas are in this request's tools field):\n${lines.join("\n")}`;
}

/**
 * Put tool protocol guidance in the prompt. Native tool calls carry the schemas in the request's
 * tools field, so only a compact tool list stays in the prompt; full JSON schemas return when a
 * provider cannot accept native tool definitions.
 */
export function localToolInstructions(tools: Array<Record<string, unknown>>, includeSchemas = true): string {
  const section = includeSchemas ? toolSchemaSection(tools) : compactToolList(tools);
  const tail = section ? `\n${section}` : "\nCall only the tools sent in this request.";
  return `\n\nTool protocol: prefer the native function-calling interface provided with this request, and call an exact function name with arguments matching its schema. If native function calls are not available, reply with only this JSON object and no markdown fence or channel/header markers:\n{"studioforge_tool_calls":[{"name":"exact_tool_name","arguments":{"argument":"value"}}]}\nUse only the listed tool names. Arguments must be a complete JSON object matching that tool's schema. You may include multiple independent read calls in the array; never combine a write with another call. Do not invent tool results. After receiving a local tool result, continue the user's original task: make any further required local calls, then provide a clear final answer. Never stop immediately after a tool call. For a normal answer, reply with ordinary text and no envelope. Do not print a native tool call as text.\nThe key studioforge_tool_calls is an envelope, not a tool name; never call a tool with that name.\nStudio tools are direct tools; never wrap them in load_skill. For example, begin a Studio task with {"studioforge_tool_calls":[{"name":"get_studio_state","arguments":{}}]}. load_skill is only for the rbx-* Studio skills and sf-* training packs listed in the system prompt.${tail}`;
}

/** Put schemas back into a copy of the system message for the text-tool fallback path. */
export function appendToolSchemas(
  messages: Array<Record<string, unknown>>,
  tools: Array<Record<string, unknown>>,
): Array<Record<string, unknown>> {
  const section = toolSchemaSection(tools);
  if (!section) return messages;
  const block = `\n\n${section}`;
  if (messages[0]?.role === "system") {
    return [{ ...messages[0], content: `${String(messages[0].content ?? "")}${block}` }, ...messages.slice(1)];
  }
  return [{ role: "system", content: section }, ...messages];
}

/**
 * Some models serialize the envelope key itself as the tool name, for example a native call named
 * `studioforge_tool_calls` whose arguments contain the real calls. Unwrap those instead of
 * reporting a fake unknown tool. Unknown names are preserved for the normal error path.
 */
export function expandEnvelopeCalls<T extends { id: string; type: "function"; function: { name: string; arguments: string } }>(calls: T[]): T[] {
  const wrappers = new Set(["studioforge_tool_calls", "studioforge_tool_call", "tool_calls"]);
  const out: T[] = [];
  for (const call of calls) {
    if (!wrappers.has(call.function.name.trim())) {
      out.push(call);
      continue;
    }
    let payload: unknown;
    try {
      payload = JSON.parse(call.function.arguments);
    } catch {
      out.push(call);
      continue;
    }
    const object = payload && typeof payload === "object" && !Array.isArray(payload)
      ? payload as Record<string, unknown>
      : null;
    const nested = Array.isArray(payload)
      ? payload
      : Array.isArray(object?.studioforge_tool_calls)
        ? object!.studioforge_tool_calls as unknown[]
        : Array.isArray(object?.tool_calls)
          ? object!.tool_calls as unknown[]
          : object && (typeof object.name === "string" || typeof object.function === "object")
            ? [object]
            : null;
    if (!nested) {
      out.push(call);
      continue;
    }
    let expanded = 0;
    for (const [index, entry] of nested.entries()) {
      if (!entry || typeof entry !== "object") continue;
      const item = entry as Record<string, unknown>;
      const fn = item.function && typeof item.function === "object"
        ? item.function as Record<string, unknown>
        : undefined;
      const name = typeof fn?.name === "string" ? fn.name.trim() : typeof item.name === "string" ? item.name.trim() : "";
      if (!name) continue;
      const args = fn?.arguments ?? item.arguments ?? item.args ?? item.parameters ?? {};
      out.push({
        ...call,
        id: `${call.id || "envelope"}_${index}`,
        function: {
          ...call.function,
          name,
          arguments: typeof args === "string" ? args : JSON.stringify(args),
        },
      } as T);
      expanded++;
    }
    if (expanded === 0) out.push(call);
  }
  return out;
}

/** Convert internal tool history to plain chat messages for providers that never see tool-call roles. */
export function toLocalChatMessages(convo: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  const namesById = new Map<string, string>();
  for (const message of convo) {
    if (message.role !== "assistant" || !Array.isArray(message.tool_calls)) continue;
    for (const item of message.tool_calls) {
      if (!item || typeof item !== "object") continue;
      const call = item as Record<string, unknown>;
      const fn = call.function as Record<string, unknown> | undefined;
      if (typeof call.id === "string" && typeof fn?.name === "string") namesById.set(call.id, fn.name);
    }
  }

  return convo.map((message) => {
    if (message.role === "tool") {
      const id = typeof message.tool_call_id === "string" ? message.tool_call_id : "";
      const name = namesById.get(id) ?? "tool";
      const result = typeof message.content === "string" ? message.content : JSON.stringify(message.content ?? "");
      return { role: "user", content: `[Local tool result: ${name}]\n${result}\n\nContinue the user's original request. Use another local tool call if needed; otherwise provide the final answer. Do not stop after this tool result.` };
    }
    if (message.role === "assistant" && Array.isArray(message.tool_calls)) {
      const entries = message.tool_calls.flatMap((item) => {
        if (!item || typeof item !== "object") return [];
        const call = item as Record<string, unknown>;
        const fn = call.function as Record<string, unknown> | undefined;
        if (typeof fn?.name !== "string") return [];
        let argumentsValue: unknown = fn.arguments ?? {};
        if (typeof argumentsValue === "string") {
          try { argumentsValue = JSON.parse(argumentsValue); } catch { /* retain invalid args as text for diagnosis */ }
        }
        return [{ name: fn.name, arguments: argumentsValue }];
      });
      const envelope = JSON.stringify({ studioforge_tool_calls: entries });
      const content = typeof message.content === "string" && message.content ? `${message.content}\n${envelope}` : envelope;
      const { tool_calls: _toolCalls, ...plain } = message;
      return { ...plain, content };
    }
    return message;
  });
}

/** Never replace malformed or non-object arguments with an empty request unless the caller
 * explicitly knows the tool takes no arguments (some providers send an empty string for those). */
export function parseToolArguments(text: string, allowEmpty = false): { ok: true; args: Record<string, unknown> } | { ok: false; error: string } {
  let value: unknown;
  const trimmed = text.trim();
  if (!trimmed) {
    return allowEmpty
      ? { ok: true, args: {} }
      : { ok: false, error: "Tool arguments are empty. Send a complete JSON object and retry; the tool was not run." };
  }
  // Models often wrap otherwise-valid arguments in a markdown fence; unwrap that before giving up.
  const unfenced = trimmed.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    value = JSON.parse(unfenced);
  } catch {
    return { ok: false, error: "Tool arguments are not valid JSON. Send a complete JSON object and retry; the tool was not run." };
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, error: "Tool arguments must be a JSON object, not an array, null, or a scalar. The tool was not run." };
  }
  return { ok: true, args: value as Record<string, unknown> };
}

type Span = { start: number; end: number };

function xmlText(value: string): string {
  return value
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&");
}

/** Remove orphaned XML-style tool tags so they never appear as assistant prose. */
function stripProtocolNoise(value: string): string {
  return value
    .replace(/<\/?(?:antml:)?(?:invoke|parameter|function|tool_call|tool_calls|tool_use|tool_result)\b[^>]*>/gi, "")
    .replace(/<\|[a-z_]+\|>/gi, "")
    .trim();
}

/** Returns the index of the closing brace/paren, or -1 when the text is unterminated. */
function closeOf(text: string, start: number): number {
  const open = text[start];
  const close = open === "{" ? "}" : open === "(" ? ")" : "";
  if (!close) return -1;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function normalizeArgs(value: unknown): string | null {
  if (value && typeof value === "object" && !Array.isArray(value)) return JSON.stringify(value);
  if (typeof value === "string") {
    const text = value.trim();
    if (!text) return "{}";
    try {
      const parsed = JSON.parse(text);
      return parsed && typeof parsed === "object" ? JSON.stringify(parsed) : null;
    } catch {
      return null;
    }
  }
  return null;
}

/** Reads local envelopes, OpenAI-shaped wrappers, or a single call object. */
function callsFromObject(value: unknown, allowed: Set<string>): TextToolCall[] {
  if (!value || typeof value !== "object") return [];
  const obj = value as Record<string, unknown>;
  const nested = obj.studioforge_tool_calls ?? obj.tool_calls;
  if (Array.isArray(nested)) return nested.flatMap((item) => callsFromObject(item, allowed));
  if (obj.studioforge_tool && typeof obj.studioforge_tool === "object") return callsFromObject(obj.studioforge_tool, allowed);

  const fn = (obj.function ?? obj.tool_call ?? obj.call) as Record<string, unknown> | undefined;
  const rawName = fn?.name ?? obj.name ?? obj.tool ?? obj.tool_name;
  if (typeof rawName !== "string") return [];
  const name = normalizeToolName(rawName, allowed);
  if (!name) return [];
  const rawArgs = fn?.arguments ?? fn?.parameters ?? obj.arguments ?? obj.args ?? obj.parameters ?? obj.input;
  const args = normalizeArgs(rawArgs ?? {});
  return args ? [{ name, arguments: args }] : [];
}

/**
 * Finds calls the model wrote as text and removes them from `cleaned`.
 * Only names in `allowed` are accepted, so ordinary prose mentioning a tool is ignored.
 */
export function extractTextToolCalls(text: string, allowed: Set<string>): { calls: TextToolCall[]; cleaned: string } {
  const calls: TextToolCall[] = [];
  const spans: Span[] = [];
  const seen = new Set<string>();
  const add = (call: TextToolCall, start: number, end: number) => {
    const key = `${call.name}:${call.arguments}`;
    if (seen.has(key) || calls.length >= 4) return;
    seen.add(key);
    calls.push(call);
    spans.push({ start, end });
  };

  // Format 1: name{...} or name({...}), including `name: {...}` and a fenced block around it.
  const names = [...allowed].filter((n) => /^[a-z_][a-z0-9_]*$/i.test(n)).sort((a, b) => b.length - a.length);
  if (names.length > 0) {
    const pattern = new RegExp(`(^|[\\s\`*(\\[]|>)((?:${names.join("|")}))\\s*(?:=|:)?\\s*(?:\\(\\s*)?(?=\\{)`, "gi");
    for (let m = pattern.exec(text); m; m = pattern.exec(text)) {
      const start = m.index + m[1].length;
      const brace = text.indexOf("{", m.index + m[0].length - 1);
      if (brace < 0) continue;
      const end = closeOf(text, brace);
      if (end < 0) continue;
      let args: string | null = null;
      try {
        args = normalizeArgs(JSON.parse(text.slice(brace, end + 1)));
      } catch {
        args = null;
      }
      if (!args) continue;
      // `name({...})` leaves the closing parenthesis behind unless it is folded into the span.
      let stop = end + 1;
      while (stop < text.length && /\s/.test(text[stop])) stop++;
      if (text[stop] === ")") stop++;
      add({ name: m[2], arguments: args }, start, stop);
      pattern.lastIndex = stop;
    }
  }

  // Format 1b: the channel form, e.g. `to=functions.execute_luau<|constrain|>json<|message|>{...}`.
  if (names.length > 0) {
    const harmony = new RegExp(`to=(?:functions\\.)?(${names.join("|")})\\b[^{]{0,80}?\\{`, "gi");
    for (let m = harmony.exec(text); m; m = harmony.exec(text)) {
      const brace = m.index + m[0].length - 1;
      const end = closeOf(text, brace);
      if (end < 0) continue;
      let args: string | null = null;
      try {
        args = normalizeArgs(JSON.parse(text.slice(brace, end + 1)));
      } catch {
        args = null;
      }
      if (!args) continue;
      add({ name: m[1], arguments: args }, m.index, end + 1);
      harmony.lastIndex = end + 1;
    }
  }

  // Format 1c: XML-style invoke blocks used by some substitute models.
  const invokePattern = /<invoke\s+name=["']([^"']+)["']\s*>([\s\S]*?)<\/invoke>/gi;
  for (let m = invokePattern.exec(text); m; m = invokePattern.exec(text)) {
    const name = normalizeToolName(m[1], allowed);
    if (!name) continue;
    const args: Record<string, unknown> = {};
    const parameterPattern = /<parameter\s+name=["']([^"']+)["']\s*>([\s\S]*?)<\/parameter>/gi;
    for (let p = parameterPattern.exec(m[2]); p; p = parameterPattern.exec(m[2])) {
      const raw = xmlText(p[2].trim());
      let value: unknown = raw;
      if (/^[{[]/.test(raw)) {
        try { value = JSON.parse(raw) as unknown; } catch { /* keep the raw text */ }
      }
      args[p[1]] = value;
    }
    add({ name, arguments: JSON.stringify(args) }, m.index, m.index + m[0].length);
  }

  // Format 2: a JSON object/array carrying the call, often inside a ```json fence.
  let depthGuard = 0;
  for (let i = 0; i < text.length && depthGuard < 120; i++) {
    if (text[i] !== "{") continue;
    depthGuard++;
    const end = closeOf(text, i);
    if (end < 0) continue;
    try {
      const calls = callsFromObject(JSON.parse(text.slice(i, end + 1)), allowed);
      for (const call of calls) add(call, i, end + 1);
    } catch {
      /* not a JSON object; keep scanning */
    }
  }

  if (calls.length === 0) return { calls, cleaned: stripProtocolNoise(text) };
  spans.sort((a, b) => a.start - b.start);
  let cleaned = "";
  let cursor = 0;
  for (const span of spans) {
    if (span.start < cursor) continue;
    cleaned += text.slice(cursor, span.start);
    cursor = span.end;
  }
  cleaned += text.slice(cursor);
  // Channel markers and orphaned tool tags are protocol noise, not reply text.
  return { calls, cleaned: stripProtocolNoise(cleaned.replace(/```(?:json|luau|lua)?\s*```/gi, "")) };
}
