import { describe, expect, it } from "vitest";

import {
  SLASH_COMMANDS,
  filterSlashCommands,
  parseSlashInput,
} from "@/components/chat/slash-palette";

describe("parseSlashInput", () => {
  it("is inactive for plain text, even with a slash later", () => {
    expect(parseSlashInput("halo /model").active).toBe(false);
    expect(parseSlashInput("").active).toBe(false);
    expect(parseSlashInput(" /model").active).toBe(false);
  });

  it("activates only when the text begins with /", () => {
    expect(parseSlashInput("/")).toEqual({ active: true, query: "", arg: null });
    expect(parseSlashInput("/mo")).toEqual({ active: true, query: "mo", arg: null });
  });

  it("splits the command word from the argument at the first space", () => {
    expect(parseSlashInput("/new halo dunia")).toEqual({
      active: true,
      query: "new",
      arg: "halo dunia",
    });
    expect(parseSlashInput("/new ")).toEqual({ active: true, query: "new", arg: "" });
  });
});

describe("filterSlashCommands", () => {
  it("lists every command on an empty query", () => {
    expect(filterSlashCommands("")).toEqual(SLASH_COMMANDS);
    expect(SLASH_COMMANDS.map((command) => command.id)).toEqual([
      "help",
      "model",
      "new",
      "status",
    ]);
  });

  it("prefix-matches case-insensitively on the command word", () => {
    expect(filterSlashCommands("MO").map((command) => command.id)).toEqual(["model"]);
    expect(filterSlashCommands("n").map((command) => command.id)).toEqual(["new"]);
    expect(filterSlashCommands("st").map((command) => command.id)).toEqual(["status"]);
  });

  it("returns nothing for an unknown command word", () => {
    expect(filterSlashCommands("xyz")).toEqual([]);
  });
});
