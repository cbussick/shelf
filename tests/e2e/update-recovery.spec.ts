import { readFile, writeFile } from 'node:fs/promises';
import { test, expect } from '../fixtures/isolated-test';

// Like the repo update test, vary ONLY the generated worker in this disposable
// build. Run serially, not concurrently with another suite using the build.
test('ignoring activation then going offline during fallback allows an explicit retry after reconnect', async ({ page, context }) => {
  await page.goto('/'); await page.evaluate(() => navigator.serviceWorker.ready); await page.reload();
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  const path = 'dist/client/sw.js', original = await readFile(path, 'utf8');
  try {
    // Emulate the specific historical compatibility case handled in main.tsx:
    // the waiting worker does not implement SKIP_WAITING. Keep everything else.
    await writeFile(path, `self.addEventListener('message', e => { if (e.data?.type === 'SKIP_WAITING') e.stopImmediatePropagation(); });\n${original}`);
    await page.evaluate(async () => (await navigator.serviceWorker.ready).update());
    const refresh = page.getByRole('button', { name: 'Refresh app' });
    await expect(refresh).toBeVisible(); await refresh.click();
    const applying = page.getByRole('button', { name: 'Refreshing…' });
    await expect(applying).toBeDisabled(); await context.setOffline(true);
    await page.waitForTimeout(3500); // Cross the actual 3s old-worker fallback deadline.
    await context.setOffline(false);
    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(true);
    expect(await page.evaluate(async () => Boolean((await navigator.serviceWorker.getRegistration())?.waiting))).toBe(true);
    await expect(refresh).toBeEnabled();
    await Promise.all([page.waitForEvent('load'), refresh.click()]);
    await expect(page.getByRole('heading', { name: 'Your notes' })).toBeVisible();
  } finally { await writeFile(path, original); }
});
