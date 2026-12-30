/** The providers are tested in MooD: only what Eugenia adds to them is tested here. */
import { describe, expect, it } from "vitest";
import {
  createProvider,
  DEFAULT_ANTHROPIC_MODEL,
  DEFAULT_MISTRAL_URL,
  DEFAULT_OLLAMA_MODEL,
  DEFAULT_TRANSCRIPTION_MODEL,
  transcribeAudio,
} from "../src/index.ts";

describe("providers", () => {
  it("have a default model, except those that need one", () => {
    const { info } = createProvider({ kind: "anthropic", apiKey: "sk" });
    expect(info).toMatchObject({ model: DEFAULT_ANTHROPIC_MODEL, local: false });
    expect(createProvider({ kind: "ollama" }).info).toMatchObject({
      model: DEFAULT_OLLAMA_MODEL,
      local: true,
    });
    expect(createProvider({ kind: "ollama", model: "mine" }).info.model).toBe("mine");
    expect(() => createProvider({ kind: "openai" })).toThrow(/Missing model name/);
  });
});

describe("transcription of recordings", () => {
  const answering = (text: string): typeof fetch =>
    (async () => Response.json({ text })) as unknown as typeof fetch;
  const config = {
    kind: "openai",
    model: DEFAULT_TRANSCRIPTION_MODEL,
    baseUrl: DEFAULT_MISTRAL_URL,
  } as const;

  it("gives the text in paragraphs of a few sentences", async () => {
    const sentences = Array.from({ length: 30 }, (_, i) => `Sentence ${i} says something long.`);
    const provider = createProvider(config, { fetch: answering(sentences.join(" ")) });
    const text = await transcribeAudio(provider, new Blob(["…"]), { name: "talk.mp3" });
    expect(text.split("\n\n").length).toBeGreaterThan(1);
    expect(text.replaceAll("\n\n", " ")).toBe(sentences.join(" "));
  });

  it("refuses a provider that does not transcribe, and an empty transcription", async () => {
    const claude = createProvider({ kind: "anthropic", apiKey: "sk" });
    await expect(transcribeAudio(claude, new Blob([]))).rejects.toMatchObject({ kind: "config" });
    const provider = createProvider(config, { fetch: answering("  ") });
    await expect(transcribeAudio(provider, new Blob([]))).rejects.toMatchObject({
      kind: "invalid_output",
    });
  });
});
