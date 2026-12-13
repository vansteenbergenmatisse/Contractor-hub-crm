import { describe, expect, it } from "vitest";
import { buildManifest, EMPTY_BRAND } from "@/features/brand";

// The installed app turns with the device: the CRM has landscape layouts, so no orientation lock.
describe("buildManifest orientation", () => {
  it("does not lock the installed app to portrait", () => {
    expect("orientation" in buildManifest(EMPTY_BRAND)).toBe(false);
  });
});
