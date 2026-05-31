/**
 * LGTM Exporter for Playwright synthetic monitoring results.
 *
 * Reads a Playwright JSON report and pushes metrics to a Grafana LGTM stack
 * (or any OpenTelemetry-compatible endpoint) using the official OTel Node SDK.
 *
 * Metrics exported:
 *   synthetic_check_*   — per-test pass/fail/duration/flaky
 *   synthetic_suite_*   — suite-level counters
 *   web_vitals_*        — decoded from the web-vitals.json attachment added by
 *                         assertWebVitals() (attachToReport: true by default)
 *
 * Environment variables:
 *   PLAYWRIGHT_JSON_REPORT   Path to Playwright JSON report (default: results.json)
 *   LGTM_ENDPOINT            OTLP HTTP base URL   (default: http://localhost:4318)
 *   LABELS                   JSON object of extra resource labels (default: {})
 *
 * Exit codes:
 *   0  all checks passed
 *   1  one or more checks failed, or push error
 */

import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { MeterProvider, PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { Resource } from '@opentelemetry/resources';

// ---------------------------------------------------------------------------
// Playwright JSON report types (minimal subset)
// ---------------------------------------------------------------------------

interface Attachment {
  name: string;
  contentType: string;
  body?: string; // base64-encoded
  path?: string;
}

interface TestResult {
  status: 'passed' | 'failed' | 'timedOut' | 'skipped' | 'interrupted';
  duration: number;
  startTime: string;
  retry: number;
  attachments: Attachment[];
}

interface Test {
  annotations: Array<{ type: string; description?: string }>;
  expectedStatus: string;
  projectName: string;
  results: TestResult[];
  status: 'expected' | 'unexpected' | 'flaky' | 'skipped';
}

interface Spec {
  title: string;
  ok: boolean;
  tests: Test[];
  file?: string;
}

interface Suite {
  title: string;
  file?: string;
  specs: Spec[];
  suites?: Suite[];
}

interface PlaywrightReport {
  suites: Suite[];
  stats: {
    startTime: string;
    duration: number;
    expected: number;   // passed
    unexpected: number; // failed
    flaky: number;
    skipped: number;
  };
}

// ---------------------------------------------------------------------------
// WebVitalsReport shape — must match web-vitals-export.ts
// ---------------------------------------------------------------------------

interface WebVitalsReport {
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
// Flatten helpers
// ---------------------------------------------------------------------------

interface FlatTest {
  suitePath: string[];
  spec: Spec;
  test: Test;
  result: TestResult; // final attempt
}

function flattenTests(suite: Suite, path: string[] = []): FlatTest[] {
  const current = [...path, suite.title].filter(Boolean);
  const flat: FlatTest[] = [];

  for (const spec of suite.specs) {
    for (const test of spec.tests) {
      const result = test.results.at(-1);
      if (result) flat.push({ suitePath: current, spec, test, result });
    }
  }

  for (const child of suite.suites ?? []) {
    flat.push(...flattenTests(child, current));
  }

  return flat;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const reportPath = process.env['PLAYWRIGHT_JSON_REPORT'] ?? 'results.json';
  const endpoint   = process.env['LGTM_ENDPOINT'] ?? 'http://localhost:4318';
  const labels: Record<string, string> = process.env['LABELS']
    ? (JSON.parse(process.env['LABELS']) as Record<string, string>)
    : {};

  console.log(`Reading report: ${reportPath}`);
  const raw = await readFile(resolve(reportPath), 'utf-8');
  const report: PlaywrightReport = JSON.parse(raw) as PlaywrightReport;

  const flatTests: FlatTest[] = [];
  for (const suite of report.suites) flatTests.push(...flattenTests(suite));
  console.log(`Found ${flatTests.length} test result(s).`);

  // ── OTel SDK setup ─────────────────────────────────────────────────────────

  const exporter = new OTLPMetricExporter({
    url: `${endpoint.replace(/\/$/, '')}/v1/metrics`,
  });

  const provider = new MeterProvider({
    resource: new Resource({ 'service.name': 'synthetic-monitoring', ...labels }),
    readers: [
      new PeriodicExportingMetricReader({
        exporter,
        exportIntervalMillis: 2_147_483_647, // won't auto-fire; we call forceFlush()
      }),
    ],
  });

  const meter = provider.getMeter('@org/lgtm-exporter', '1.0.0');

  // ── Instruments ────────────────────────────────────────────────────────────

  const checkPassed   = meter.createGauge('synthetic_check_passed',      { unit: '1',  description: '1 = passed, 0 = failed' });
  const checkDuration = meter.createGauge('synthetic_check_duration_ms', { unit: 'ms', description: 'Final attempt duration' });
  const checkFlaky    = meter.createGauge('synthetic_check_flaky',       { unit: '1',  description: '1 = passed only on retry' });
  const suiteTotal    = meter.createGauge('synthetic_suite_total',       { unit: '1',  description: 'Total checks in suite' });
  const suitePassed   = meter.createGauge('synthetic_suite_passed',      { unit: '1',  description: 'Checks that passed' });
  const suiteFailed   = meter.createGauge('synthetic_suite_failed',      { unit: '1',  description: 'Checks that failed / timed out' });
  const suiteFlaky    = meter.createGauge('synthetic_suite_flaky',       { unit: '1',  description: 'Flaky checks' });
  const suiteSkipped  = meter.createGauge('synthetic_suite_skipped',     { unit: '1',  description: 'Skipped checks' });
  const suiteDuration = meter.createGauge('synthetic_suite_duration_ms', { unit: 'ms', description: 'Total suite duration' });

  const vGauges = {
    ttfb:        meter.createGauge('web_vitals_ttfb',         { unit: 'ms', description: 'Time to First Byte' }),
    fcp:         meter.createGauge('web_vitals_fcp',          { unit: 'ms', description: 'First Contentful Paint' }),
    dcl:         meter.createGauge('web_vitals_dcl',          { unit: 'ms', description: 'DOM Content Loaded' }),
    domComplete: meter.createGauge('web_vitals_dom_complete', { unit: 'ms', description: 'DOM Complete' }),
    tbt:         meter.createGauge('web_vitals_tbt',          { unit: 'ms', description: 'Total Blocking Time' }),
    lcp:         meter.createGauge('web_vitals_lcp',          { unit: 'ms', description: 'Largest Contentful Paint' }),
    cls:         meter.createGauge('web_vitals_cls',          { unit: '1',  description: 'Cumulative Layout Shift' }),
    fromCache:   meter.createGauge('web_vitals_from_cache',   { unit: '1',  description: 'Served from cache (1 = yes)' }),
  };

  // ── Per-check metrics ──────────────────────────────────────────────────────

  for (const { suitePath, spec, test, result } of flatTests) {
    const attrs: Record<string, string> = {
      'check.name':    spec.title,
      'check.suite':   suitePath.join(' > '),
      'check.project': test.projectName,
      'check.status':  result.status,
      'check.file':    spec.file ?? '',
    };
    const isFlaky = test.results.length > 1 && result.status === 'passed';

    checkPassed.record(result.status === 'passed' ? 1 : 0, attrs);
    checkDuration.record(result.duration, attrs);
    checkFlaky.record(isFlaky ? 1 : 0, attrs);
  }

  // ── Suite summary ──────────────────────────────────────────────────────────

  const total = report.stats.expected + report.stats.unexpected + report.stats.skipped;
  suiteTotal.record(total);
  suitePassed.record(report.stats.expected);
  suiteFailed.record(report.stats.unexpected);
  suiteFlaky.record(report.stats.flaky);
  suiteSkipped.record(report.stats.skipped);
  suiteDuration.record(report.stats.duration);

  // ── Web vitals from test attachments ──────────────────────────────────────

  let vitalsCount = 0;
  for (const { result } of flatTests) {
    const attachment = result.attachments.find(a => a.name === 'web-vitals.json');
    if (!attachment?.body) continue;

    const vitals = JSON.parse(
      Buffer.from(attachment.body, 'base64').toString('utf-8')
    ) as WebVitalsReport;

    const attrs: Record<string, string> = { url: vitals.url, ...vitals.labels };

    vGauges.ttfb.record(vitals.metrics.ttfb, attrs);
    vGauges.dcl.record(vitals.metrics.domContentLoaded, attrs);
    vGauges.domComplete.record(vitals.metrics.domComplete, attrs);
    vGauges.tbt.record(vitals.metrics.totalBlockingTime, attrs);
    vGauges.cls.record(vitals.metrics.cls, attrs);
    vGauges.fromCache.record(vitals.metrics.fromCache ? 1 : 0, attrs);
    if (vitals.metrics.firstContentfulPaint !== null) vGauges.fcp.record(vitals.metrics.firstContentfulPaint, attrs);
    if (vitals.metrics.lcp !== null) vGauges.lcp.record(vitals.metrics.lcp, attrs);

    vitalsCount++;
  }

  // ── Export everything and shut down ───────────────────────────────────────

  await provider.forceFlush();
  await provider.shutdown();

  console.log('Pushed check metrics.');
  if (vitalsCount > 0) console.log(`Pushed ${vitalsCount} web vitals report(s).`);

  if (report.stats.unexpected > 0) {
    console.error(`${report.stats.unexpected} check(s) failed.`);
    process.exit(1);
  }

  console.log('Done.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
