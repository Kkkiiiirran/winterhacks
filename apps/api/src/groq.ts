import { copyIsValid, type CopySource } from "@blanket-run/core";

const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
export const GROQ_TIMEOUT_MS = 2500;
const DEFAULT_GROQ_MODEL = "qwen/qwen3.8-27b";

export interface CopyResult {
  text: string;
  source: CopySource;
}

function groqKey(): string {
  return (process.env.GROQ_API_KEY || "").trim();
}

export function groqConfigured(): boolean {
  return groqKey().length > 0;
}

async function requestGroq(kind: "alert" | "brief", facts: unknown, fetchImpl: typeof fetch): Promise<string | null> {
  const key = groqKey();
  if (!key) return null;
  const model = process.env.GROQ_MODEL || DEFAULT_GROQ_MODEL;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GROQ_TIMEOUT_MS);
  try {
    const response = await fetchImpl(GROQ_URL, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.3,
        max_completion_tokens: 400,
        ...(model.startsWith("qwen/") ? { reasoning_effort: "none" } : {}),
        ...(model.startsWith("openai/gpt-oss") ? { reasoning_effort: "low", include_reasoning: false } : {}),
        messages: [
          {
            role: "system",
            content:
              kind === "alert"
                ? "You write a short shareable request for donated items for a shelter. Use only the facts provided. Repeat quantities exactly. Do not add numbers that are not in the facts. Keep it under 400 characters. Include the link exactly as given. Return only the message."
                : "You write a short instruction for a volunteer delivering donated items. Use only the facts provided. Repeat quantities, distances, and checkpoint exactly. Do not add numbers that are not in the facts. Do not invent a drop code. Keep it under 400 characters. Return only the instruction.",
          },
          {
            role: "user",
            content: JSON.stringify(facts),
          },
        ],
      }),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const content = body.choices?.[0]?.message?.content;
    return typeof content === "string" ? content.trim() : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function writeCopy(
  kind: "alert" | "brief",
  facts: unknown,
  template: string,
  options: { fetchImpl?: typeof fetch } = {},
): Promise<CopyResult> {
  const generated = await requestGroq(kind, facts, options.fetchImpl || fetch);
  if (generated && copyIsValid(generated, facts)) {
    if (kind === "alert") {
      const link = (facts as { link?: string }).link;
      if (link && !generated.includes(link)) return { text: template, source: "template" };
    }
    return { text: generated, source: "groq" };
  }
  return { text: template, source: "template" };
}
