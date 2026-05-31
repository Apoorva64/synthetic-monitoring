import { test, expect } from '@playwright/test';
import { assertNobrokenLinks, assertWebVitals } from '@org/playwright-monitor';

test('has title', async ({ page }) => {
  await page.goto('/', { waitUntil: 'networkidle' });
  expect(await page.locator('h1').innerText()).toContain('Sosh');
});

test('web vitals', async ({ page }) => {
  await assertWebVitals(page, '/', {
    ttfb: 800,
    firstContentfulPaint: 1800,
    domContentLoaded: 2000,
    totalBlockingTime: 200,
  });
});

test('linkchecker - all links return 2xx', async ({ page, request }) => {
  await assertNobrokenLinks(page, request, '/', {
    skipHosts: [],
  });
});
