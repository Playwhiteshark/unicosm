import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";

import type { MoodleConfig } from "../config.js";
import { extractDownloadedToolResult } from "../documents/extract.js";
import { ChildMcpClient, childFailure } from "../mcp/child.js";

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

export class MoodleProvider {
  private readonly child?: ChildMcpClient;

  constructor(private readonly config: MoodleConfig) {
    if (config.token) {
      this.child = new ChildMcpClient({
        name: "moodle",
        command: process.execPath,
        args: [config.entrypoint],
        env: {
          MOODLE_URL: config.siteUrl,
          MOODLE_TOKEN: config.token,
        },
      });
    }
  }

  get configured(): boolean {
    return Boolean(this.child);
  }

  register(server: McpServer): void {
    server.registerTool(
      "moodle_status",
      {
        title: "UCL Moodle status",
        description: "Check whether the Moodle provider is configured and, when possible, query Moodle site/API information.",
        inputSchema: z.object({}),
        annotations: READ_ONLY,
      },
      async () => {
        if (!this.child) {
          return {
            content: [{
              type: "text" as const,
              text: [
                "Moodle is not configured yet.",
                `Site: ${this.config.siteUrl}`,
                "Set UCL_MOODLE_TOKEN locally to a real Moodle mobile/web-service token.",
                "Do not use the RSS token shown on Moodle's token page; it is a different credential.",
              ].join("\n"),
            }],
          };
        }

        return this.forward("moodle_get_site_info");
      },
    );

    server.registerTool(
      "moodle_courses",
      {
        title: "List UCL Moodle courses",
        description: "List the authenticated student's enrolled Moodle courses.",
        inputSchema: z.object({}),
        annotations: READ_ONLY,
      },
      async () => this.forward("moodle_list_courses"),
    );

    server.registerTool(
      "moodle_course_outline",
      {
        title: "Read Moodle course outline",
        description: "Read sections and activities for one enrolled Moodle course.",
        inputSchema: z.object({ courseId: z.number().int().positive() }),
        annotations: READ_ONLY,
      },
      async ({ courseId }) => this.forward("moodle_get_course", { courseId }),
    );

    server.registerTool(
      "moodle_resources",
      {
        title: "List Moodle resources",
        description: "List files and links for a course, grouped by section. File downloads use opaque file IDs from the upstream Moodle MCP.",
        inputSchema: z.object({ courseId: z.number().int().positive() }),
        annotations: READ_ONLY,
      },
      async ({ courseId }) => this.forward("moodle_list_resources", { courseId }),
    );

    server.registerTool(
      "moodle_fetch_resource",
      {
        title: "Fetch selected Moodle resource",
        description: "Fetch one explicitly selected Moodle file using the opaque fileId returned by moodle_resources. Returns upstream text or the raw embedded binary resource.",
        inputSchema: z.object({ fileId: z.string().min(1) }),
        annotations: READ_ONLY,
      },
      async ({ fileId }) => this.forward("moodle_download_file", { fileId }),
    );

    server.registerTool(
      "moodle_read_resource",
      {
        title: "Read selected Moodle document",
        description: "Fetch one explicitly selected Moodle resource and extract model-friendly text/Markdown. PDF, PPTX, DOCX and common office formats are parsed locally with officeparser; no bulk course ingestion occurs.",
        inputSchema: z.object({
          fileId: z.string().min(1),
          format: z.enum(["markdown", "text"]).default("markdown"),
        }),
        annotations: READ_ONLY,
      },
      async ({ fileId, format }) => {
        if (!this.child) return this.notConfigured();

        try {
          const downloaded = await this.child.callTool("moodle_download_file", { fileId });
          const document = await extractDownloadedToolResult(downloaded, format);
          const metadata = [
            `# ${document.filename}`,
            `- MIME: ${document.mimeType}`,
            `- Extraction format: ${document.format}`,
            `- Truncated: ${document.truncated ? "yes" : "no"}`,
            ...(document.warnings.length > 0 ? [`- Parser warnings: ${document.warnings.join(" | ")}`] : []),
          ].join("\n");

          return {
            content: [{
              type: "text" as const,
              text: `${metadata}\n\n${document.text}`,
            }],
          };
        } catch (error) {
          return childFailure("Moodle document extraction", error);
        }
      },
    );
  }

  async close(): Promise<void> {
    await this.child?.close();
  }

  private notConfigured() {
    return {
      isError: true,
      content: [{
        type: "text" as const,
        text: "Moodle is not configured. Set UCL_MOODLE_TOKEN locally after obtaining a genuine Moodle mobile/web-service token.",
      }],
    };
  }

  private async forward(name: string, args: Record<string, unknown> = {}) {
    if (!this.child) return this.notConfigured();

    try {
      return await this.child.callTool(name, args) as any;
    } catch (error) {
      return childFailure("Moodle", error);
    }
  }
}
