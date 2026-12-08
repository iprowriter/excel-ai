/**
 * LangChain message content is a string or an array of parts (text, thinking, …). Returns only
 * the user-visible text.
 */
export function normalizeContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((c) => {
        if (typeof c === "string") return c;
        if (c && typeof c === "object" && (c.type === undefined || c.type === "text") && typeof c.text === "string") {
          return c.text;
        }
        return "";
      })
      .join("");
  }
  return "";
}

/** Pulls a JSON string array out of a model reply, tolerating ```json fences and prose. */
export function parseStringArray(text: string, max = 3): string[] {
  const match = text.match(/\[[\s\S]*\]/);
  if (!match) return [];
  try {
    const parsed: unknown = JSON.parse(match[0]);
    return Array.isArray(parsed)
      ? parsed.filter((s): s is string => typeof s === "string" && s.trim() !== "").map((s) => s.trim()).slice(0, max)
      : [];
  } catch {
    return [];
  }
}

/** Parses the first JSON object in a model reply (inside ``` fences or not). Throws on failure. */
export function extractJsonObject(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced ? fenced[1] : text;
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start === -1 || end <= start) throw new Error("No JSON object found in the reply.");
  return JSON.parse(body.slice(start, end + 1));
}
