/**
 * Shiki highlighting — SERVER ONLY (keeps the ~1MB highlighter out of the
 * client bundle). Pages pre-render highlighted HTML at build time and pass
 * it to client components as plain strings.
 */
import {
  createHighlighter,
  type Highlighter,
  type ThemeRegistrationRaw,
} from "shiki";

import type { ChatBlock, ChatMessage, StreamScript } from "@/lib/mock";
import type { CodeSample } from "@/lib/mock";

/** Dark theme harmonized with the Hermes code palette. */
export const hermesTheme: ThemeRegistrationRaw = {
  name: "hermes-dark",
  type: "dark",
  colors: {
    "editor.background": "#0E0E10",
    "editor.foreground": "#D4D4D8",
  },
  // Token rules live in `settings` (the raw TextMate field shiki reads).
  // They used to sit in `tokenColors` next to an empty `settings: []`, which
  // won — every token rendered in the plain foreground color.
  settings: [
    { scope: ["comment", "punctuation.definition.comment"], settings: { foreground: "#9A9AA3", fontStyle: "italic" } },
    { scope: ["string", "punctuation.definition.string"], settings: { foreground: "#34D399" } },
    { scope: ["constant.numeric", "constant.language", "constant.character.escape"], settings: { foreground: "#C792EA" } },
    { scope: ["keyword", "keyword.control", "storage", "storage.type.function", "storage.type.modifier"], settings: { foreground: "#FF9142" } },
    { scope: ["entity.name.function", "support.function", "meta.function-call.generic", "variable.function"], settings: { foreground: "#7CB7FF" } },
    { scope: ["entity.name.type", "entity.name.class", "support.type", "support.class", "entity.name.tag", "entity.other.attribute-name"], settings: { foreground: "#C792EA" } },
    { scope: ["variable.other.property", "support.variable.property", "meta.property-name"], settings: { foreground: "#7CB7FF" } },
    { scope: ["keyword.operator", "punctuation.separator", "punctuation.terminator", "punctuation.accessor"], settings: { foreground: "#A1A1AA" } },
    { scope: ["variable", "meta.var-name"], settings: { foreground: "#D4D4D8" } },
    { scope: ["entity.name.filename", "support.variable"], settings: { foreground: "#D4D4D8" } },
    { scope: ["markup.heading"], settings: { foreground: "#FF9142" } },
  ],
};

let highlighterPromise: Promise<Highlighter> | null = null;

async function getHighlighter(): Promise<Highlighter> {
  highlighterPromise ??= createHighlighter({
    themes: [hermesTheme],
    langs: ["typescript", "bash"],
  });
  return highlighterPromise;
}

export type ShikiLang = "typescript" | "bash";

function toShikiLang(lang: string): ShikiLang {
  const normalized = lang.toLowerCase();
  if (normalized === "bash" || normalized === "sh" || normalized === "shell") {
    return "bash";
  }
  return "typescript";
}

/** Highlight to shiki HTML (single `hermes-dark` theme). */
export async function highlightCode(
  code: string,
  lang: string
): Promise<string> {
  const highlighter = await getHighlighter();
  return highlighter.codeToHtml(code, {
    lang: toShikiLang(lang),
    theme: "hermes-dark",
  });
}

export interface DecoratedCodeSample extends CodeSample {
  /** Pre-rendered shiki HTML for the code body. */
  html: string;
}

export async function decorateCode(code: CodeSample): Promise<DecoratedCodeSample> {
  return {
    ...code,
    html: await highlightCode(
      code.lines.map((line) => line.tokens.map((t) => t.text).join("")).join("\n"),
      code.lang
    ),
  };
}

/* ---------------------------------------------------------------- */
/* Thread / stream decoration for the chat page                      */
/* ---------------------------------------------------------------- */

type DecoratedChatBlock = Exclude<ChatBlock, { type: "code" }> | {
  type: "code";
  id: string;
  code: DecoratedCodeSample;
};

export type { DecoratedChatBlock };

export interface DecoratedChatMessage {
  id: string;
  role: ChatMessage["role"];
  blocks: DecoratedChatBlock[];
}

export interface DecoratedStreamScript {
  preamble: string;
  code: DecoratedCodeSample;
}

export async function decorateMessages(
  messages: ChatMessage[]
): Promise<DecoratedChatMessage[]> {
  return Promise.all(
    messages.map(async (message) => ({
      id: message.id,
      role: message.role,
      blocks: (await Promise.all(
        message.blocks.map(async (block) =>
          block.type === "code"
            ? { type: "code" as const, id: block.id, code: await decorateCode(block.code) }
            : block
        )
      )) as DecoratedChatBlock[],
    }))
  );
}

export async function decorateStream(
  script: StreamScript
): Promise<DecoratedStreamScript> {
  return { preamble: script.preamble, code: await decorateCode(script.code) };
}
