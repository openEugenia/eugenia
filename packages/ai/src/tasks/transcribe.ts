/**
 * Transcription of a recording (§8.1): an audio reference becomes its text, as said — plain text,
 * cut into paragraphs to be read, then indexed like any other reference.
 */
import { AIError } from "../errors.ts";
import type { AIProvider, TranscribeOptions } from "../types.ts";

export function canTranscribe(provider: AIProvider): boolean {
  return typeof provider.transcribe === "function";
}

/** The text of a recording, in paragraphs (see `transcriptParagraphs`). */
export async function transcribeAudio(
  provider: AIProvider,
  audio: Blob,
  options: TranscribeOptions = {},
): Promise<string> {
  const transcribe = provider.transcribe?.bind(provider);
  if (!transcribe) {
    throw new AIError(
      "config",
      `${provider.info.label} does not transcribe recordings: choose Mistral (Voxtral) or another OpenAI-compatible provider for the transcription.`,
    );
  }
  const text = await transcribe(audio, options);
  if (!text) throw new AIError("invalid_output", "Nothing was understood in this recording.");
  return transcriptParagraphs(text);
}

/**
 * A transcription cut into paragraphs of a few sentences (about `size` characters), its own line
 * breaks kept: a long recording comes back as one block of text.
 */
export function transcriptParagraphs(text: string, size = 600): string {
  const out: string[] = [];
  for (const block of text.split(/\n\s*\n/)) {
    const sentences = block
      .replace(/\s+/g, " ")
      .trim()
      .split(/(?<=[.!?…])\s+(?=\S)/);
    let paragraph = "";
    for (const sentence of sentences) {
      if (!sentence) continue;
      if (paragraph && paragraph.length + sentence.length + 1 > size) {
        out.push(paragraph);
        paragraph = sentence;
      } else {
        paragraph = paragraph ? `${paragraph} ${sentence}` : sentence;
      }
    }
    if (paragraph) out.push(paragraph);
  }
  return out.join("\n\n");
}
