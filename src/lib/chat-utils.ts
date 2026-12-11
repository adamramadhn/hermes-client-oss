import type { ChatMessage } from "@/lib/mock";

const DESTRUCTIVE_PATTERNS: RegExp[] = [
  /\brm\s+(-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r)\b/i,
  /\brm\s+-rf\b/i,
  /git\s+push\b[^\n]*--force/i,
  /git\s+push\b[^\n]*\s-f\b/i,
  /(^|[^\w])dd\s+if=/i,
  />\s*\/dev\/sd[a-z]/i,
  /\bmkfs\b/i,
  /\bgit\s+reset\s+--hard\b/i,
];

/** Commands that warrant hold-to-confirm before approving. */
export function isDestructiveCommand(command: string): boolean {
  return DESTRUCTIVE_PATTERNS.some((pattern) => pattern.test(command));
}

/** Raw markdown of an assistant message (for the copy button). */
export function messageToMarkdown(message: ChatMessage): string {
  return message.blocks
    .map((block) => {
      switch (block.type) {
        case "markdown":
          return block.text;
        case "code":
          return [
            "```" + block.code.lang.toLowerCase(),
            block.code.lines
              .map((line) => line.tokens.map((token) => token.text).join(""))
              .join("\n"),
            "```",
          ].join("\n");
        case "approval":
          return `> **Approval requested**\n> \`${block.approval.command}\`\n> in \`${block.approval.target}\``;
        case "secret":
          return `> **${block.secret.title}** — credential requested (never sent in plain text).`;
        case "activity":
          return `> ${block.activity.summary}`;
        case "subagent":
          return `> Subagent \`${block.subagent.name}\` — ${block.subagent.lineage}`;
      }
    })
    .join("\n\n");
}
