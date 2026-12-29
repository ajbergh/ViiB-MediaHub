import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

// Browser-only fixture: every API request fails, exercising offline/empty states.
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

test('settings and search have no serious/critical axe violations', async ({ page }) => {
  for (const route of ['/settings', '/search']) {
    await page.goto(route, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('main')).toBeVisible({ timeout: 15000 });
    await expect(page.locator('[data-app-loading]')).toHaveCount(0, { timeout: 15000 });
    const results = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa'])
      .analyze();
    const severe = results.violations
      .filter(violation => violation.impact === 'serious' || violation.impact === 'critical')
      .map(violation => ({
        id: violation.id,
        impact: violation.impact,
        help: violation.help,
        targets: violation.nodes.slice(0, 5).map(node => ({ target: node.target, html: node.html })),
      }));
    expect(severe, `${route} serious/critical axe violations: ${JSON.stringify(severe)}`).toEqual([]);
  }
});

test('settings tabs support roving focus and arrow-key navigation', async ({ page }) => {
  await page.goto('/settings', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible({ timeout: 15000 });
  await expect(page.locator('[data-app-loading]')).toHaveCount(0, { timeout: 15000 });

  const libraryTab = page.getByRole('tab', { name: 'Library Sources' });
  await expect(libraryTab).toHaveAttribute('tabindex', '0');
  await expect(page.getByRole('tab', { name: 'Library Operations' })).toHaveAttribute('tabindex', '-1');
  await libraryTab.focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Library Operations' })).toBeFocused();
  await expect(page.getByRole('tab', { name: 'Library Operations' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', 'settings-tab-health');

  await page.keyboard.press('End');
  await expect(page.getByRole('tab', { name: 'System & Logs' })).toBeFocused();
  await expect(page.getByRole('tab', { name: 'System & Logs' })).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Home');
  await expect(page.getByRole('tab', { name: 'Library Sources' })).toBeFocused();
  await expect(page.getByRole('tab', { name: 'Library Sources' })).toHaveAttribute('aria-selected', 'true');
});

test('settings search navigates to matching sections', async ({ page }) => {
  await page.goto('/settings', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible({ timeout: 15000 });
  await page.getByRole('textbox', { name: 'Search settings' }).fill('equalizer');
  await page.getByRole('button', { name: /Playback & Audio/ }).click();
  await expect(page.getByRole('tab', { name: 'Playback & Audio' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tab', { name: 'Playback & Audio' })).toBeFocused();
  await expect(page.getByRole('textbox', { name: 'Search settings' })).toHaveValue('');
});

test('search result tabs support arrow-key navigation', async ({ page }) => {
  await page.goto('/search', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'Search', exact: true })).toBeVisible({ timeout: 15000 });
  await page.getByRole('searchbox', { name: 'Search library' }).fill('jazz');
  const allTab = page.getByRole('tab', { name: /^All/ });
  await expect(allTab).toBeVisible({ timeout: 15000 });
  await allTab.focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: /^Tracks/ })).toBeFocused();
  await expect(page.getByRole('tab', { name: /^Tracks/ })).toHaveAttribute('aria-selected', 'true');
});
