import { test, expect, type Page } from '@playwright/test';
import { writeWebVitalsReport, vitalsToReport } from './web-vitals-export.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface NavigationTiming {
  duration: number;
  ttfb: number;
  domInteractive: number;
  domContentLoaded: number;
  domComplete: number;
  fromCache: boolean;
}

export interface PaintTiming {
  firstPaint: number | null;
  firstContentfulPaint: number | null;
}

export interface BlockingTime {
  totalBlockingTime: number;
}

export interface LargestContentfulPaint {
  lcp: number | null;
}

export interface CumulativeLayoutShift {
  cls: number;
}

export interface WebVitals {
  navigation: NavigationTiming;
  paint: PaintTiming;
  blocking: BlockingTime;
  lcp: LargestContentfulPaint;
  cls: CumulativeLayoutShift;
}

export interface WebVitalsThresholds {
  ttfb?: number;
  firstContentfulPaint?: number;
  domContentLoaded?: number;
  totalBlockingTime?: number;
  lcp?: number;
  cls?: number;
  /**
   * Disable the browser's HTTP cache before navigating, equivalent to
   * "Disable cache" in Chrome DevTools. Gives cold-visit measurements.
   * Default: false.
   */
  disableCache?: boolean;
  /**
   * Write the measured vitals to this JSON file path after each run.
   * Useful for later inspection or batch pushing to LGTM.
   */
  outputFile?: string;
  /**
   * Extra key/value labels attached to every exported metric
   * (e.g. `{ env: 'production', region: 'eu-west' }`).
   */
  labels?: Record<string, string>;
  /**
   * Attach the measured vitals as `web-vitals.json` to the Playwright test
   * result. The attachment is included in both the HTML reporter and the
   * JSON reporter (`attachments` array). Defaults to `true`.
   */
  attachToReport?: boolean;
}

interface VitalsSnapshot {
  navigation: NavigationTiming | null;
  firstPaint: number | null;
  firstContentfulPaint: number | null;
  lcp: number | null;
  cls: number;
  totalBlockingTime: number;
}

export async function measureWebVitals(page: Page): Promise<WebVitals> {
  const snapshot = await page.evaluate((): Promise<VitalsSnapshot> => {
    return new Promise((resolve) => {
      const result: VitalsSnapshot = {
        navigation: null,
        firstPaint: null,
        firstContentfulPaint: null,
        lcp: null,
        cls: 0,
        totalBlockingTime: 0,
      };

      let pending = 5;
      const done = () => { if (--pending === 0) resolve(result); };

      new PerformanceObserver((list) => {
        const entry = list.getEntries().at(-1) as PerformanceNavigationTiming | undefined;
        if (entry) {
          result.navigation = {
            duration: entry.duration,
            ttfb: entry.responseStart - entry.requestStart,
            domInteractive: entry.domInteractive,
            domContentLoaded: entry.domContentLoadedEventEnd,
            domComplete: entry.domComplete,
            fromCache: entry.transferSize === 0 && entry.decodedBodySize > 0,
          };
        }
        done();
      }).observe({ type: "navigation", buffered: true });

      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (entry.name === "first-paint") result.firstPaint = entry.startTime;
          if (entry.name === "first-contentful-paint") result.firstContentfulPaint = entry.startTime;
        }
        done();
      }).observe({ type: "paint", buffered: true });

      new PerformanceObserver((list) => {
        const last = list.getEntries().at(-1) as (PerformanceEntry & { startTime: number }) | undefined;
        if (last) result.lcp = last.startTime;
        done();
      }).observe({ type: "largest-contentful-paint", buffered: true });

      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const shift = entry as PerformanceEntry & { hadRecentInput: boolean; value: number };
          if (!shift.hadRecentInput) result.cls += shift.value;
        }
        done();
      }).observe({ type: "layout-shift", buffered: true });

      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          result.totalBlockingTime += entry.duration - 50;
        }
        done();
      }).observe({ type: "longtask", buffered: true });
    });
  });

  return {
    navigation: snapshot.navigation ?? {
      duration: 0, ttfb: 0, domInteractive: 0,
      domContentLoaded: 0, domComplete: 0, fromCache: false,
    },
    paint: { firstPaint: snapshot.firstPaint, firstContentfulPaint: snapshot.firstContentfulPaint },
    blocking: { totalBlockingTime: snapshot.totalBlockingTime },
    lcp: { lcp: snapshot.lcp },
    cls: { cls: snapshot.cls },
  };
}

export async function assertWebVitals(
  page: Page,
  url: string,
  thresholds: WebVitalsThresholds = {}
): Promise<WebVitals> {
  const {
    ttfb = 800,
    firstContentfulPaint = 1800,
    domContentLoaded = 2000,
    totalBlockingTime = 200,
    lcp: lcpThreshold = 2500,
    cls: clsThreshold = 0.1,
    disableCache = true,
    labels,
    attachToReport = true,
  } = thresholds;

  if (disableCache) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.clearBrowserCache');
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  }

  await page.goto(url, { waitUntil: "networkidle" });
  const vitals = await measureWebVitals(page);

  await test.step("web vitals: TTFB " + vitals.navigation.ttfb.toFixed(0) + " ms", async () => {
    expect.soft(vitals.navigation.ttfb, "TTFB " + vitals.navigation.ttfb.toFixed(0) + " ms (max " + ttfb + " ms)").toBeLessThanOrEqual(ttfb);
  });

  await test.step("web vitals: FCP " + (vitals.paint.firstContentfulPaint?.toFixed(0) ?? "n/a") + " ms", async () => {
    const fcp = vitals.paint.firstContentfulPaint;
    if (fcp !== null) {
      expect.soft(fcp, "FCP " + fcp.toFixed(0) + " ms (max " + firstContentfulPaint + " ms)").toBeLessThanOrEqual(firstContentfulPaint);
    } else {
      expect.soft(fcp, "FCP entry not available").not.toBeNull();
    }
  });

  await test.step("web vitals: DCL " + vitals.navigation.domContentLoaded.toFixed(0) + " ms", async () => {
    expect.soft(vitals.navigation.domContentLoaded, "DCL " + vitals.navigation.domContentLoaded.toFixed(0) + " ms (max " + domContentLoaded + " ms)").toBeLessThanOrEqual(domContentLoaded);
  });

  await test.step("web vitals: TBT " + vitals.blocking.totalBlockingTime.toFixed(0) + " ms", async () => {
    expect.soft(vitals.blocking.totalBlockingTime, "TBT " + vitals.blocking.totalBlockingTime.toFixed(0) + " ms (max " + totalBlockingTime + " ms)").toBeLessThanOrEqual(totalBlockingTime);
  });

  await test.step("web vitals: LCP " + (vitals.lcp.lcp?.toFixed(0) ?? "n/a") + " ms", async () => {
    const lcpValue = vitals.lcp.lcp;
    if (lcpValue !== null) {
      expect.soft(lcpValue, "LCP " + lcpValue.toFixed(0) + " ms (max " + lcpThreshold + " ms)").toBeLessThanOrEqual(lcpThreshold);
    } else {
      expect.soft(lcpValue, "LCP entry not available").not.toBeNull();
    }
  });

  await test.step("web vitals: CLS " + vitals.cls.cls.toFixed(4), async () => {
    expect.soft(vitals.cls.cls, "CLS " + vitals.cls.cls.toFixed(4) + " (max " + clsThreshold + ")").toBeLessThanOrEqual(clsThreshold);
  });

  if (disableCache) {
    await test.step("web vitals: cache disabled (fromCache = " + vitals.navigation.fromCache + ")", async () => {
      expect.soft(vitals.navigation.fromCache, "Response was served from cache — cache may not have been disabled correctly").toBe(false);
    });
  }

  if (attachToReport) {
    await test.info().attach('web-vitals.json', {
      body: JSON.stringify(vitalsToReport(vitals, url, labels), null, 2),
      contentType: 'application/json',
    });
  }

  return vitals;
}
