import { expect, test } from '@playwright/test';

// Browser-only fixture: every API request fails, exercising offline/empty states
// without depending on a local backend or private data.
test.beforeEach(async ({ page }) => {
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'http://127.0.0.1:4173') return route.abort();
    if (url.pathname.startsWith('/api/')) {
      return route.fulfill({ status: 503, json: { error: 'Backend unavailable in browser-only fixture' } });
    }
    return route.continue();
  });
});

const PRIMARY_ROUTES = [
  '/', '/songs', '/albums', '/artists', '/genres', '/smart-playlists', '/playlists',
  '/liked', '/liked-albums', '/search', '/spotify', '/podcasts', '/podcasts/discover',
  '/downloads', '/stats', '/duplicates', '/settings', '/dj',
];

test('primary surfaces render without page errors, overflow, or unlabeled controls', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', error => pageErrors.push(error.message));

  for (const route of PRIMARY_ROUTES) {
    await page.goto(route, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('main, [data-dj-workspace]').first()).toBeVisible({ timeout: 15000 });
    await expect(page.locator('[data-app-loading]')).toHaveCount(0, { timeout: 15000 });
    await page.waitForTimeout(100);

    const issues = await page.evaluate(() => {
      const visible = (el: Element) => {
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
      };
      const name = (el: Element) => (el.getAttribute('aria-label') || el.getAttribute('title') || (el as HTMLElement).innerText || '').trim();
      const unlabeledButtons = [...document.querySelectorAll('button, [role="button"]')]
        .filter(visible)
        .filter(el => !name(el))
        .map(el => el.outerHTML.slice(0, 120));
      const unlabeledInputs = [...document.querySelectorAll('input, select, textarea')]
        .filter(visible)
        .filter(el => !(el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || el.getAttribute('title') || el.getAttribute('placeholder'))
          && !(el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`))
          && !el.closest('label'))
        .map(el => el.outerHTML.slice(0, 120));
      const main = document.querySelector('main');
      return {
        unlabeledButtons,
        unlabeledInputs,
        overflowX: document.documentElement.scrollWidth - window.innerWidth,
        mainOverflowX: main ? main.scrollWidth - main.clientWidth : 0,
      };
    });

    expect(issues.unlabeledButtons, `${route} has unlabeled buttons`).toEqual([]);
    expect(issues.unlabeledInputs, `${route} has unlabeled inputs`).toEqual([]);
    expect(issues.overflowX, `${route} overflows horizontally`).toBeLessThanOrEqual(1);
    expect(issues.mainOverflowX, `${route} main overflows horizontally`).toBeLessThanOrEqual(1);
  }

  expect(pageErrors).toEqual([]);
});

test('settings tabs wrap inside the viewport on mobile and desktop', async ({ page }) => {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await page.goto('/settings', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible({ timeout: 15000 });
    const tabMetrics = await page.evaluate(() => {
      const tabs = [...document.querySelectorAll('[role="tablist"][aria-label="Settings sections"] button')];
      return {
        count: tabs.length,
        maxRight: Math.max(...tabs.map(tab => tab.getBoundingClientRect().right)),
        viewportWidth: window.innerWidth,
        overflowX: document.documentElement.scrollWidth - window.innerWidth,
      };
    });
    expect(tabMetrics.count).toBeGreaterThanOrEqual(8);
    expect(tabMetrics.maxRight).toBeLessThanOrEqual(tabMetrics.viewportWidth + 1);
    expect(tabMetrics.overflowX).toBeLessThanOrEqual(1);
  }
});
