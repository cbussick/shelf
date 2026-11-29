import { test, expect } from '../fixtures/isolated-test';
import { readNotes } from '../fixtures/note-responses';

for (const action of ['edit', 'delete'] as const) {
  test(`a stale offline Pin preserves another tab’s ${action}`, async ({ page, context, request }) => {
    const id = crypto.randomUUID();
    expect((await request.put(`/api/notes/${id}`, { multipart: { payload: JSON.stringify({
      id, title: 'Witness', body: 'old', pinned: false, color: 'paper', expectedVersion: 0, retainedImageIds: [],
    }) } })).status()).toBe(201);
    const other = await context.newPage();
    for (const tab of [page, other]) {
      await tab.goto('/');
      await expect(tab.getByRole('button', { name: 'Synced', exact: true })).toBeVisible();
    }
    await context.setOffline(true);
    const card = page.getByRole('button', { name: 'Open note: Witness', exact: true });
    await card.click({ button: 'right' });
    await other.getByRole('button', { name: 'Open note: Witness', exact: true }).click();
    // Closing the editor acknowledges IDB, not the transport. Keep the tab
    // alive until its offline upload has actually failed before closing it.
    const offlineUpload = other.waitForEvent('requestfailed', r => r.url().endsWith(`/api/notes/${id}`) && r.method() === (action === 'edit' ? 'PUT' : 'DELETE'));
    if (action === 'edit') {
      await other.getByRole('textbox', { name: 'Note', exact: true }).fill('Keep my edit');
      await other.getByRole('button', { name: 'Close note', exact: true }).click();
    } else {
      await other.getByRole('button', { name: 'Delete note', exact: true }).click();
      await other.getByRole('dialog', { name: 'Delete this note?' }).getByRole('button', { name: 'Delete note' }).click();
    }
    await expect(other.getByRole('dialog', { name: 'Edit note', exact: true })).not.toBeVisible();
    await offlineUpload; await other.close();
    expect((await readNotes(request)).map(note => [note.id, note.version, note.body])).toEqual([[id, 1, 'old']]);
    await page.getByRole('menuitem', { name: 'Pin', exact: true }).click();
    if (action === 'edit') {
      await expect(page.getByRole('heading', { name: 'Pinned', exact: true })).toBeVisible();
      await card.click();
      await expect(page.getByRole('textbox', { name: 'Note', exact: true })).toHaveText('Keep my edit');
      await page.getByRole('button', { name: 'Close note', exact: true }).click();
    } else { await expect(card).toHaveCount(0); }
    await context.setOffline(false);
    await expect(page.getByRole('button', { name: 'Synced', exact: true })).toBeVisible();
    expect((await readNotes(request)).map(note => [note.id, note.body.trimEnd(), note.pinned])).toEqual(action === 'edit' ? [[id, 'Keep my edit', true]] : []);
  });
}
