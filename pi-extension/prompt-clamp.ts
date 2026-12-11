export const PROMPT_COMMAND_LINES = 6;
export const PROMPT_WHY_LINES = 3;
export const PROMPT_LINE_CHARS = 160;

export function clampForPrompt(text: string, maxLines: number, maxLineChars: number): string {
  const lines = String(text).split("\n");
  const kept = lines
    .slice(0, maxLines)
    .map((line) => (line.length > maxLineChars ? `${line.slice(0, maxLineChars - 1)}…` : line));
  const hiddenLines = lines.length - kept.length;
  if (hiddenLines > 0) kept.push(`… ${hiddenLines} more line${hiddenLines === 1 ? "" : "s"} hidden (${text.length} chars total)`);
  return kept.join("\n");
}
