// The vendored diagram kit (src/diagram-kit) must stay byte for byte what diagram-kit.sha256 pins; its source commit is recorded in
// docs/FINAL-UI-CONVERSION.md. To update: copy shared/diagram-kit from AI-DEMO-Standalone main again, then re-pin.
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "diagram-kit");

describe("vendored diagram-kit", () => {
  it("matches diagram-kit.sha256, which names the AI-DEMO-Standalone commit", () => {
    const text = fs.readFileSync(path.join(dir, "diagram-kit.sha256"), "utf8");
    // The canonical pin is copied unchanged; docs/FINAL-UI-CONVERSION.md records its source commit.
    expect(text.split("\n")[0]).toMatch(/^# sha256 of the files apps copy unchanged into web\/src\/diagram-kit\//);
    const pins = text.split("\n").filter((l) => l && !l.startsWith("#")).map((l) => l.split(/\s+/));
    expect(pins.map(([, f]) => f).sort()).toEqual(["DiagramKit.jsx", "DiagramKit.test.jsx", "diagram-kit.css", "diagramKit.js", "diagramKit.test.js"]);
    for (const [h, f] of pins) expect(createHash("sha256").update(fs.readFileSync(path.join(dir, f))).digest("hex"), f).toBe(h);
    expect(fs.readdirSync(dir).sort()).toEqual(["DiagramKit.jsx", "DiagramKit.test.jsx", "README.md", "animation", "controls", "diagram-kit.css", "diagram-kit.sha256", "diagramKit.js", "diagramKit.test.js"]);
  });
  for (const folder of ["animation", "controls"]) {
    it(`the vendored ${folder} folder matches its own pin`, () => {
      const sub = path.join(dir, folder);
      const pinFile = fs.readdirSync(sub).find((name) => name.endsWith(".sha256"));
      const pins = fs.readFileSync(path.join(sub, pinFile), "utf8").split("\n").filter((line) => /^[0-9a-f]{64}\s/.test(line)).map((line) => line.split(/\s+/));
      expect(pins.length).toBeGreaterThan(0);
      for (const [hash, file] of pins) expect(createHash("sha256").update(fs.readFileSync(path.join(sub, file))).digest("hex"), file).toBe(hash);
      // README files explain how to re-vendor; runtime and test files must be pinned.
      const actual = fs.readdirSync(sub).filter((name) => name !== "README.md");
      expect(actual.sort()).toEqual([...pins.map(([, file]) => file), pinFile].sort());
    });
  }
});
