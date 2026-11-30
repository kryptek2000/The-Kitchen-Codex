import { afterAll, beforeAll, describe, expect, it } from "vitest";
import dns from "dns/promises";
import { isRestrictedIP, validateAndPinUrl } from "../../server/ssrfGuard";

const realLookup = dns.lookup.bind(dns);
const scripted = new Map<string, Array<{ address: string; family: 4 | 6 }>>();

beforeAll(() => {
  (dns as unknown as Record<string, unknown>).lookup = async (
    hostname: string
  ): Promise<Array<{ address: string; family: 4 | 6 }>> => {
    const records = scripted.get(String(hostname).toLowerCase());
    if (!records) throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" });
    return records;
  };
});

afterAll(() => {
  (dns as unknown as Record<string, unknown>).lookup = realLookup;
});

describe("SEC-03 IPv6 SSRF address policy", () => {
  it("rejects local-use NAT64 (64:ff9b:1::/48) and Teredo (2001::/32)", () => {
    for (const address of [
      "64:ff9b:1::",
      "64:ff9b:1::a9fe:a9fe",
      "64:ff9b:1::c000:0201",
      "64:ff9b:0001:0:0:0:a9fe:a9fe",
      "2001:0000::",
      "2001:0000:c000:0201:8000:63bf:3fff:fdd2",
      "2001:0:0:0:0:0:0:0",
    ]) {
      expect(isRestrictedIP(address), address).toBe(true);
    }
  });

  it("decodes deprecated IPv4-compatible addresses through the IPv4 policy", () => {
    for (const address of [
      "::c000:0201", // 192.0.2.1 — documentation
      "::a9fe:a9fe", // 169.254.169.254 — link-local/metadata
      "::127.0.0.1",
      "::10.0.0.1",
      "::0.0.0.1",
    ]) {
      expect(isRestrictedIP(address), address).toBe(true);
    }

    // A public IPv4-compatible target is not made "restricted" merely because
    // the deprecated representation was used; the same IPv4 policy applies.
    expect(isRestrictedIP("::8.8.8.8")).toBe(false);
  });

  it("preserves the existing mapped/NAT64/6to4/public behavior", () => {
    expect(isRestrictedIP("::ffff:127.0.0.1")).toBe(true);
    expect(isRestrictedIP("::ffff:8.8.8.8")).toBe(false);
    expect(isRestrictedIP("64:ff9b::a9fe:a9fe")).toBe(true);
    expect(isRestrictedIP("64:ff9b::808:808")).toBe(false);
    expect(isRestrictedIP("2002:a9fe:a9fe::1")).toBe(true);
    expect(isRestrictedIP("2002:0808:0808::1")).toBe(false);
    expect(isRestrictedIP("2001:4860:4860::8888")).toBe(false);
    expect(isRestrictedIP("fc00::1")).toBe(true);
    expect(isRestrictedIP("fe80::1")).toBe(true);
    expect(isRestrictedIP("2001:db8::1")).toBe(true);
  });

  it("rejects restricted IPv6 literals before any connection", async () => {
    for (const url of [
      "http://[64:ff9b:1::a9fe:a9fe]/metadata",
      "http://[2001:0000:c000:0201:8000:63bf:3fff:fdd2]/metadata",
      "http://[::a9fe:a9fe]/metadata",
      "http://[::c000:0201]/docs",
    ]) {
      await expect(validateAndPinUrl(url), url).rejects.toThrow();
    }
  });

  it("rejects DNS-resolved restricted IPv6 addresses with a single pinned lookup", async () => {
    const cases: Array<{ host: string; address: string }> = [
      { host: "nat64-local.test", address: "64:ff9b:1::a9fe:a9fe" },
      { host: "teredo.test", address: "2001:0:c000:201:8000:63bf:3fff:fdd2" },
      { host: "compat.test", address: "::a9fe:a9fe" },
    ];

    for (const testCase of cases) {
      scripted.set(testCase.host, [{ address: testCase.address, family: 6 }]);
      await expect(validateAndPinUrl(`http://${testCase.host}/`), testCase.host).rejects.toThrow(
        /restricted/i
      );
    }
  });

  it("still pins an allowed IPv6 DNS result for the original hostname", async () => {
    scripted.set("public-v6.test", [{ address: "2001:4860:4860::8888", family: 6 }]);
    const target = await validateAndPinUrl("http://public-v6.test/recipe");
    expect(target.ip).toBe("2001:4860:4860::8888");
    expect(target.url.hostname).toBe("public-v6.test");
  });
});
