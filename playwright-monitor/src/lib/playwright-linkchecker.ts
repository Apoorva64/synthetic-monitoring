import { test, expect, type Page, type APIRequestContext } from '@playwright/test';

export interface LinkCheckerOptions {
  /**
   * Hostnames (or full origins) to skip.
   * Supports exact match, wildcard prefix ("*.example.com") and plain strings.
   * @example ['cdn.example.com', '*.tracking.io']
   */
  skipHosts?: string[];
  /**
   * waitUntil strategy passed to page.goto(). Defaults to 'networkidle'.
   */
  waitUntil?: 'load' | 'domcontentloaded' | 'networkidle' | 'commit';
  /**
   * Maximum number of redirects to follow. Defaults to 20 (follow all).
   * Set to 0 to treat any redirect as a broken link.
   */
  maxRedirects?: number;
  /**
   * Maximum requests per second. Defaults to 10.
   * Requests are sent in batches; each batch waits for the remainder of the
   * second before the next batch starts.
   */
  rateLimit?: number;
}

export interface LinkResult {
  url: string;
  /** Final URL after following redirects (may differ from `url`). */
  finalUrl: string;
  status: number;
  error?: string;
}

function matchesSkipHost(url: string, skipHosts: string[]): boolean {
  let hostname: string;
  try {
    hostname = new URL(url).hostname;
  } catch {
    return false;
  }
  return skipHosts.some((pattern) => {
    if (pattern.startsWith('*.')) {
      const suffix = pattern.slice(1); // '.example.com'
      return hostname === suffix.slice(1) || hostname.endsWith(suffix);
    }
    return hostname === pattern;
  });
}

async function processWithRateLimit<T, R>(
  items: T[],
  fn: (item: T) => Promise<R>,
  ratePerSecond: number
): Promise<R[]> {
  const results: R[] = [];
  for (let i = 0; i < items.length; i += ratePerSecond) {
    const batch = items.slice(i, i + ratePerSecond);
    const batchStart = Date.now();
    const batchResults = await Promise.all(batch.map(fn));
    results.push(...batchResults);
    if (i + ratePerSecond < items.length) {
      const wait = 1000 - (Date.now() - batchStart);
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    }
  }
  return results;
}

/**
 * Collect all unique absolute links on the current page and check that each
 * one returns a 2xx or 3xx HTTP status code.
 *
 * Returns the full list of {@link LinkResult} objects so callers can inspect
 * individual statuses or log them.
 */
export async function checkLinks(
  page: Page,
  request: APIRequestContext,
  options: LinkCheckerOptions = {}
): Promise<LinkResult[]> {
  const { skipHosts = [], waitUntil = 'networkidle', maxRedirects = 20, rateLimit = 4 } = options;

  await page.goto(page.url() === 'about:blank' ? '/' : page.url(), { waitUntil });

  const hrefs: string[] = await page.$$eval('a[href]', (anchors) =>
    anchors
      .map((a) => (a as HTMLAnchorElement).href)
      .filter((href) => href.startsWith('http'))
  );

  const uniqueLinks = [...new Set(hrefs)].filter(
    (url) => !matchesSkipHost(url, skipHosts)
  );

  return processWithRateLimit(
    uniqueLinks,
    async (url): Promise<LinkResult> =>
      test.step(`check link: ${url}`, async () => {
        try {
          const response = await request.get(url, { failOnStatusCode: false, maxRedirects });
          const result: LinkResult = { url, finalUrl: response.url(), status: response.status() };
          const label = result.finalUrl !== url ? `${url} → ${result.finalUrl}` : url;
          expect.soft(result.status, `${label} returned ${result.status}`).toBeGreaterThanOrEqual(200);
          expect.soft(result.status, `${label} returned ${result.status}`).toBeLessThan(400);
          return result;
        } catch (err) {
          expect.soft(null, `${url} — request failed: ${err}`).toBeNull();
          return { url, finalUrl: url, status: 0, error: String(err) };
        }
      }),
    rateLimit
  );
}

/**
 * Convenience helper: navigate to `url`, run link checks, and surface every
 * broken link as a soft-assertion failure in its own test step.
 */
export async function assertNobrokenLinks(
  page: Page,
  request: APIRequestContext,
  url: string,
  options: LinkCheckerOptions = {}
): Promise<void> {
  await page.goto(url, { waitUntil: options.waitUntil ?? 'networkidle' });

  const { skipHosts = [], maxRedirects = 20, rateLimit = 10 } = options;

  const hrefs: string[] = await page.$$eval('a[href]', (anchors) =>
    anchors
      .map((a) => (a as HTMLAnchorElement).href)
      .filter((href) => href.startsWith('http'))
  );

  const uniqueLinks = [...new Set(hrefs)].filter(
    (u) => !matchesSkipHost(u, skipHosts)
  );
  test.setTimeout(120_000);
  await processWithRateLimit(
    uniqueLinks,
    async (u): Promise<LinkResult> =>
      test.step(`check link: ${u}`, async () => {
        try {
          const response = await request.get(u, { failOnStatusCode: false, maxRedirects });
          const result: LinkResult = { url: u, finalUrl: response.url(), status: response.status() };
          const label = result.finalUrl !== u ? `${u} → ${result.finalUrl}` : u;
          expect.soft(result.status, `${label} returned ${result.status}`).toBeLessThan(400);
          return result;
        } catch (err) {
          expect.soft(null, `${u} — request failed: ${err}`).toBeNull();
          return { url: u, finalUrl: u, status: 0, error: String(err) };
        }
      }),
    rateLimit
  );
}
