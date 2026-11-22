// A minimal Studio MCP server used by tests: same shape as Roblox's list_roblox_studios output.
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const STUDIOS = [
  { id: "studio-a", name: "My Game", placeId: 111 },
  // A local place has no place id; only its name identifies it.
  { id: "studio-b", name: "My Game", placeId: undefined },
];

const server = new Server({ name: "fake-studio", version: "0.0.1" }, { capabilities: { tools: {} } });

// Studio runs one MCP call at a time; a status check that lands during a long tool call fails.
// "busy-list" arms this so tests can reproduce that collision.
let listFailures = 0;

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    { name: "list_roblox_studios", description: "List Studio instances", inputSchema: { type: "object", properties: {} } },
    { name: "get_studio_state", description: "Read play state", inputSchema: { type: "object", properties: {} } },
    { name: "execute_luau", description: "Run Luau", inputSchema: { type: "object", properties: { code: { type: "string" } } } },
    { name: "generate_mesh", description: "Generate a textured mesh", inputSchema: { type: "object", properties: { textPrompt: { type: "string" }, maxTriangles: { type: "number" } } } },
    { name: "multi_edit", description: "Edit script", inputSchema: { type: "object", properties: { file_path: { type: "string" } } } },
    { name: "skill", description: "Load a skill", inputSchema: { type: "object", properties: { skill_name: { type: "string" } } } },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;
  if (name === "list_roblox_studios") {
    if (listFailures > 0) {
      listFailures -= 1;
      throw new Error("Studio is busy running a tool");
    }
    return { content: [{ type: "text", text: JSON.stringify({ studios: STUDIOS }) }] };
  }
  if (name === "get_studio_state") {
    return {
      content: [{ type: "text", text: JSON.stringify({ playState: "Editing", datamodelTypes: ["Edit", "Server", "Client"], studioId: args?.studio_id }) }],
    };
  }
  if (name === "generate_mesh" && args?.textPrompt === "mesh-error") {
    return { content: [{ type: "text", text: "Mesh generation failed: prompt rejected" }] };
  }
  if (name === "generate_mesh" && args?.textPrompt === "mesh-empty") {
    return { content: [] };
  }
  if (name === "generate_mesh") {
    return { content: [{ type: "text", text: `Generated textured mesh in Workspace for: ${String(args?.textPrompt ?? "")}` }] };
  }
  if (name === "execute_luau" && args?.code === "ordinary-error") {
    return { content: [{ type: "text", text: "Could not find instance ReplicatedStorage.Remote" }] };
  }
  if (name === "execute_luau" && args?.code === "empty-result") {
    return { content: [] };
  }
  if (name === "execute_luau" && args?.code === "structured-error") {
    return { content: [], structuredContent: { success: false, error: "Execution failed" } };
  }
  if (name === "execute_luau" && args?.code === "structured-error-without-message") {
    return { content: [], structuredContent: { success: false } };
  }
  if (name === "execute_luau" && args?.code === "busy-list") {
    listFailures = 2;
    return { content: [{ type: "text", text: "Working" }] };
  }
  if (name === "execute_luau") {
    return { content: [{ type: "text", text: "Created ReplicatedStorage.Remote.InitData" }] };
  }
  if (name === "multi_edit") {
    return { content: [{ type: "text", text: "Script updated" }] };
  }
  if (name === "skill") {
    return { content: [{ type: "text", text: `# ${String(args?.skill_name ?? "unknown")} instructions` }] };
  }
  return { content: [{ type: "text", text: `Unknown tool ${name}` }], isError: true };
});

await server.connect(new StdioServerTransport());
