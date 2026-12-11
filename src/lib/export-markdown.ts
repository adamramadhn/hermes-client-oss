/** Session transcript → Markdown file (client-side download). */
import type { LiveMessage } from "@/lib/gateway/types";
import { formatElapsed, summarize } from "@/lib/turn-activity/model";

function stamp(ts: number | undefined): string {
  if (!ts) return "";
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return ` · ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function quote(text: string): string {
  return text
    .split("\n")
    .map((line) => (line ? `> ${line}` : ">"))
    .join("\n");
}

export function sessionToMarkdown(title: string, messages: LiveMessage[], exportedAt = Date.now()): string {
  const out = [`# ${title.trim() || "Untitled session"}`, "", `_Exported${stamp(exportedAt)}_`, ""];
  for (const message of messages) {
    if (message.role === "notice") {
      // Internal gateway notification — never exported as "You".
      out.push(`_⚙ ${message.notice?.label ?? "Notifikasi sistem"}${message.text ? ` · ${message.text}` : ""}_`, "");
      continue;
    }
    if (message.role === "system") {
      out.push(`_${message.text}_`, "");
      continue;
    }
    if (message.role === "tool") {
      out.push(`- ✓ ${message.toolName ? `\`${message.toolName}\` · ` : ""}${message.text}`, "");
      continue;
    }
    if (message.role === "user") {
      out.push(`## You${stamp(message.ts)}`, "", quote(message.text || "(attachment)"), "");
      if (message.images?.length) out.push(`_${message.images.length} image(s) attached_`, "");
      continue;
    }
    const flags = message.status && message.status !== "complete" ? ` (${message.status})` : "";
    out.push(`## Hermes${stamp(message.ts)}${flags}`, "");
    if (message.activity && message.activity.entries.length > 0) {
      const s = summarize(message.activity);
      const took =
        message.activity.startedAt !== undefined && message.activity.endedAt !== undefined
          ? ` in ${formatElapsed(message.activity.endedAt - message.activity.startedAt)}`
          : "";
      out.push(`_${s.steps} step(s), ${s.commands} command(s), ${s.files} file(s)${took}_`, "");
    }
    out.push(message.text || "_(no text)_", "");
  }
  return `${out.join("\n").trimEnd()}\n`;
}

export function markdownFilename(title: string): string {
  const slug = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/[\s_]+/g, "-")
    .slice(0, 60);
  return `${slug || "session"}.md`;
}

export function downloadMarkdown(title: string, messages: LiveMessage[]) {
  const blob = new Blob([sessionToMarkdown(title, messages)], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = markdownFilename(title);
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
