/**
 * Recordings in the browser, for their transcription (§8.1): their duration, and, beyond what the
 * transcription model takes at once, the recording cut into parts — decoded, resampled to 16 kHz
 * mono (what speech models hear), each part a WAV file of a few minutes.
 */

/** Sample rate of the parts: what speech recognition needs. */
export const PART_SAMPLE_RATE = 16_000;

/** Length of each part, in seconds: 10 minutes, about 19 MB in WAV at 16 kHz mono. */
export const PART_SECONDS = 600;

/** What a transcription model takes at once. */
export interface AudioLimits {
  bytes: number;
  seconds: number;
}

/**
 * Mistral takes up to 500 MB and 60 minutes per file (docs.mistral.ai, known limitations); other
 * OpenAI-compatible servers often 25 MB. A margin is kept.
 */
export function audioLimits(providerLabel: string): AudioLimits {
  return providerLabel === "Mistral"
    ? { bytes: 450 * 1024 * 1024, seconds: 55 * 60 }
    : { bytes: 24 * 1024 * 1024, seconds: 55 * 60 };
}

/** Whether a recording must be cut into parts to be transcribed. */
export function needsParts(size: number, duration: number | null, limits: AudioLimits): boolean {
  return size > limits.bytes || (duration !== null && duration > limits.seconds);
}

/** The duration of a recording in seconds, read from its header (null: unknown). */
export function audioDuration(file: Blob): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const audio = new Audio();
    const done = (value: number | null): void => {
      URL.revokeObjectURL(url);
      resolve(value);
    };
    audio.preload = "metadata";
    audio.onloadedmetadata = () =>
      done(Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : null);
    audio.onerror = () => done(null);
    audio.src = url;
  });
}

/** One channel from several: their average. */
export function downmix(channels: readonly Float32Array[]): Float32Array {
  if (channels.length === 1) return channels[0]!;
  const length = Math.min(...channels.map((c) => c.length));
  const out = new Float32Array(length);
  for (const channel of channels) {
    for (let i = 0; i < length; i++) out[i]! += channel[i]! / channels.length;
  }
  return out;
}

/** The ranges of samples of the parts of a recording of this length. */
export function partRanges(
  length: number,
  rate: number,
  seconds: number = PART_SECONDS,
): [number, number][] {
  const size = Math.max(1, Math.round(rate * seconds));
  const ranges: [number, number][] = [];
  for (let start = 0; start < length; start += size) {
    ranges.push([start, Math.min(length, start + size)]);
  }
  return ranges;
}

/** A WAV file (PCM, 16 bits, mono) of these samples. */
export function encodeWav(samples: Float32Array, rate: number): Blob {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const text = (offset: number, value: string): void =>
    [...value].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  text(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!));
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buffer], { type: "audio/wav" });
}

/**
 * A recording cut into parts of `seconds` (WAV, 16 kHz mono), in order. It is decoded whole: a
 * recording of several hours takes some memory.
 */
export async function splitAudio(file: Blob, seconds: number = PART_SECONDS): Promise<Blob[]> {
  // An offline context decodes at its own sample rate: the recording resampled at once.
  const context = new OfflineAudioContext(1, 1, PART_SAMPLE_RATE);
  let decoded: AudioBuffer;
  try {
    decoded = await context.decodeAudioData(await file.arrayBuffer());
  } catch (error) {
    throw new Error(
      `This recording cannot be read by the browser to cut it into parts (${
        error instanceof Error ? error.message : String(error)
      }).`,
    );
  }
  const channels = Array.from({ length: decoded.numberOfChannels }, (_, i) =>
    decoded.getChannelData(i),
  );
  const mono = downmix(channels);
  return partRanges(mono.length, decoded.sampleRate, seconds).map(([start, end]) =>
    encodeWav(mono.subarray(start, end), decoded.sampleRate),
  );
}
