import { afterEach, describe, expect, it, vi } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";

vi.mock("../../server/ssrfGuard", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../server/ssrfGuard")>();
  return {
    ...actual,
    safeFetchImage: vi.fn(async () => ({
      buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      contentType: "image/png",
      finalUrl: "https://cdn.example/image.png?signature=sensitive-internal-value",
    })),
  };
});

import { createApp } from "../../server/app";
import { resetRateLimitersForTests } from "../../server/rateLimiter";

afterEach(() => {
  vi.unstubAllEnvs();
  resetRateLimitersForTests();
});

describe("SEC-06 image download response disclosure", () => {
  it("does not expose the final resolved URL while preserving the image response", async () => {
    vi.stubEnv("AI_ENDPOINT_TOKEN", "");
    resetRateLimitersForTests();
    const app = createApp({ isProduction: false });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;

    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/download-image`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ imageUrl: "https://cdn.example/image.png" }),
      });

      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("image/png");
      expect(response.headers.get("x-final-url")).toBeNull();
      expect(Array.from(new Uint8Array(await response.arrayBuffer()))).toEqual([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      ]);
    } finally {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    }
  });
});
