// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("next/navigation", () => ({
  usePathname: () => "/pipeline",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

import { AppShell, buildBusiness } from "@/features/app-shell";

// Agency sessions (auth, 2026-11-28) always come in through HighLevel: "Open on my phone or laptop"
// (link and code) is not offered to them; everyone else keeps it.
const business = buildBusiness({ name: "Sample Roofing", owner: "Pat Lee" });

describe("Open on my phone or laptop", () => {
  it("is offered by default", () => {
    render(<AppShell business={business} searchRows={[]}><p>page</p></AppShell>);
    expect(screen.getAllByRole("button", { name: /Open on my phone or laptop/ }).length).toBeGreaterThan(0);
  });

  it("is not shown for an agency session, nor its link and code sheet", () => {
    const { container } = render(<AppShell business={business} searchRows={[]} canPairDevice={false}><p>page</p></AppShell>);
    expect(screen.queryAllByRole("button", { name: /Open on my phone or laptop/ })).toHaveLength(0);
    expect(container.querySelector("#fd-dl-h")).toBeNull();
  });
});
