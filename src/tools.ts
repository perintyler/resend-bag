import { Barry } from "@barry-rocks/sdk";
import { type ToolContext } from "@barry-rocks/sdk/tools";
import { defineTool } from "@barry-rocks/sdk/tools";
import { z } from "zod";
import { EmailClient } from "./client.js";
import { readFile } from "fs/promises";
import { basename } from "path";

export { listEmails, readEmail, searchEmails, markEmailRead, deleteEmail, replyEmail, forwardEmail } from "./inbox.js";
export { listSpamSenders, addSpamSender, removeSpamSender, markAsSpam } from "./spam.js";

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} not set`);
  return value;
}

// BARRY_EMAIL_ADDRESS is the sender identity (config, not a secret). The Resend
// API key is a per-profile secret resolved from the bag SDK accessor (see manifest).
// Both are read when a tool runs, never at import: Barry imports this module to
// read tool definitions in processes that may not have the bag's environment.

async function emailClient(context?: ToolContext): Promise<EmailClient> {
  const key = (await Barry.bag("resend").secret("RESEND_API_KEY"));
  if (!key) {
    throw new Error("RESEND_API_KEY not set. Add it to the active profile's secrets (from resend.com).");
  }
  return new EmailClient(key);
}

export const sendEmail = defineTool({
  namespace: "resend",
  access: "write",
  name: "send_email",
  description: "Send an email using Resend. Supports plain text and HTML emails with optional CC, BCC, and reply-to addresses.",
  secrets: ["RESEND_API_KEY"],
  schema: {
    to: z.union([z.string().email(), z.array(z.string().email())]).describe("Recipient email address(es)"),
    subject: z.string().min(1).max(998).describe("Email subject line"),
    body: z.string().min(1).describe("Email body content (plain text or HTML if html=true)"),
    cc: z.union([z.string().email(), z.array(z.string().email())]).optional().describe("CC recipient(s)"),
    bcc: z.union([z.string().email(), z.array(z.string().email())]).optional().describe("BCC recipient(s)"),
    replyTo: z.string().email().optional().describe("Reply-to email address"),
    html: z.boolean().optional().describe("If true, body is treated as HTML content"),
    attachments: z
      .array(
        z.object({
          path: z.string().describe("Absolute file path to attach"),
          filename: z.string().optional().describe("Override filename"),
        })
      )
      .optional()
      .describe("File attachments (reads from local filesystem)"),
  },
  paths: ["attachments[].path"],
  handler: async ({ to, subject, body, cc, bcc, replyTo, html, attachments }, context) => {
    const from = requireEnv("BARRY_EMAIL_ADDRESS");
    const client = (await emailClient(context));

    const emailAttachments = attachments?.length
      ? await Promise.all(
          attachments.map(async (att) => ({
            filename: att.filename || basename(att.path),
            content: await readFile(att.path),
          }))
        )
      : undefined;

    const result = await client.send({
      from,
      to,
      subject,
      ...(html ? { html: body } : { text: body }),
      cc,
      bcc,
      replyTo,
      attachments: emailAttachments,
    });

    return { success: true, messageId: result.id, to, subject };
  },
  cliFormat: (result) => {
    const r = result as { messageId: string; to: string | string[]; subject: string };
    const recipient = Array.isArray(r.to) ? r.to.join(", ") : r.to;
    return `Sent "${r.subject}" to ${recipient} (${r.messageId})`;
  },
});

export const emailStatus = defineTool({
  namespace: "resend",
  access: "read",
  name: "email_status",
  description: "Check the status of the email service configuration",
  secrets: ["RESEND_API_KEY"],
  schema: {},
  paths: [],
  handler: async (_params, context) => {
    const configured = !!(await Barry.bag("resend").secret("RESEND_API_KEY"));
    return {
      configured,
      apiKey: configured ? "Set" : "Not set",
      from: requireEnv("BARRY_EMAIL_ADDRESS"),
    };
  },
  cliFormat: (result) => {
    const r = result as { configured: boolean; apiKey: string; from: string };
    return `Configured: ${r.configured ? "yes" : "no"}\nAPI Key: ${r.apiKey}\nFrom: ${r.from}`;
  },
});
