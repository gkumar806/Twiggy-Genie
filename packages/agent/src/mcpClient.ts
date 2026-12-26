import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

export interface McpToolDefinition {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

export class TwiggyMcpClient {
  private client: Client | null = null;
  private transport: StreamableHTTPClientTransport | null = null;

  constructor(
    private readonly mcpUrl: string,
    private readonly token: string
  ) {}

  async connect(): Promise<void> {
    if (this.client) return;

    this.transport = new StreamableHTTPClientTransport(new URL(this.mcpUrl), {
      requestInit: {
        headers: {
          Authorization: `Bearer ${this.token}`,
        },
      },
    });

    this.client = new Client(
      { name: "twiggy-genie-agent", version: "0.1.0" },
      { capabilities: {} }
    );

    await this.client.connect(this.transport);
  }

  async listTools(): Promise<McpToolDefinition[]> {
    await this.connect();
    const res = await this.client!.listTools();
    return res.tools.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: (t.inputSchema ?? { type: "object", properties: {} }) as Record<
        string,
        unknown
      >,
    }));
  }

  async callTool(
    name: string,
    args: Record<string, unknown>
  ): Promise<{ isError: boolean; text: string }> {
    await this.connect();
    const res = await this.client!.callTool({ name, arguments: args });
    const textParts = Array.isArray(res.content)
      ? res.content
          .filter(
            (c): c is { type: "text"; text: string } =>
              typeof c === "object" && c !== null && c.type === "text"
          )
          .map((c) => c.text)
      : [];

    return {
      isError: Boolean(res.isError),
      text: textParts.join("\n"),
    };
  }

  async close(): Promise<void> {
    await this.transport?.close().catch(() => {});
    await this.client?.close().catch(() => {});
    this.transport = null;
    this.client = null;
  }
}
