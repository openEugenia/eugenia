/**
 * Transcription of a recording (§8.1): an audio reference becomes its text, as said — plain text,
 * cut into paragraphs to be read, then indexed like any other reference.
 */
import { paragraphs } from "@openeugenia/mood/text";
import { AIError } from "../providers.ts";
import type { AIProvider, TranscribeOptions } from "../providers.ts";

/** The text of a recording, in paragraphs. */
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
  return paragraphs(text);
}
