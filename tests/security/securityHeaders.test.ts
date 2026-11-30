import express from "express";
import { describe, it, expect, afterAll } from "vitest";
import type { Server } from "http";
import { createSecurityMiddleware } from "../../server/securityHeaders.js";

describe("createSecurityMiddleware", () => {
  function startTestServer(isProduction: boolean): Promise<{ server: Server; baseUrl: string }> {
    return new Promise((resolve) => {
      const app = express();
      app.use(createSecurityMiddleware(isProduction));
      app.get("/api/health", (_req, res) => res.json({ status: "ok" }));
      const server = app.listen(0, "127.0.0.1", () => {
        const address = server.address();
        const port = typeof address === "object" && address ? address.port : 0;
        resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
      });
    });
  }

  async function getHeaders(baseUrl: string): Promise<Headers> {
    const res = await fetch(`${baseUrl}/api/health`);
    return res.headers;
  }

  const servers: Server[] = [];

  async function withServer(isProduction: boolean): Promise<string> {
    const { server, baseUrl } = await startTestServer(isProduction);
    servers.push(server);
    return baseUrl;
  }

  afterAll(async () => {
    await Promise.all(
      servers.map(
        (s) => new Promise<void>((resolve) => s.close(() => resolve()))
      )
    );
  });

  it("sets X-Content-Type-Options to nosniff", async () => {
    const baseUrl = await withServer(true);
    const headers = await getHeaders(baseUrl);
    expect(headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("adds clickjacking protection via X-Frame-Options", async () => {
    const baseUrl = await withServer(true);
    const headers = await getHeaders(baseUrl);
    expect(headers.get("x-frame-options")).toBe("SAMEORIGIN");
  });

  it("adds clickjacking protection via CSP frame-ancestors in production", async () => {
    const baseUrl = await withServer(true);
    const headers = await getHeaders(baseUrl);
    const csp = headers.get("content-security-policy") || "";
    expect(csp).toContain("frame-ancestors 'none'");
  });

  it("supports custom frame-ancestors when CSP_FRAME_ANCESTORS is set", async () => {
    const orig = process.env.CSP_FRAME_ANCESTORS;
    try {
      process.env.CSP_FRAME_ANCESTORS = "'self' https://ai.studio";
      const baseUrl = await withServer(true);
      const headers = await getHeaders(baseUrl);
      const csp = headers.get("content-security-policy") || "";
      expect(csp).toContain("frame-ancestors 'self' https://ai.studio");
      expect(headers.get("x-frame-options")).toBeNull();
    } finally {
      if (orig !== undefined) {
        process.env.CSP_FRAME_ANCESTORS = orig;
      } else {
        delete process.env.CSP_FRAME_ANCESTORS;
      }
    }
  });

  it("sets a restrictive Referrer-Policy", async () => {
    const baseUrl = await withServer(true);
    const headers = await getHeaders(baseUrl);
    expect(headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
  });

  it("emits a Content Security Policy in production", async () => {
    const baseUrl = await withServer(true);
    const headers = await getHeaders(baseUrl);
    const csp = headers.get("content-security-policy") || "";
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("media-src 'self' blob:");
    // SEC-02: production scripts are external-only. Inline STYLE remains allowed
    // separately for theming and dynamic UI styling.
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toContain("script-src 'self' 'unsafe-inline'");
    expect(csp).toContain("style-src 'self' 'unsafe-inline'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).not.toContain("media-src *");
  });

  it("does not emit a restrictive Content Security Policy in development", async () => {
    const baseUrl = await withServer(false);
    const headers = await getHeaders(baseUrl);
    // The Vite dev server relies on inline scripts/HMR, so no document CSP.
    expect(headers.get("content-security-policy")).toBeNull();
  });
});
