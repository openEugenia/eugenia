import { describe, expect, it } from "vitest";
import { audioLimits, downmix, encodeWav, needsParts, partRanges } from "../src/lib/audio.ts";

describe("recordings cut into parts for their transcription", () => {
  it("cuts beyond what the model takes at once: Mistral, 500 MB and 60 minutes", () => {
    const mistral = audioLimits("Mistral");
    expect(needsParts(100 * 1024 * 1024, 30 * 60, mistral)).toBe(false);
    expect(needsParts(100 * 1024 * 1024, 2 * 3600, mistral)).toBe(true);
    expect(needsParts(600 * 1024 * 1024, null, mistral)).toBe(true);
    expect(needsParts(10 * 1024 * 1024, null, mistral)).toBe(false);
    // Other servers often take 25 MB.
    expect(needsParts(30 * 1024 * 1024, 10 * 60, audioLimits("Compatible OpenAI"))).toBe(true);
  });

  it("cuts a recording into parts of ten minutes, the last one shorter", () => {
    const rate = 16_000;
    expect(partRanges(rate * 1500, rate)).toEqual([
      [0, rate * 600],
      [rate * 600, rate * 1200],
      [rate * 1200, rate * 1500],
    ]);
    expect(partRanges(10, rate)).toEqual([[0, 10]]);
    expect(partRanges(0, rate)).toEqual([]);
  });

  it("hears one channel, the average of the others", () => {
    const left = Float32Array.from([1, 0.5, -1]);
    const right = Float32Array.from([0, 0.5, 1, 1]);
    expect([...downmix([left, right])]).toEqual([0.5, 0.5, 0]);
    expect(downmix([left])).toBe(left);
  });

  it("writes each part as a WAV file, 16 bits mono", async () => {
    const wav = encodeWav(Float32Array.from([0, 1, -1, 2]), 16_000);
    expect(wav.type).toBe("audio/wav");
    const view = new DataView(await wav.arrayBuffer());
    const text = (at: number, n: number) =>
      String.fromCharCode(...Array.from({ length: n }, (_, i) => view.getUint8(at + i)));
    expect(text(0, 4)).toBe("RIFF");
    expect(text(8, 4)).toBe("WAVE");
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(view.getUint32(40, true)).toBe(8);
    // Clipped to [-1, 1].
    expect([0, 1, 2, 3].map((i) => view.getInt16(44 + i * 2, true))).toEqual([
      0, 32767, -32768, 32767,
    ]);
  });
});
