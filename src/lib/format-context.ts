/**
 * Token-count formatting shared by the composer surfaces (status card, model
 * picker). Gateway values are raw token counts; 0 means "unknown".
 */
export function formatContextLength(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "tidak diketahui";
  if (tokens >= 1_048_576) {
    const millions = tokens / 1_048_576;
    return `${Number.isInteger(millions) ? millions : millions.toFixed(1)}M tokens`;
  }
  if (tokens >= 1024) {
    const thousands = Math.round(tokens / 1024);
    return `${thousands}K tokens`;
  }
  return `${tokens} tokens`;
}
