import { readFile } from 'node:fs/promises';
import { test, expect } from '../fixtures/isolated-test';
import { readNotes } from '../fixtures/note-responses';
import { readReplica } from '../fixtures/replica';

test('a retired image draft recovers later text and available bytes on retry', async ({ page, context, request }) => {
  await page.goto('/'); await expect(page.getByRole('button', { name: 'Synced', exact: true })).toBeVisible();
  let arrive!: () => void, release!: () => void;
  const arrived = new Promise<void>(resolve => {arrive = resolve;});
  const resume = new Promise<void>(resolve => {release = resolve;});
  await page.route('**/api/notes/*', async route => {arrive(); await resume; await route.continue();}, { times: 1 });
  await page.locator('input[type=file]').last().setInputFiles('tests/fixtures/image.jpg');
  await page.getByRole('textbox', { name: 'Title' }).fill('Unsynced image');
  await page.getByRole('button', { name: 'Close note', exact: true }).click(); await arrived;
  const b = await context.newPage(), editor = await context.newPage();
  // A temporary server read failure must not be classified as absent bytes.
  await page.route('**/api/images/*', route => route.fulfill({ status: 503 }));
  try {
    for (const tab of [b, editor]) {
      await tab.route('**/api/notes/*', route => route.request().method() === 'PUT' ? route.abort() : route.continue());
      await tab.goto('/'); await expect(tab.getByRole('button', { name: 'Open note: Unsynced image' })).toBeVisible();
    }
    await editor.getByRole('button', { name: 'Open note: Unsynced image' }).click();
    await b.getByRole('button', { name: 'Open note: Unsynced image' }).click({ button: 'right' });
    await b.getByRole('menuitem', { name: 'Delete', exact: true }).click();
    const deleted = b.waitForResponse(r => r.request().method() === 'DELETE');
    await b.getByRole('button', { name: 'Delete note', exact: true }).click(); expect((await deleted).status()).toBe(204);
    await b.close();
    await editor.getByRole('textbox', { name: 'Title' }).fill('Later text');
    await editor.getByRole('button', { name: 'Attach an image' }).click();
    await editor.locator('input[type=file]').last().setInputFiles({ name: 'still-here.jpg', mimeType: 'image/jpeg', buffer: await readFile('tests/fixtures/image.jpg') });
    await editor.getByRole('button', { name: 'Close note', exact: true }).click();
    await expect(editor.getByRole('button', { name: 'Open note: Later text' })).toBeVisible(); await editor.close();
  } finally {release();}
  const overview = page.getByTestId('sync-overview');
  await expect(overview).toHaveAttribute('title', 'Sync needs attention');
  expect(await readNotes(request)).toEqual([]);
  expect(await readReplica(page)).toMatchObject({ notes: [{title:'Later text'}], outbox: [{type:'save'}] });
  await page.unroute('**/api/images/*');
  // A throwing IndexedDB read is not a successful read of an absent key.
  await page.evaluate(() => {
    // oxlint-disable-next-line typescript/unbound-method -- delegate to the original receiver
    const get = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (key) {
      if (this.name === 'blobs') {
        IDBObjectStore.prototype.get = get;
        throw new DOMException('Temporary attachment read failure', 'UnknownError');
      }
      return get.call(this, key);
    };
  });
  await overview.click(); await page.getByRole('button', {name:'Sync now'}).click();
  await expect(overview).toHaveAttribute('title','Sync needs attention'); await overview.click();
  await expect(page.getByRole('alert')).toContainText('Temporary attachment read failure');
  expect(await readNotes(request)).toEqual([]);
  await page.getByRole('button', {name:'Sync now'}).click();
  await expect(page.getByRole('button', {name:'Synced', exact:true})).toBeVisible();
  const notes = await readNotes(request); expect(notes).toHaveLength(1);
  const [copy] = notes; expect(copy.title).toBe('Later text (conflict copy)'); expect(copy.body).toContain('image.jpg');
  expect(copy.images.map(i => i.alt)).toEqual(['still-here.jpg']);
  const image = await request.get(copy.images[0].url); expect(image.ok()).toBe(true);
  expect(await image.body()).toEqual(await readFile('tests/fixtures/image.jpg'));
});
