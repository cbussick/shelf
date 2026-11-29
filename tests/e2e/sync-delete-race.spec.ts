import { test, expect } from '../fixtures/isolated-test';

import { readNotes } from '../fixtures/note-responses';

for (const laterEdit of [false, true]) {
  test(`delete reaches the server before first create: ${laterEdit ? 'keep later typing as a copy' : 'keep the note deleted'}`, async ({ page, context, request }) => {
    await page.goto('/'); await expect(page.getByRole('button', { name: 'Synced', exact: true })).toBeVisible();
    let arrive!: () => void, release!: () => void;
    const arrived = new Promise<void>(resolve => {arrive = resolve;});
    const resume = new Promise<void>(resolve => {release = resolve;});
    await page.route('**/api/notes/*', async route => {arrive(); await resume; await route.continue();}, { times: 1 });
    await page.getByRole('button', { name: 'New note' }).click();
    await page.getByRole('textbox', { name: 'Title' }).fill('Doomed');
    await page.getByRole('button', { name: 'Close note', exact: true }).click(); await arrived;
    const b = await context.newPage();
    const c = laterEdit ? await context.newPage() : undefined;
    let originalId: string | null = null;
    try {
      for (const tab of c ? [b, c] : [b]) {
        // Neither reader should upload A's still-queued first create.
        await tab.route('**/api/notes/*', route => route.request().method() === 'PUT' ? route.abort() : route.continue());
        await tab.goto('/'); await expect(tab.getByRole('button', { name: 'Open note: Doomed' })).toBeVisible();
      }
      if (c) {await c.getByRole('button', { name: 'Open note: Doomed' }).click();}
      originalId = await b.locator('[data-note-id]').getAttribute('data-note-id');
      await b.getByRole('button', { name: 'Open note: Doomed' }).click({ button: 'right' });
      await b.getByRole('menuitem', { name: 'Delete', exact: true }).click();
      const deleted = b.waitForResponse(r => r.request().method() === 'DELETE');
      await b.getByRole('button', { name: 'Delete note', exact: true }).click();
      expect((await deleted).status()).toBe(204); await expect(b.getByRole('button', { name: 'Synced', exact: true })).toBeVisible();
      expect(await readNotes(request)).toEqual([]);
      if (c) {
        await c.getByRole('textbox', { name: 'Title' }).fill('Later typing');
        await c.getByRole('button', { name: 'Close note', exact: true }).click();
        await expect(c.getByRole('button', { name: 'Open note: Later typing' })).toBeVisible(); await c.close();
      }
      await b.close();
    } finally {release();}
    await expect(page.getByRole('button', { name: 'Synced', exact: true })).toBeVisible();
    const notes = await readNotes(request);
    expect(notes.map(n => n.title)).toEqual(laterEdit ? ['Later typing (conflict copy)'] : []);
    expect(notes.map(n => n.id)).not.toContain(originalId);
    await expect(page.locator('[data-note-id]')).toHaveCount(notes.length);
  });
}

test('sync recovers after creating and deleting a note offline', async ({ page, context }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Synced', exact: true })).toBeVisible();
  await context.setOffline(true);
  await page.getByRole('button', { name: 'New note' }).click();
  await page.getByRole('textbox', { name: 'Title' }).fill('Offline throwaway');
  await page.getByRole('button', { name: 'Close note' }).click();
  await page.getByRole('button', { name: 'Open note: Offline throwaway', exact: true }).click();
  await page.getByRole('button', { name: 'Delete note', exact: true }).click();
  await page.getByRole('dialog', { name: 'Delete this note?' }).getByRole('button', { name: 'Delete note' }).click();
  await expect(page.getByRole('button', { name: 'Open note: Offline throwaway', exact: true })).toHaveCount(0);
  const deletion = page.waitForResponse(response => response.request().method() === 'DELETE');
  await context.setOffline(false);
  expect((await deletion).status()).toBe(204);
  await expect(page.getByRole('button', { name: 'Synced', exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Synced', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open note: Offline throwaway', exact: true })).toHaveCount(0);
});

test('deleting a newly saved note during sync does not resurrect it', async ({ page }) => {
  const title = `Delete race ${crypto.randomUUID()}`;
  let releaseFirstSave!: () => void;
  let serverSaved!: () => void;
  const saved = new Promise<void>(resolve => { serverSaved = resolve; });
  const release = new Promise<void>(resolve => { releaseFirstSave = resolve; });
  let first = true;
  await page.route('**/api/notes/*', async route => {
    if (!first || route.request().method() !== 'PUT') {return route.continue();}
    first = false;
    const response = await route.fetch();
    serverSaved();
    await release;
    await route.fulfill({ response });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'New note' }).click();
  await page.getByRole('textbox', { name: 'Title' }).fill(title);
  await page.getByRole('button', { name: 'Close note' }).click();
  await expect(page.getByRole('button', { name: `Open note: ${title}` })).toBeVisible();
  await saved;
  await page.getByRole('button', { name: `Open note: ${title}` }).click();
  await page.getByRole('button', { name: 'Delete note' }).click();
  await page.getByRole('dialog', { name: 'Delete this note?' }).getByRole('button', { name: 'Delete note' }).click();
  await expect(page.getByRole('button', { name: `Open note: ${title}` })).toHaveCount(0);
  const acknowledged = page.waitForResponse(response => response.request().method() === 'PUT' && /\/api\/notes\/[^/]+$/.test(response.url()));
  const pulled = page.waitForResponse(response => response.request().method() === 'GET' && response.url().endsWith('/api/notes'));
  releaseFirstSave();
  await acknowledged;
  await pulled;
  await expect(page.getByRole('button', { name: `Open note: ${title}` })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Synced', exact: true })).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole('button', { name: `Open note: ${title}` })).toHaveCount(0);
});
