/**
 * Static mock data — Milestone 2. Mirrors the approved design frames
 * (mobile-chat-main, mobile-approval, mobile-secret, mobile-composer-states).
 * 100% mock: no API calls anywhere.
 */

export type SessionStatus = "working" | "approval" | "error" | "idle";

export interface Session {
  id: string;
  title: string;
  status: SessionStatus;
  time: string;
  preview: string;
}

export interface Gateway {
  name: string;
  profile: string;
  connected: boolean;
}

export interface CodeToken {
  text: string;
  kind: "kw" | "kw2" | "fn" | "str" | "pl" | "cm";
}

export interface CodeLine {
  tokens: CodeToken[];
}

export interface CodeSample {
  file: string;
  lang: string;
  lines: CodeLine[];
}

export interface Subagent {
  id: string;
  name: string;
  status: "working" | "done" | "error";
  /** e.g. "2m · model model-contoh · tools: terminal, browser" */
  lineage: string;
  /** Live stream preview lines (last line gets the caret). */
  stream: string[];
}

/* ------------------------------------------------------------------ */
/* Timeline blocks                                                     */
/* ------------------------------------------------------------------ */

export type ActivityItemStatus = "ok" | "error" | "running";
export type ActivityItemIcon = "terminal" | "file-edit" | "file-new" | "bot";

export interface ActivityItem {
  time: string;
  icon: ActivityItemIcon;
  label: string;
  status: ActivityItemStatus;
}

export interface ActivityGroupData {
  /** Collapsed summary, e.g. "Ran 3 commands · 2 file edits · 42s". */
  summary: string;
  items: ActivityItem[];
}

export interface ApprovalData {
  title: string;
  command: string;
  target: string;
  /** Destructive commands (rm -rf, git push --force, dd) require hold-to-confirm. */
  destructive: boolean;
  /** Real gateway approvals may carry a description beside the command. */
  description?: string;
  /** Real gateway approvals carry the pending choice ids. */
  choices?: string[];
}

export interface SecretData {
  kicker: string;
  title: string;
  caption: string;
  /** Vault key (sanitized server-side). */
  vaultKey: string;
  placeholder?: string;
}

export type ChatBlock =
  | { type: "markdown"; id: string; text: string }
  | { type: "code"; id: string; code: CodeSample }
  | { type: "activity"; id: string; activity: ActivityGroupData }
  | { type: "subagent"; id: string; subagent: Subagent }
  | { type: "approval"; id: string; approval: ApprovalData }
  | { type: "secret"; id: string; secret: SecretData };

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  blocks: ChatBlock[];
}

export interface QueuedMessage {
  id: string;
  text: string;
}

/** Canned streaming reply (Milestone 2 simulation). */
export interface StreamScript {
  /** Instant prose line before the code starts streaming. */
  preamble: string;
  code: CodeSample;
}

/* ------------------------------------------------------------------ */
/* Data                                                                */
/* ------------------------------------------------------------------ */

export const gateway: Gateway = {
  name: "gateway",
  profile: "default",
  connected: true,
};

export const sessions: Session[] = [
  {
    id: "refactor-gateway",
    title: "Refactor gateway",
    status: "working",
    time: "now",
    preview: "code-reviewer is checking the SSE handler…",
  },
  {
    id: "clean-dist-rebuild",
    title: "Clean dist & rebuild",
    status: "approval",
    time: "4m",
    preview: "Wants to run rm -rf ./dist && pnpm build",
  },
  {
    id: "9router-setup",
    title: "9router setup",
    status: "idle",
    time: "1h",
    preview: "Waiting for API key",
  },
  {
    id: "blog-draft-agents",
    title: "Blog draft: agents",
    status: "idle",
    time: "yesterday",
    preview: "Outline looks good — tighten section 3.",
  },
  {
    id: "home-lab-inventory",
    title: "Home lab inventory",
    status: "idle",
    time: "yesterday",
    preview: "Exported 42 devices to inventory.csv",
  },
];

const tk = (text: string, kind: CodeToken["kind"]): CodeToken => ({ text, kind });

const gatewayCode: CodeSample = {
  file: "gateway.ts",
  lang: "TypeScript",
  lines: [
    {
      tokens: [
        tk("export", "kw"),
        tk(" ", "pl"),
        tk("async function", "kw2"),
        tk(" ", "pl"),
        tk("stream", "fn"),
        tk("(req, res) {", "pl"),
      ],
    },
    {
      tokens: [
        tk("res.", "pl"),
        tk("setHeader", "fn"),
        tk("(", "pl"),
        tk("'Content-Type'", "str"),
        tk(",", "pl"),
        tk(" ", "pl"),
        tk("'text/event-stream'", "str"),
        tk(");", "pl"),
      ],
    },
    {
      tokens: [
        tk("  ", "pl"),
        tk("for await", "kw"),
        tk(" (", "pl"),
        tk("const", "kw2"),
        tk(" tok ", "pl"),
        tk("of", "kw"),
        tk(" agent.", "pl"),
        tk("run", "fn"),
        tk("()) {", "pl"),
      ],
    },
    {
      tokens: [
        tk("  res.", "pl"),
        tk("write", "fn"),
        tk("(", "pl"),
        tk("`data: ${tok}\\n\\n`", "str"),
        tk(");", "pl"),
      ],
    },
    { tokens: [tk("}", "pl")] },
    { tokens: [tk("  // flush & close", "cm")] },
    {
      tokens: [tk("  res.", "pl"), tk("end", "fn"), tk("();", "pl")],
    },
    { tokens: [tk("}", "pl")] },
  ],
};

const guardCode: CodeSample = {
  file: "sse.ts",
  lang: "TypeScript",
  lines: [
    {
      tokens: [
        tk("export", "kw"),
        tk(" ", "pl"),
        tk("function", "kw2"),
        tk(" ", "pl"),
        tk("attachDisconnectGuard", "fn"),
        tk("(req, abort) {", "pl"),
      ],
    },
    {
      tokens: [
        tk("  req.", "pl"),
        tk("on", "fn"),
        tk("(", "pl"),
        tk("'close'", "str"),
        tk(", () => {", "pl"),
      ],
    },
    {
      tokens: [
        tk("    ", "pl"),
        tk("if", "kw"),
        tk(" (!res.", "pl"),
        tk("writableEnded", "fn"),
        tk(") abort();", "pl"),
      ],
    },
    { tokens: [tk("  });", "pl")] },
    { tokens: [tk("}", "pl")] },
  ],
};

const codeReviewer: Subagent = {
  id: "code-reviewer",
  name: "code-reviewer",
  status: "working",
  lineage: "2m · model model-contoh · tools: terminal, browser",
  stream: [
    "Reviewing gateway.ts. The SSE loop never handles client disconnects — add a req.on('close') guard so agent.run() is aborted.",
    "Checking sse.ts next",
  ],
};

export const threads: Record<string, ChatMessage[]> = {
  "refactor-gateway": [
    {
      id: "m1",
      role: "user",
      blocks: [
        {
          type: "markdown",
          id: "m1b1",
          text: "Can you refactor the gateway to stream SSE?",
        },
      ],
    },
    {
      id: "m2",
      role: "assistant",
      blocks: [
        {
          type: "markdown",
          id: "m2b1",
          text: "Sure. I'll swap the polling handler for a streaming endpoint that flushes each token as an SSE event, and keep the old route behind a flag.",
        },
        { type: "code", id: "m2b2", code: gatewayCode },
        {
          type: "activity",
          id: "m2b3",
          activity: {
            summary: "Ran 3 commands · 2 file edits · 42s",
            items: [
              { time: "14:02:11", icon: "terminal", label: "pnpm test gateway", status: "ok" },
              { time: "14:02:34", icon: "file-edit", label: "Edited gateway.ts  +24 −9", status: "ok" },
              { time: "14:02:40", icon: "file-new", label: "Created sse.ts", status: "ok" },
              { time: "14:02:52", icon: "terminal", label: "pnpm tsc --noEmit", status: "ok" },
              { time: "14:03:01", icon: "terminal", label: "pnpm test sse — 1 failed", status: "error" },
            ],
          },
        },
        { type: "subagent", id: "m2b4", subagent: codeReviewer },
      ],
    },
  ],
  "clean-dist-rebuild": [
    {
      id: "m1",
      role: "user",
      blocks: [
        {
          type: "markdown",
          id: "m1b1",
          text: "Clean the dist folder and rebuild everything.",
        },
      ],
    },
    {
      id: "m2",
      role: "assistant",
      blocks: [
        {
          type: "markdown",
          id: "m2b1",
          text: "Heads up — this wipes `./dist` before rebuilding. It's destructive, so I want your explicit go-ahead.",
        },
        {
          type: "approval",
          id: "m2b2",
          approval: {
            title: "Hermes wants to run a command",
            command: "rm -rf ./dist && pnpm build",
            target: "~/hermes/apps/gateway",
            destructive: true,
          },
        },
      ],
    },
  ],
  "9router-setup": [
    {
      id: "m1",
      role: "user",
      blocks: [
        { type: "markdown", id: "m1b1", text: "Set up an example LLM router (9router)." },
      ],
    },
    {
      id: "m2",
      role: "assistant",
      blocks: [
        {
          type: "markdown",
          id: "m2b1",
          text: "Everything is staged — I just need the **API key** to register the node. Paste it below and I'll finish the setup.",
        },
        {
          type: "secret",
          id: "m2b2",
          secret: {
            kicker: "Private credential",
            title: "API key for 9router",
            caption:
              "Stored in the local vault — never enters the transcript.",
            vaultKey: "9router-api-key",
            placeholder: "9r_live_••••••••••••",
          },
        },
      ],
    },
  ],
  "blog-draft-agents": [
    {
      id: "m1",
      role: "user",
      blocks: [
        {
          type: "markdown",
          id: "m1b1",
          text: "Draft the blog post on personal agents.",
        },
      ],
    },
    {
      id: "m2",
      role: "assistant",
      blocks: [
        {
          type: "markdown",
          id: "m2b1",
          text: `## Outline v2

Section 3 was thin, so I tightened it around **local-first routing**:

1. Why *local-first* — latency, privacy, cost
2. Anatomy of a personal agent
3. **Local-first routing** — sessions live on your box, the cloud is optional

| Section | Status | Words |
| --- | --- | --- |
| Why local-first | done | 620 |
| Anatomy | draft | 480 |
| Local-first routing | tightened | 540 |

> Keep tools small and composable — the agent is the composer, not the orchestra.

**Note:** section word counts include the pull-quote. Reference implementation lives in \`gateway.ts\` if you want to cite code.`,
        },
      ],
    },
  ],
  "home-lab-inventory": [
    {
      id: "m1",
      role: "user",
      blocks: [
        {
          type: "markdown",
          id: "m1b1",
          text: "Inventory everything on the home lab network.",
        },
      ],
    },
    {
      id: "m2",
      role: "assistant",
      blocks: [
        {
          type: "markdown",
          id: "m2b1",
          text: "Scan finished — **42 devices** exported to `inventory.csv`. Three unknown hosts are flagged for review.",
        },
        {
          type: "activity",
          id: "m2b2",
          activity: {
            summary: "Ran 4 commands · 1 file export · 1m 12s",
            items: [
              { time: "14:20:01", icon: "terminal", label: "nmap -sn 192.168.1.0/24", status: "ok" },
              { time: "14:20:14", icon: "bot", label: "Resolved hostnames via mDNS", status: "ok" },
              { time: "14:20:15", icon: "file-new", label: "Wrote inventory.csv (42 rows)", status: "ok" },
              { time: "14:20:16", icon: "bot", label: "3 unknown hosts — 192.168.1.77, .104, .131", status: "error" },
            ],
          },
        },
      ],
    },
  ],
};

/** Pre-seeded queued messages (composer state mock). */
export const queuedBySession: Record<string, QueuedMessage[]> = {
  "refactor-gateway": [
    { id: "q1", text: "Also add retry logic" },
    { id: "q2", text: "Then run the tests" },
  ],
};

/** Canned streaming reply, used when the user sends a message. */
export const streamScripts: Record<string, StreamScript | undefined> = {
  "refactor-gateway": {
    preamble: "Good call — adding the disconnect guard now.",
    code: guardCode,
  },
};

/* ------------------------------------------------------------------ */
/* Inspector (unchanged from M1)                                       */
/* ------------------------------------------------------------------ */

export type ActivityKind = ActivityItemIcon;

export interface ActivityEntry {
  time: string;
  kind: ActivityKind;
  label: string;
}

export interface Artifact {
  name: string;
  dir: string;
  change: "M" | "A" | "D";
}

export interface InspectorData {
  subagents: Subagent[];
  activity: ActivityEntry[];
  artifacts: Artifact[];
}

export const inspectorData: Record<string, InspectorData> = {
  "refactor-gateway": {
    subagents: [codeReviewer],
    activity: [
      { time: "14:02:11", kind: "terminal", label: "pnpm test gateway" },
      { time: "14:02:34", kind: "file-edit", label: "Edited gateway.ts  +24 −9" },
      { time: "14:02:40", kind: "file-new", label: "Created sse.ts" },
      { time: "14:02:52", kind: "terminal", label: "pnpm tsc --noEmit" },
      { time: "14:03:05", kind: "bot", label: "Spawned code-reviewer" },
    ],
    artifacts: [
      { name: "gateway.ts", dir: "apps/gateway/src", change: "M" },
      { name: "sse.ts", dir: "apps/gateway/src", change: "A" },
      { name: "README.md", dir: "apps/gateway", change: "M" },
    ],
  },
};

export function getSession(id: string): Session | undefined {
  return sessions.find((s) => s.id === id);
}
