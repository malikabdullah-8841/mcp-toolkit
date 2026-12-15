export interface FetchOptions {
  /** Hostnames that may be fetched. `example.com` matches only that host; `*.example.com` matches its subdomains. */
  allow: string[];
  maxBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
  fetchImpl?: typeof fetch;
}

export interface FetchResult {
  url: string;
  status: number;
  contentType: string;
  body: string;
  bytes: number;
  truncated: boolean;
}

export class FetchError extends Error {
  override name = "FetchError";
}

const TEXT_TYPES = [/^text\//, /\/json\b/, /\+json\b/, /\/xml\b/, /\+xml\b/, /\/javascript\b/];

export function normalizeAllowlist(entries: string[]): string[] {
  return entries
    .map((e) => e.trim().toLowerCase().replace(/\.$/, ""))
    .filter((e) => e !== "");
}

export function isHostAllowed(hostname: string, allow: string[]): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return allow.some((rule) => {
    if (rule.startsWith("*.")) {
      const base = rule.slice(2);
      return host.endsWith(`.${base}`);
    }
    return host === rule;
  });
}

/** Parses a URL and throws unless it is http(s), carries no credentials and points at an allowed host. */
export function checkUrl(raw: string, allow: string[]): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new FetchError(`Not a valid URL: ${raw}`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new FetchError(`Only http and https URLs are allowed, got ${url.protocol}`);
  }
  if (url.username || url.password) {
    throw new FetchError("URLs with embedded credentials are not allowed");
  }
  if (!isHostAllowed(url.hostname, allow)) {
    throw new FetchError(`Host ${url.hostname} is not on the allowlist`);
  }
  return url;
}

/**
 * GETs a URL on the allowlist. Redirects are followed by hand so every hop is
 * checked against the allowlist, and the body is read as a stream so a large
 * response is cut off at `maxBytes` instead of being buffered whole.
 */
export async function fetchAllowed(raw: string, options: FetchOptions): Promise<FetchResult> {
  const allow = normalizeAllowlist(options.allow);
  const maxBytes = options.maxBytes ?? 200_000;
  const maxRedirects = options.maxRedirects ?? 5;
  const doFetch = options.fetchImpl ?? fetch;
  const signal = AbortSignal.timeout(options.timeoutMs ?? 10_000);

  let url = checkUrl(raw, allow);
  for (let hop = 0; ; hop++) {
    let res: Response;
    try {
      res = await doFetch(url, {
        method: "GET",
        redirect: "manual",
        signal,
        headers: { accept: "text/*, application/json, application/xml;q=0.9, */*;q=0.1" },
      });
    } catch (err) {
      if (signal.aborted) throw new FetchError(`Request timed out after ${options.timeoutMs ?? 10_000} ms`);
      throw new FetchError(`Request failed: ${err instanceof Error ? err.message : String(err)}`);
    }

    if (res.status >= 300 && res.status < 400 && res.headers.has("location")) {
      await res.body?.cancel();
      if (hop >= maxRedirects) throw new FetchError(`Too many redirects (more than ${maxRedirects})`);
      url = checkUrl(new URL(res.headers.get("location")!, url).toString(), allow);
      continue;
    }

    const contentType = res.headers.get("content-type") ?? "";
    if (contentType && !TEXT_TYPES.some((re) => re.test(contentType))) {
      await res.body?.cancel();
      throw new FetchError(`Response is ${contentType}; only text, JSON and XML are returned`);
    }

    const { bytes, truncated, data } = await readCapped(res, maxBytes);
    return {
      url: url.toString(),
      status: res.status,
      contentType,
      body: new TextDecoder().decode(data),
      bytes,
      truncated,
    };
  }
}

async function readCapped(res: Response, maxBytes: number) {
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  let truncated = false;
  if (res.body) {
    const reader = res.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const room = maxBytes - bytes;
      if (value.length > room) {
        chunks.push(value.subarray(0, room));
        bytes += room;
        truncated = true;
        await reader.cancel();
        break;
      }
      chunks.push(value);
      bytes += value.length;
    }
  }
  const data = new Uint8Array(bytes);
  let offset = 0;
  for (const c of chunks) {
    data.set(c, offset);
    offset += c.length;
  }
  return { bytes, truncated, data };
}
