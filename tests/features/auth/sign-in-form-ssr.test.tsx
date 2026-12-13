import { describe, expect, it, vi } from "vitest";
import { renderToString } from "react-dom/server";
import { SignInForm } from "../../../src/features/auth/components/SignInForm";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }) }));

// The server has no window: /sign-in renders as a browser tab (not the installed app) and does not throw.
describe("SignInForm on the server", () => {
  it("renders with installed = false", () => {
    expect(typeof window).toBe("undefined");
    const html = renderToString(<SignInForm highLevel={{ href: "https://app.example-hl.test/", direct: false }} />);
    expect(html).toContain("Sign in with a code");
    expect(html).not.toContain("In the installed app");
  });
});
