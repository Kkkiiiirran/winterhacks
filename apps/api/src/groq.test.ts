import { afterEach, describe, expect, it, vi } from "vitest";
import { alertTemplate, type AlertFacts } from "@blanket-run/core";
import { writeCopy } from "./groq";

const facts: AlertFacts = {
  needId: "need-shelter-a-blanket",
  shelterName: "Shelter A",
  area: "South Delhi",
  itemType: "blanket",
  itemName: "blanket",
  outstanding: 12,
  color: "red",
  urgent: true,
  uncoveredHours: 1,
  nearestPointName: "Lajpat Nagar",
  nearestDistanceKm: 4.3,
  nearestAvailable: 20,
  gapQty: 0,
  link: "https://example.com/needs/need-shelter-a-blanket",
};

function response(content: string, ok = true) {
  return {
    ok,
    json: async () => ({ choices: [{ message: { content } }] }),
  } as Response;
}

afterEach(() => {
  delete process.env.GROQ_API_KEY;
  delete process.env.GROQ_MODEL;
});

describe("Groq copy", () => {
  it("uses the template when no key is configured", async () => {
    const fetchImpl = vi.fn();
    const result = await writeCopy("alert", facts, alertTemplate(facts), { fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(result).toEqual({ text: alertTemplate(facts), source: "template" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("uses valid Groq text from the Groq API", async () => {
    process.env.GROQ_API_KEY = "test-key";
    const text = `Shelter A needs 12 blankets. Share: ${facts.link}`;
    const fetchImpl = vi.fn(async () => response(text));
    const result = await writeCopy("alert", facts, alertTemplate(facts), { fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(result).toEqual({ text, source: "groq" });
    expect(fetchImpl).toHaveBeenCalledOnce();
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.groq.com/openai/v1/chat/completions");
    expect(JSON.parse(String(init.body)).model).toBe("qwen/qwen3.8-27b");
  });

  it("falls back when Groq adds a number that is not in the facts", async () => {
    process.env.GROQ_API_KEY = "test-key";
    const fetchImpl = vi.fn(async () => response(`Shelter A needs 99 blankets. ${facts.link}`));
    const result = await writeCopy("alert", facts, alertTemplate(facts), { fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(result.source).toBe("template");
    expect(result.text).toBe(alertTemplate(facts));
  });

  it("falls back when Groq returns an error", async () => {
    process.env.GROQ_API_KEY = "test-key";
    const fetchImpl = vi.fn(async () => response("", false));
    const result = await writeCopy("alert", facts, alertTemplate(facts), { fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(result.source).toBe("template");
  });

  it("falls back when the Groq request times out", async () => {
    process.env.GROQ_API_KEY = "test-key";
    const fetchImpl = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );
    const started = Date.now();
    const result = await writeCopy("alert", facts, alertTemplate(facts), { fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(result.source).toBe("template");
    expect(Date.now() - started).toBeLessThan(3000);
  }, 10000);
});
