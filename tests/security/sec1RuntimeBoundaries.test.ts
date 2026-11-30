import { afterEach, describe, expect, it, vi } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "../../server/app";
import { resetRateLimitersForTests } from "../../server/rateLimiter";
import {
  isRequestHostAllowed,
  parseHostHeader,
  resolveRuntimeMode,
  resolveRuntimeSecurityConfig,
  resolveTrustProxySetting,
} from "../../server/runtimeSecurity";

interface HttpResult {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

function request(
  port: number,
  options: {
    method?: string;
    path: string;
    headers?: Record<string, string>;
    body?: string;
  }
): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        method: options.method || "GET",
        path: options.path,
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
        res.on("end", () =>
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          })
        );
      }
    );
    req.on("error", reject);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

async function withApp(
  env: Record<string, string>,
  run: (port: number) => Promise<void>
): Promise<void> {
  for (const [key, value] of Object.entries(env)) {
    vi.stubEnv(key, value);
  }
  resetRateLimitersForTests();
  const app = createApp({ isProduction: false });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await run((server.address() as AddressInfo).port);
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
}

const RUNTIME_ENV_KEYS = [
  "TKC_RUNTIME_MODE",
  "TKC_DESKTOP_SESSION_TOKEN",
  "HOST",
  "K_SERVICE",
  "K_REVISION",
  "K_CONFIGURATION",
  "AI_ENDPOINT_TOKEN",
  "TKC_ALLOWED_HOSTS",
  "APP_URL",
] as const;

function stubRuntimeEnv(env: Record<string, string>): void {
  vi.unstubAllEnvs();
  for (const key of RUNTIME_ENV_KEYS) {
    vi.stubEnv(key, env[key] ?? "");
  }
}

afterEach(() => {
  vi.unstubAllEnvs();
  resetRateLimitersForTests();
});

describe("SEC-01 runtime classification", () => {
  it("resolves normal native, local and public configurations", () => {
    expect(resolveRuntimeMode({ TKC_DESKTOP_SESSION_TOKEN: "token" })).toBe("native-desktop");
    expect(resolveRuntimeMode({ TKC_DESKTOP_SESSION_TOKEN: "token", HOST: "127.0.0.1" })).toBe(
      "native-desktop"
    );
    expect(resolveRuntimeMode({ HOST: "127.0.0.1" })).toBe("local-browser");
    expect(resolveRuntimeMode({})).toBe("local-browser");
    expect(resolveRuntimeMode({ TKC_RUNTIME_MODE: "local" })).toBe("local-browser");
    expect(resolveRuntimeMode({ HOST: "0.0.0.0" })).toBe("public");
    expect(resolveRuntimeMode({ HOST: "192.168.1.20" })).toBe("public");
    expect(resolveRuntimeMode({ K_SERVICE: "svc" })).toBe("public");
    expect(resolveRuntimeMode({ TKC_RUNTIME_MODE: "public" })).toBe("public");
    expect(
      resolveRuntimeMode({ TKC_RUNTIME_MODE: "public", AI_ENDPOINT_TOKEN: "synthetic-token" })
    ).toBe("public");
  });

  it("rejects explicit public mode with a loopback bind and desktop token", () => {
    const env = {
      TKC_RUNTIME_MODE: "public",
      HOST: "127.0.0.1",
      TKC_DESKTOP_SESSION_TOKEN: "synthetic-desktop",
    };
    expect(() => resolveRuntimeMode(env)).toThrow(/Contradictory runtime configuration/);
    expect(() => resolveRuntimeMode(env)).toThrow(/TKC_DESKTOP_SESSION_TOKEN/);
  });

  it("rejects explicit public mode with an unset bind and desktop token", () => {
    const env = {
      TKC_RUNTIME_MODE: "public",
      TKC_DESKTOP_SESSION_TOKEN: "synthetic-desktop",
    };
    expect(() => resolveRuntimeMode(env)).toThrow(/Contradictory runtime configuration/);
  });

  it("rejects a Cloud Run marker combined with a desktop token", () => {
    const env = {
      K_SERVICE: "hosted-service",
      HOST: "127.0.0.1",
      TKC_DESKTOP_SESSION_TOKEN: "synthetic-desktop",
    };
    expect(() => resolveRuntimeMode(env)).toThrow(/Contradictory runtime configuration/);
    expect(() => resolveRuntimeMode(env)).toThrow(/hosted markers/i);
  });

  it("rejects explicit local mode with a non-loopback bind", () => {
    const env = { TKC_RUNTIME_MODE: "local", HOST: "0.0.0.0" };
    expect(() => resolveRuntimeMode(env)).toThrow(/Contradictory runtime configuration/);
    expect(() => resolveRuntimeMode(env)).toThrow(/non-loopback|not loopback/i);
  });

  it("rejects an invalid explicit runtime mode even with a desktop token", () => {
    const env = {
      TKC_RUNTIME_MODE: "wide-open",
      HOST: "127.0.0.1",
      TKC_DESKTOP_SESSION_TOKEN: "synthetic-desktop",
    };
    expect(() => resolveRuntimeMode(env)).toThrow(/Invalid TKC_RUNTIME_MODE/);
  });

  it("keeps native host allowlisting loopback-only and adds configured public hosts", () => {
    const native = resolveRuntimeSecurityConfig({
      TKC_DESKTOP_SESSION_TOKEN: "token",
      TKC_ALLOWED_HOSTS: "evil.example",
      APP_URL: "https://evil.example",
    });
    expect(native.mode).toBe("native-desktop");
    expect(native.allowedHostnames.has("127.0.0.1")).toBe(true);
    expect(native.allowedHostnames.has("evil.example")).toBe(false);

    const publicConfig = resolveRuntimeSecurityConfig({
      K_SERVICE: "svc",
      TKC_ALLOWED_HOSTS: "kitchen.example, app.example:8443",
      APP_URL: "https://recipes.example",
    });
    expect(publicConfig.publicExposure).toBe(true);
    expect(publicConfig.allowedHostnames.has("kitchen.example")).toBe(true);
    expect(publicConfig.allowedHostnames.has("app.example")).toBe(true);
    expect(publicConfig.allowedHostnames.has("recipes.example")).toBe(true);
  });

  it("parses Host headers without accepting ambiguous shapes", () => {
    expect(parseHostHeader("127.0.0.1:3000")).toBe("127.0.0.1");
    expect(parseHostHeader("localhost:3000")).toBe("localhost");
    expect(parseHostHeader("[::1]:3000")).toBe("::1");
    expect(parseHostHeader("evil.example")).toBe("evil.example");
    expect(parseHostHeader("evil@127.0.0.1:3000")).toBeNull();
    expect(parseHostHeader("127.0.0.1:3000/path")).toBeNull();
    expect(parseHostHeader("bad host")).toBeNull();

    const localConfig = resolveRuntimeSecurityConfig({ HOST: "127.0.0.1" });
    expect(isRequestHostAllowed(localConfig, "127.0.0.1.evil.example")).toBe(false);
    expect(isRequestHostAllowed(localConfig, "127.0.0.1:3000")).toBe(true);
  });
});

describe("SEC-01 runtime authority rejection", () => {
  it("rejects explicit public + loopback + desktop token before serving HTTP", () => {
    stubRuntimeEnv({
      TKC_RUNTIME_MODE: "public",
      HOST: "127.0.0.1",
      TKC_DESKTOP_SESSION_TOKEN: "synthetic-desktop",
    });
    expect(() => resolveRuntimeSecurityConfig(process.env)).toThrow(
      /Contradictory runtime configuration/
    );
    expect(() => createApp({ isProduction: false })).toThrow(
      /Contradictory runtime configuration/
    );
  });

  it("rejects explicit public + unset bind + desktop token before serving HTTP", () => {
    stubRuntimeEnv({
      TKC_RUNTIME_MODE: "public",
      TKC_DESKTOP_SESSION_TOKEN: "synthetic-desktop",
    });
    expect(() => createApp({ isProduction: false })).toThrow(
      /Contradictory runtime configuration/
    );
  });

  it("rejects Cloud Run markers + desktop token before serving HTTP", () => {
    stubRuntimeEnv({
      K_SERVICE: "hosted-service",
      HOST: "127.0.0.1",
      TKC_DESKTOP_SESSION_TOKEN: "synthetic-desktop",
    });
    expect(() => createApp({ isProduction: false })).toThrow(
      /Contradictory runtime configuration/
    );
  });

  it("rejects explicit local mode + non-loopback bind before serving HTTP", () => {
    stubRuntimeEnv({ TKC_RUNTIME_MODE: "local", HOST: "0.0.0.0" });
    expect(() => createApp({ isProduction: false })).toThrow(
      /Contradictory runtime configuration/
    );
  });

  it("rejects invalid explicit mode + desktop token before serving HTTP", () => {
    stubRuntimeEnv({
      TKC_RUNTIME_MODE: "wide-open",
      HOST: "127.0.0.1",
      TKC_DESKTOP_SESSION_TOKEN: "synthetic-desktop",
    });
    expect(() => createApp({ isProduction: false })).toThrow(/Invalid TKC_RUNTIME_MODE/);
  });
});

describe("SEC-01 API Host/Origin/CSRF boundary", () => {
  it("accepts loopback hosts and rejects a forged Host on ordinary API routes", async () => {
    await withApp({ AI_ENDPOINT_TOKEN: "" }, async (port) => {
      const allowed = await request(port, { path: "/api/voice/status" });
      expect(allowed.status).toBe(200);

      const forged = await request(port, {
        path: "/api/voice/status",
        headers: { Host: "evil.example" },
      });
      expect(forged.status).toBe(403);
      expect(JSON.parse(forged.body).code).toBe("HOST_NOT_ALLOWED");

      // Health is intentionally reachable for supervised startup/platform probes.
      const health = await request(port, {
        path: "/api/health",
        headers: { Host: "evil.example" },
      });
      expect(health.status).toBe(200);
    });
  });

  it("rejects cross-origin state changes but allows the application's own origin", async () => {
    await withApp({ AI_ENDPOINT_TOKEN: "" }, async (port) => {
      const body = JSON.stringify({});
      const ownOrigin = `http://127.0.0.1:${port}`;

      const crossOrigin = await request(port, {
        method: "POST",
        path: "/api/estimate-nutrition",
        headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
        body,
      });
      expect(crossOrigin.status).toBe(403);
      expect(JSON.parse(crossOrigin.body).code).toBe("ORIGIN_NOT_ALLOWED");

      const own = await request(port, {
        method: "POST",
        path: "/api/estimate-nutrition",
        headers: { "Content-Type": "application/json", Origin: ownOrigin },
        body,
      });
      // Reached the route: no token locally, then bounded payload validation.
      expect(own.status).toBe(400);

      const crossSite = await request(port, {
        method: "POST",
        path: "/api/estimate-nutrition",
        headers: {
          "Content-Type": "application/json",
          Origin: ownOrigin,
          "Sec-Fetch-Site": "cross-site",
        },
        body,
      });
      expect(crossSite.status).toBe(403);
      expect(JSON.parse(crossSite.body).code).toBe("CROSS_SITE_REQUEST_BLOCKED");
    });
  });

  it("uses the configured public hostname allowlist", async () => {
    await withApp(
      { K_SERVICE: "svc", HOST: "127.0.0.1", APP_URL: "https://app.example" },
      async (port) => {
        const allowed = await request(port, {
          path: "/api/voice/status",
          headers: { Host: "app.example" },
        });
        expect(allowed.status).toBe(200);

        const denied = await request(port, {
          path: "/api/voice/status",
          headers: { Host: "other.example" },
        });
        expect(denied.status).toBe(403);
        expect(JSON.parse(denied.body).code).toBe("HOST_NOT_ALLOWED");
      }
    );
  });

  it("preserves the Electron desktop cookie boundary as authentication", async () => {
    await withApp(
      { TKC_DESKTOP_SESSION_TOKEN: "desktop-only-secret", HOST: "127.0.0.1" },
      async (port) => {
        const noCookie = await request(port, { path: "/api/voice/status" });
        expect(noCookie.status).toBe(403);
        expect(JSON.parse(noCookie.body).error).toContain("Desktop session");

        const cookie = await request(port, {
          path: "/api/voice/status",
          headers: { Cookie: "tkc_desktop_session=desktop-only-secret" },
        });
        expect(cookie.status).toBe(200);

        const forgedHost = await request(port, {
          path: "/api/voice/status",
          headers: {
            Host: "evil.example",
            Cookie: "tkc_desktop_session=desktop-only-secret",
          },
        });
        expect(forgedHost.status).toBe(403);
        expect(JSON.parse(forgedHost.body).code).toBe("HOST_NOT_ALLOWED");
      }
    );
  });
});

describe("SEC-01/SEC-05 public fail-closed authentication", () => {
  it("fails closed without AI_ENDPOINT_TOKEN on a public runtime", async () => {
    await withApp({ K_SERVICE: "svc", HOST: "127.0.0.1", AI_ENDPOINT_TOKEN: "" }, async (port) => {
      const nutrition = await request(port, {
        method: "POST",
        path: "/api/estimate-nutrition",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      expect(nutrition.status).toBe(503);
      expect(JSON.parse(nutrition.body).code).toBe("AI_AUTH_NOT_CONFIGURED");

      const image = await request(port, {
        method: "POST",
        path: "/api/download-image",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ imageUrl: "http://127.0.0.1/private" }),
      });
      expect(image.status).toBe(503);
      expect(JSON.parse(image.body).code).toBe("AI_AUTH_NOT_CONFIGURED");

      const legacyProxy = await request(port, {
        path: "/api/proxy-image?url=http%3A%2F%2F127.0.0.1%2Fprivate",
      });
      expect(legacyProxy.status).toBe(404);
    });
  });

  it("fails closed on an explicit wildcard/public bind without hosted markers", async () => {
    await withApp({ HOST: "0.0.0.0", AI_ENDPOINT_TOKEN: "" }, async (port) => {
      const nutrition = await request(port, {
        method: "POST",
        path: "/api/estimate-nutrition",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      expect(nutrition.status).toBe(503);
      expect(JSON.parse(nutrition.body).code).toBe("AI_AUTH_NOT_CONFIGURED");
    });
  });

  it("supports normal authenticated public configuration with bearer auth", async () => {
    await withApp(
      {
        TKC_RUNTIME_MODE: "public",
        HOST: "127.0.0.1",
        AI_ENDPOINT_TOKEN: "synthetic-public-token",
      },
      async (port) => {
        const unauthenticated = await request(port, {
          method: "POST",
          path: "/api/estimate-nutrition",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        });
        expect(unauthenticated.status).toBe(401);

        const authenticated = await request(port, {
          method: "POST",
          path: "/api/estimate-nutrition",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer synthetic-public-token",
          },
          body: "{}",
        });
        // Auth passed; the bounded payload validator rejected the empty body.
        expect(authenticated.status).toBe(400);

        const imageWithoutBearer = await request(port, {
          method: "POST",
          path: "/api/download-image",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ imageUrl: "http://127.0.0.1/private" }),
        });
        expect(imageWithoutBearer.status).toBe(401);
        expect(JSON.parse(imageWithoutBearer.body).code).toBe("UNAUTHORIZED");

        const legacyProxy = await request(port, {
          path: "/api/proxy-image?url=http%3A%2F%2F127.0.0.1%2Fprivate",
        });
        expect(legacyProxy.status).toBe(404);
      }
    );
  });

  it("keeps explicit public mode fail-closed for BYOK storage and image sessions", async () => {
    await withApp(
      { TKC_RUNTIME_MODE: "public", HOST: "127.0.0.1", AI_ENDPOINT_TOKEN: "" },
      async (port) => {
        const ownOrigin = `http://127.0.0.1:${port}`;

        const byok = await request(port, {
          method: "POST",
          path: "/api/providers/session-key",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ providerId: "gemini", apiKey: "synthetic-not-a-real-key" }),
        });
        expect(byok.status).toBe(503);
        expect(JSON.parse(byok.body).code).toBe("BYOK_SESSION_UNAVAILABLE");

        const imageSession = await request(port, {
          method: "POST",
          path: "/api/session/bootstrap",
          headers: { "Content-Type": "application/json", Origin: ownOrigin },
          body: "{}",
        });
        expect(imageSession.status).toBe(503);
        expect(JSON.parse(imageSession.body).code).toBe("IMAGE_SESSION_UNAVAILABLE");
      }
    );
  });

  it("requires the bearer token once configured and keeps image fetching behind it", async () => {
    await withApp(
      { K_SERVICE: "svc", HOST: "127.0.0.1", AI_ENDPOINT_TOKEN: "synthetic-public-token" },
      async (port) => {
        const unauthenticated = await request(port, {
          method: "POST",
          path: "/api/download-image",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ imageUrl: "http://127.0.0.1/private" }),
        });
        expect(unauthenticated.status).toBe(401);

        const authorized = await request(port, {
          method: "POST",
          path: "/api/download-image",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer synthetic-public-token",
          },
          body: JSON.stringify({ imageUrl: "http://127.0.0.1/private" }),
        });
        // Auth passed; SSRF validation rejected the loopback target before any
        // outbound connection or resource consumption.
        expect(authorized.status).toBe(400);
      }
    );
  });

  it("enforces the image-import rate budget before outbound fetches", async () => {
    await withApp(
      { AI_ENDPOINT_TOKEN: "", RECIPE_IMPORT_RATE_LIMIT: "2" },
      async (port) => {
        const send = () =>
          request(port, {
            method: "POST",
            path: "/api/download-image",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ imageUrl: "http://127.0.0.1/private" }),
          });

        expect((await send()).status).toBe(400);
        expect((await send()).status).toBe(400);
        const blocked = await send();
        expect(blocked.status).toBe(429);
        expect(blocked.headers["ratelimit-limit"]).toBe("2");
        expect(Number(blocked.headers["retry-after"])).toBeGreaterThan(0);
      }
    );
  });
});

describe("SEC-04 TRUST_PROXY validation", () => {
  it("accepts only an explicit positive hop count", () => {
    expect(resolveTrustProxySetting(undefined)).toBe(false);
    expect(resolveTrustProxySetting("")).toBe(false);
    expect(resolveTrustProxySetting("1")).toBe(1);
    expect(resolveTrustProxySetting("2")).toBe(2);
    for (const invalid of ["0", "-1", "1.5", "true", "false", "*", "loopback", "0.0.0.0/0", "::/0", "1,2"]) {
      expect(() => resolveTrustProxySetting(invalid), invalid).toThrow(/Invalid TRUST_PROXY/);
    }
  });

  it("fails application startup on unsafe/ambiguous proxy configuration", () => {
    vi.stubEnv("TRUST_PROXY", "true");
    expect(() => createApp({ isProduction: false })).toThrow(/Invalid TRUST_PROXY/);

    vi.stubEnv("TRUST_PROXY", "1");
    expect(() => createApp({ isProduction: false })).not.toThrow();
  });
});
