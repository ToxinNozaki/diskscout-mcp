import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { tools } from "./tools.js";
import { fail } from "./shared.js";

export async function startServer(version: string): Promise<void> {
  const server = new McpServer({ name: "diskscout-mcp", version });
  for (const t of tools) {
    server.registerTool(
      t.name,
      {
        title: t.title,
        description: t.description,
        inputSchema: t.inputSchema,
        annotations: { readOnlyHint: t.readOnly, destructiveHint: t.destructive, idempotentHint: t.readOnly, openWorldHint: false },
      },
      (args: unknown) => t.handler(args).catch((err: Error) => fail(`Error: ${err.message}`))
    );
  }
  await server.connect(new StdioServerTransport());
  console.error(`diskscout-mcp ${version} ready on stdio`);
}
