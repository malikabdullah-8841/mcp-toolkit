import { describe, expect, it } from "vitest";
import { checkUrl, fetchAllowed, FetchError, isHostAllowed } from "../src/tools/fetch.js";
import { fakeFetch } from "./helpers.js";

describe("isHostAllowed", () => {
  const allow = ["api.example.com", "*.docs.dev"];

  it.each([
    ["api.example.com", true],
    ["API.Example.com", true],
    ["api.example.com.", true],
    ["example.com", false],
    ["evil-api.example.com", false],
    ["api.example.com.evil.net", false],
    ["guide.docs.dev", true],
    ["a.b.docs.dev", true],
    ["docs.dev", false],
    ["notdocs.dev", false],
  ])("%s -> %s", (host, expected) => {
    expect(isHostAllowed(host, allow)).toBe(expected);
  });
});

describe("checkUrl", () => {
  const allow = ["example.com"];

  it("accepts http and https on allowed hosts", () => {
    expect(checkUrl("https://example.com/a?b=1", allow).pathname).toBe("/a");
    expect(checkUrl("http://example.com:8080/", allow).port).toBe("8080");
  });

  it.each([
    ["file:///etc/passwd", /Only http/],
    ["ftp://example.com/", /Only http/],
    ["https://user:pw@example.com/", /credentials/],
    ["https://127.0.0.1/", /not on the allowlist/],
    ["https://example.com@evil.net/", /credentials|not on the allowlist/],
    ["not a url", /valid URL/],
  ])("rejects %s", (url, message) => {
    expect(() => checkUrl(url, allow)).toThrow(message);
  });
});

describe("fetchAllowed", () => {
  it("returns the text body and status", async () => {
    const { impl } = fakeFetch({ "https://example.com/": { body: "hello", headers: { "content-type": "text/html" } } });
    const result = await fetchAllowed("https://example.com/", { allow: ["example.com"], fetchImpl: impl });
    expect(result).toMatchObject({ status: 200, body: "hello", bytes: 5, truncated: false, contentType: "text/html" });
  });

  it("never calls fetch for a host outside the allowlist", async () => {
    const { impl, calls } = fakeFetch({});
    await expect(fetchAllowed("https://evil.net/", { allow: ["example.com"], fetchImpl: impl })).rejects.toThrow(FetchError);
    expect(calls).toEqual([]);
  });

  it("follows redirects within the allowlist", async () => {
    const { impl, calls } = fakeFetch({
      "https://example.com/old": { status: 301, headers: { location: "/new" } },
      "https://example.com/new": { body: '{"ok":true}', headers: { "content-type": "application/json" } },
    });
    const result = await fetchAllowed("https://example.com/old", { allow: ["example.com"], fetchImpl: impl });
    expect(result.url).toBe("https://example.com/new");
    expect(result.body).toBe('{"ok":true}');
    expect(calls).toEqual(["https://example.com/old", "https://example.com/new"]);
  });

  it("refuses a redirect that leaves the allowlist", async () => {
    const { impl, calls } = fakeFetch({
      "https://example.com/go": { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data" } },
    });
    await expect(fetchAllowed("https://example.com/go", { allow: ["example.com"], fetchImpl: impl })).rejects.toThrow(
      /169\.254\.169\.254 is not on the allowlist/,
    );
    expect(calls).toHaveLength(1);
  });

  it("stops after too many redirects", async () => {
    const { impl } = fakeFetch({ "https://example.com/loop": { status: 302, headers: { location: "/loop" } } });
    await expect(
      fetchAllowed("https://example.com/loop", { allow: ["example.com"], fetchImpl: impl, maxRedirects: 3 }),
    ).rejects.toThrow(/Too many redirects/);
  });

  it("cuts the body off at maxBytes", async () => {
    const { impl } = fakeFetch({ "https://example.com/big": { body: "x".repeat(5_000) } });
    const result = await fetchAllowed("https://example.com/big", { allow: ["example.com"], fetchImpl: impl, maxBytes: 1_000 });
    expect(result.bytes).toBe(1_000);
    expect(result.body).toHaveLength(1_000);
    expect(result.truncated).toBe(true);
  });

  it("rejects binary content types", async () => {
    const { impl } = fakeFetch({
      "https://example.com/a.png": { body: new Uint8Array([137, 80, 78, 71]), headers: { "content-type": "image/png" } },
    });
    await expect(fetchAllowed("https://example.com/a.png", { allow: ["example.com"], fetchImpl: impl })).rejects.toThrow(
      /image\/png/,
    );
  });

  it("returns error statuses instead of throwing", async () => {
    const { impl } = fakeFetch({ "https://example.com/missing": { status: 404, body: "not found" } });
    const result = await fetchAllowed("https://example.com/missing", { allow: ["example.com"], fetchImpl: impl });
    expect(result.status).toBe(404);
  });

  it("wraps network failures", async () => {
    const { impl } = fakeFetch({});
    await expect(fetchAllowed("https://example.com/down", { allow: ["example.com"], fetchImpl: impl })).rejects.toThrow(
      /Request failed/,
    );
  });

  it("times out slow responses", async () => {
    const slow = ((_url: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
      })) as typeof fetch;
    await expect(
      fetchAllowed("https://example.com/slow", { allow: ["example.com"], fetchImpl: slow, timeoutMs: 50 }),
    ).rejects.toThrow(/timed out after 50 ms/);
  });
});
