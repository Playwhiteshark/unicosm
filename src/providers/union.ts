import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";

import type { UnionConfig } from "../config.js";
import {
  UNION_ACCOUNT_SECTIONS,
  UnionBrowserClient,
} from "../union/browser-client.js";

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

export class UnionProvider {
  private readonly browser: UnionBrowserClient;

  constructor(private readonly config: UnionConfig) {
    this.browser = new UnionBrowserClient(config);
  }

  get configured(): boolean {
    return this.browser.profileExists;
  }

  get authMode(): "browser-session" | "not-configured" {
    return this.browser.profileExists ? "browser-session" : "not-configured";
  }

  register(server: McpServer): void {
    server.registerTool(
      "union_status",
      {
        title: "Students' Union UCL account status",
        description: "Check whether the local read-only Students' Union UCL browser session is authenticated.",
        inputSchema: z.object({}),
        annotations: READ_ONLY,
      },
      async () => this.run("Students' Union status", () => this.browser.status()),
    );

    server.registerTool(
      "union_account_overview",
      {
        title: "Read Students' Union UCL My account overview",
        description: "Read the authenticated student's own Students' Union UCL My account page as bounded text, including the private account navigation and any currently visible account summary. Use this instead of inferring the student's personal state from public Union listings.",
        inputSchema: z.object({}),
        annotations: READ_ONLY,
      },
      async () => this.run("Students' Union account overview", () => this.browser.accountOverview()),
    );

    server.registerTool(
      "union_account_section",
      {
        title: "Read a Students' Union UCL private account section",
        description: "Read one authenticated Students' Union UCL account section as bounded text. Supported sections are memberships, bookings, tickets, orders, courses/training, submissions, elections, and saved items. Sensitive profile-edit, bank-detail, contact-preference, and self-definition pages are intentionally not exposed.",
        inputSchema: z.object({
          section: z.enum(UNION_ACCOUNT_SECTIONS),
        }),
        annotations: READ_ONLY,
      },
      async ({ section }) => this.run(
        `Students' Union ${section}`,
        () => this.browser.accountSection(section),
      ),
    );
  }

  async close(): Promise<void> {
    await this.browser.close();
  }

  private notConfigured() {
    return {
      isError: true,
      content: [{
        type: "text" as const,
        text: [
          "Students' Union UCL is not authenticated locally.",
          "Run `study-connector signin union`, choose 'Log in with UCL', complete normal UCL sign-in in the opened browser, then retry.",
          "The connector does not ask for or store the UCL password; only the resulting Students' Union site session is kept locally.",
        ].join("\n"),
      }],
    };
  }

  private async run(label: string, operation: () => Promise<unknown>) {
    if (!this.browser.profileExists) return this.notConfigured();
    try {
      const value = await operation();
      return {
        content: [{
          type: "text" as const,
          text: JSON.stringify(value, null, 2),
        }],
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        isError: true,
        content: [{
          type: "text" as const,
          text: `${label} browser-session failed: ${message.replace(/[\r\n\t]+/g, " ").trim()}`,
        }],
      };
    }
  }
}
