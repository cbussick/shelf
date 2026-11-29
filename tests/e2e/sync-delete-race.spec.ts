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

test('a newer checkpoint before delete dispatch keeps both retirement and later text', async ({ page, context, request }) => {
  await page.goto('/'); await expect(page.getByRole('button', {name:'Synced', exact:true})).toBeVisible();
  let arrived!: () => void, release!: () => void;
  const sent = new Promise<void>(r => {arrived = r;}), resume = new Promise<void>(r => {release = r;});
  await page.route('**/api/notes/*', async route => {arrived(); await resume; await route.continue();}, {times:1});
  await page.getByRole('button', {name:'New note'}).click(); await page.getByRole('textbox', {name:'Title'}).fill('First');
  await page.getByRole('button', {name:'Close note', exact:true}).click(); await sent;
  const b = await context.newPage(), c = await context.newPage();
  const original = await page.locator('[data-note-id]').getAttribute('data-note-id');
  try {
    for (const p of [b,c]) {
      await p.route('**/api/notes/*', r => r.abort()); await p.goto('/');
      await expect(p.getByRole('button', {name:'Open note: First'})).toBeVisible();
    }
    await c.getByRole('button', {name:'Open note: First'}).click();
    await b.getByRole('button', {name:'Open note: First'}).click({button:'right'}); await b.getByRole('menuitem', {name:'Delete',exact:true}).click();
    const blocked = b.waitForEvent('requestfailed', r => r.method() === 'DELETE');
    await b.getByRole('button', {name:'Delete note',exact:true}).click(); await blocked; await b.close();
    await c.getByRole('textbox', {name:'Title'}).fill('Later'); await c.getByRole('button', {name:'Close note',exact:true}).click();
    await expect(c.getByRole('button', {name:'Open note: Later'})).toBeVisible(); await c.close();
    expect(await readNotes(request)).toEqual([]);
  } finally {release();}
  await page.getByTestId('sync-overview').click(); await page.getByRole('button', {name:'Sync now'}).click();
  await expect(page.getByRole('button', {name:'Synced',exact:true})).toBeVisible();
  const notes = await readNotes(request); expect(notes.map(n => n.title)).toEqual(['Later (conflict copy)']);
  expect(notes[0].id).not.toBe(original);
});

for (const delivery of ['own create', 'remote edit before delete', 'remote edit before retry', 'different creation at v1'] as const) {
  test(`cross-tab delete while first create reply is held: ${delivery}`, async ({ page, context, request }) => {
    await page.goto('/'); await expect(page.getByRole('button', { name: 'Synced', exact: true })).toBeVisible();
    let release!: () => void, arrive!: () => void;
    const resume = new Promise<void>(resolve => {release = resolve;});
    const arrived = new Promise<void>(resolve => {arrive = resolve;});
    await page.route('**/api/notes/*', async route => {
      const reply = await route.fetch(); expect(reply.status()).toBe(201);
      arrive(); await resume; await route.fulfill({ response: reply });
    }, { times: 1 });
    await page.getByRole('button', { name: 'New note' }).click();
    await page.getByRole('textbox', { name: 'Title' }).fill('Created here');
    await page.getByRole('button', { name: 'Close note', exact: true }).click(); await arrived;
    const [first] = await readNotes(request);
    try {
      const b = await context.newPage(); await b.route('**/api/notes/*', r => r.request().method() === 'PUT' ? r.abort() : r.continue());
      await b.goto('/'); const card = b.getByRole('button', { name: 'Open note: Created here' }); await expect(card).toBeVisible();
      const editRemotely = async () => {
        const reply = await request.put(`/api/notes/${first.id}`, { multipart: { payload: JSON.stringify({ ...first, title: 'Remote v2', expectedVersion: 1, retainedImageIds: [] }) } });
        expect(reply.status()).toBe(200);
      };
      if (delivery === 'remote edit before delete') {await editRemotely();}
      if (delivery === 'remote edit before retry' || delivery === 'different creation at v1') {
        let deletes = 0;
        await b.route(`**/api/notes/${first.id}`, async r => {
          if (r.request().method() === 'DELETE' && ++deletes === 2) {
            if (delivery === 'different creation at v1') {
              expect((await request.delete(`/api/notes/${first.id}`, { data: { expectedVersion: 1 } })).status()).toBe(204);
              expect((await request.put(`/api/notes/${first.id}`, { multipart: { payload: JSON.stringify({ ...first, createId: crypto.randomUUID(), expectedVersion: 0, title: 'Replacement', body: 'Independent v1', retainedImageIds: [] }) } })).status()).toBe(201);
            } else {await editRemotely();}
          }
          await r.fallback();
        });
      }
      await card.click({ button: 'right' }); await b.getByRole('menuitem', { name: 'Delete', exact: true }).click();
      const firstDelete = b.waitForResponse(r => r.request().method() === 'DELETE');
      await b.getByRole('button', { name: 'Delete note', exact: true }).click();
      expect((await firstDelete).status()).toBe(409); // A version mismatch is never a successful delete.
      await expect(b.getByRole('button', { name: 'Synced', exact: true })).toBeVisible(); await b.close();
    } finally {release();}
    await expect(page.getByRole('button', { name: 'Synced', exact: true })).toBeVisible();
    const notes = await readNotes(request);
    expect(notes.map(n => [n.id,n.title])).toEqual(delivery === 'own create' ? [] : [[first.id, delivery === 'different creation at v1' ? 'Replacement' : 'Remote v2']]);
    await expect(page.locator('[data-note-id]')).toHaveCount(delivery === 'own create' ? 0 : 1);
    if (delivery === 'different creation at v1') {
      expect(notes[0]).toMatchObject({ version: 1, body: 'Independent v1' });
      // A rejected retirement must not even have planted a tombstone.
      expect((await request.delete(`/api/notes/${first.id}`, { data: { expectedVersion: 1 } })).status()).toBe(204);
      expect((await request.put(`/api/notes/${first.id}`, { multipart: { payload: JSON.stringify({ ...first, expectedVersion: 0, retainedImageIds: [] }) } })).status()).toBe(201);
    }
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
