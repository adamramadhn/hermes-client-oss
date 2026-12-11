/**
 * Shared accept-list for composer attachments. The hidden <input type=file>
 * and the drag-and-drop zone use the SAME list so both paths validate alike.
 */
export const ATTACHMENT_ACCEPT = "image/png,image/jpeg,image/gif,image/webp";

const EXTENSION_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};

/** MIME of a file; falls back to the extension when the OS left `type` empty. */
function mimeOf(file: Pick<File, "name" | "type">): string {
  if (file.type) return file.type.toLowerCase();
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  return EXTENSION_MIME[ext] ?? "";
}

/** Split dropped files into those matching an `accept` string and the rest. */
export function splitAcceptedFiles<T extends Pick<File, "name" | "type">>(
  files: readonly T[],
  accept: string = ATTACHMENT_ACCEPT
): { accepted: T[]; rejected: T[] } {
  const rules = accept
    .split(",")
    .map((rule) => rule.trim().toLowerCase())
    .filter(Boolean);
  const matches = (file: T) => {
    const mime = mimeOf(file);
    const name = file.name.toLowerCase();
    return rules.some((rule) => {
      if (rule.startsWith(".")) return name.endsWith(rule);
      if (rule.endsWith("/*")) return mime.startsWith(rule.slice(0, -1));
      return mime === rule;
    });
  };
  const accepted: T[] = [];
  const rejected: T[] = [];
  for (const file of files) (matches(file) ? accepted : rejected).push(file);
  return { accepted, rejected };
}

/** True when a drag carries files from the OS (not text/links/in-page nodes). */
export function dragHasFiles(types: readonly string[] | DOMStringList | null | undefined): boolean {
  if (!types) return false;
  return Array.from(types as ArrayLike<string>).includes("Files");
}
