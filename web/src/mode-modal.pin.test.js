// The vendored Real-or-mock modal (src/mode-modal) stays byte for byte what mode-modal.sha256 pins. To update: copy shared/mode-modal from
// AI-DEMO-Standalone main again (ModeModal.jsx, mode-modal.css, mode-modal.sha256); never edit the copy here.
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "mode-modal");

describe("vendored mode-modal", () => {
  it("matches mode-modal.sha256 byte for byte; canonical tests and docs may travel beside it", () => {
    const pins = fs.readFileSync(path.join(dir, "mode-modal.sha256"), "utf8").split("\n").filter((l) => /^[0-9a-f]{64}\s/.test(l)).map((l) => l.split(/\s+/));
    expect(pins.map(([, f]) => f).sort()).toEqual(["ModeModal.jsx", "mode-modal.css"]);
    for (const [h, f] of pins) expect(createHash("sha256").update(fs.readFileSync(path.join(dir, f))).digest("hex"), f).toBe(h);
    // Shared tests and rollout docs are allowed, but every extra runtime/style file must be pinned.
    const extras = fs.readdirSync(dir).filter((name) => !["ModeModal.test.jsx", "README.md", "ROLLOUT.md", "mode-modal.sha256", ...pins.map(([, file]) => file)].includes(name));
    expect(extras).toEqual([]);
  });
});
