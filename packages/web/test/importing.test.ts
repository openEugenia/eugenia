import { describe, expect, it } from "vitest";
import { importKind, titleFromFileName } from "../src/lib/importing.ts";

describe("files added to the library", () => {
  it("knows a recording, a PDF and a text by their type or their extension", () => {
    expect(importKind({ name: "talk.mp3", type: "audio/mpeg" })).toBe("audio");
    expect(importKind({ name: "memo.m4a", type: "" })).toBe("audio");
    expect(importKind({ name: "Interview.WAV", type: "" })).toBe("audio");
    expect(importKind({ name: "paper.pdf", type: "application/pdf" })).toBe("pdf");
    expect(importKind({ name: "notes.md", type: "" })).toBe("text");
    expect(importKind({ name: "notes.txt", type: "text/plain" })).toBe("text");
    expect(importKind({ name: "photo.jpg", type: "image/jpeg" })).toBeNull();
  });

  it("titles a reference after its file name", () => {
    expect(titleFromFileName("Interview_with_Ada.m4a")).toBe("Interview with Ada");
    expect(titleFromFileName("folder/The lecture.mp3")).toBe("The lecture");
    expect(titleFromFileName(".mp3")).toBe(".mp3");
  });
});
