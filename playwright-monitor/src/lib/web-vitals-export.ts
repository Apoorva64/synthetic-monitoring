import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { WebVitals } from './web-vitals.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface WebVitalsReport {
  timestamp: string;
  url: string;
  labels?: Record<string, string>;
  metrics: {
    ttfb: number;
    firstContentfulPaint: number | null;
    domContentLoaded: number;
    domComplete: number;
    totalBlockingTime: number;
    lcp: number | null;
    cls: number;
    fromCache: boolean;
  };
}

// ---------------------------------------------------------------------------
// JSON file export
// ---------------------------------------------------------------------------

export function vitalsToReport(
  vitals: WebVitals,
  url: string,
  labels?: Record<string, string>
): WebVitalsReport {
  return {
    timestamp: new Date().toISOString(),
    url,
    labels,
    metrics: {
      ttfb: vitals.navigation.ttfb,
      firstContentfulPaint: vitals.paint.firstContentfulPaint,
      domContentLoaded: vitals.navigation.domContentLoaded,
      domComplete: vitals.navigation.domComplete,
      totalBlockingTime: vitals.blocking.totalBlockingTime,
      lcp: vitals.lcp.lcp,
      cls: vitals.cls.cls,
      fromCache: vitals.navigation.fromCache,
    },
  };
}