import { expect, it } from "vitest";
import { run } from "../src/process.ts";

it("runs a command that ends without reading what it is given", async () => {
  const input = "x".repeat(4_000_000);
  await expect(run(process.execPath, ["-e", ""], { input })).resolves.toMatchObject({ code: 0 });
});
