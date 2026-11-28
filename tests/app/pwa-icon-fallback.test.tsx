import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";

// The home-screen icon falls back to the initials when the logo cannot be drawn. The renderer is
// replaced by one that, like next/og, only fails while its PNG stream is read (Satori rejects some
// image formats, such as WebP). Made-up values, no real client data.
const { getRequestUser, getBrand, fetchLogoDataUri, ImageResponse, failPicture } = vi.hoisted(() => {
  const failPicture = { on: false };
  const hasImg = (node: unknown): boolean => {
    if (!node || typeof node !== "object") return false;
    const el = node as { type?: unknown; props?: { children?: unknown } };
    if (el.type === "img") return true;
    const kids = el.props?.children;
    return Array.isArray(kids) ? kids.some(hasImg) : hasImg(kids);
  };
  return {
    failPicture,
    getRequestUser: vi.fn(),
    getBrand: vi.fn(),
    fetchLogoDataUri: vi.fn(),
    ImageResponse: vi.fn(function (this: Record<string, unknown>, element: unknown, options: { headers?: Record<string, string> }) {
      const broken = failPicture.on && hasImg(element);
      this.element = element;
      this.options = options;
      this.headers = new Headers(options.headers);
      this.body = new ReadableStream({
        start(controller) {
          if (broken) controller.error(new Error("Unsupported image type: image/webp"));
          else {
            controller.enqueue(new Uint8Array([137, 80, 78, 71]));
            controller.close();
          }
        },
      });
    }),
  };
});
vi.mock("../../src/app/session", () => ({ getRequestUser }));
vi.mock("next/og", () => ({ ImageResponse }));
vi.mock("@/features/brand", async () => {
  const build = await import("../../src/features/brand/api/build-brand");
  const manifest = await import("../../src/features/brand/api/manifest");
  return { EMPTY_BRAND: build.EMPTY_BRAND, parseIconRequest: manifest.parseIconRequest, getBrandService: () => ({ getBrand }), fetchLogoDataUri };
});

import { buildBrand } from "../../src/features/brand/api/build-brand";
import { GET } from "../../src/app/api/pwa-icon/route";

const v = (key: string, value: string) => ({ key, value });
const brand = buildBrand([v("business_name", "Sample Lawn Co"), v("main_color", "#1B5E20"), v("business_logo", "https://assets.example.test/logo.webp")]);
type Rendered = { element: ReactElement<{ children: ReactElement<Record<string, unknown>>; style: { background: string } }>; headers: Headers };
const icon = async () => (await GET(new Request("https://crm.example.test/api/pwa-icon?size=192"))) as unknown as Rendered;

beforeEach(() => {
  vi.clearAllMocks();
  failPicture.on = false;
  getRequestUser.mockResolvedValue({ tenantId: "T1" });
  getBrand.mockResolvedValue(brand);
});

describe("GET /api/pwa-icon fallback", () => {
  it("draws the initials when the renderer cannot draw the logo", async () => {
    failPicture.on = true;
    fetchLogoDataUri.mockResolvedValue("data:image/webp;base64,AAAA");
    const r = await icon();
    const inner = r.element.props.children;
    expect(inner.type).not.toBe("img");
    expect(inner.props.children).toBe("SL");
    expect(r.element.props.style.background).toBe("#1b5e20");
    expect(r.headers.get("cache-control")).toBe("private, no-store");
  });

  it("draws the initials when fetching the logo throws", async () => {
    fetchLogoDataUri.mockRejectedValue(new Error("network"));
    const r = await icon();
    expect(r.element.props.children.type).not.toBe("img");
    expect(r.element.props.children.props.children).toBe("SL");
  });

  it("still draws the logo when it renders", async () => {
    fetchLogoDataUri.mockResolvedValue("data:image/png;base64,AAAA");
    const r = await icon();
    expect(r.element.props.children.type).toBe("img");
  });
});
