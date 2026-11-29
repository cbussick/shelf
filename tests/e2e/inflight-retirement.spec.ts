import { readFile } from 'node:fs/promises';
import { test, expect } from '../fixtures/isolated-test';
import { readNotes } from '../fixtures/note-responses';
import { readReplica } from '../fixtures/replica';

test.use({ serviceWorkers: 'block' });
function gate() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}

test('an offline checkpoint keeps the image when the same-device guarded DELETE is already on the wire', async ({ page, context, request }) => {
  const bytes = await readFile('tests/fixtures/image.jpg');
  await page.goto('/'); await expect(page.getByRole('button', { name: 'Synced', exact: true })).toBeVisible();
  const created = gate(), reply = gate(), dispatched = gate(), deliver = gate();
  await page.route('**/api/notes/*', async route => {
    const response = await route.fetch(); expect(response.status()).toBe(201);
    created.release(); await reply.wait; await route.fulfill({ response });
  }, { times: 1 });
  await page.locator('input[type=file]').last().setInputFiles('tests/fixtures/image.jpg');
  await page.getByRole('textbox', { name: 'Title' }).fill('Pending first create');
  await page.getByRole('button', { name: 'Close note', exact: true }).click(); await created.wait;
  const [original] = await readNotes(request);
  const deleter = await context.newPage(), editor = await context.newPage();
  try {
    for (const tab of [deleter, editor]) {
      await tab.route('**/api/notes/*', r => r.request().method() === 'PUT' ? r.abort() : r.continue());
      await tab.goto('/'); await expect(tab.getByRole('button', { name: 'Open note: Pending first create' })).toBeVisible();
    }
    await editor.getByRole('button', { name: 'Open note: Pending first create' }).click();
    await deleter.route(`**/api/notes/${original.id}`, async route => {
      if (route.request().method() === 'DELETE' && route.request().postDataJSON().expectedVersion === 1) {
        dispatched.release(); await deliver.wait;
      }
      await route.fallback();
    });
    // A temporary failure before destructive dispatch must keep the delete retryable.
    const photo = `**${original.images[0].url}`;
    await deleter.route(photo, route => route.fulfill({ status: 503 }));
    await deleter.getByRole('button', { name: 'Open note: Pending first create' }).click({ button: 'right' });
    await deleter.getByRole('menuitem', { name: 'Delete', exact: true }).click();
    await deleter.getByRole('button', { name: 'Delete note', exact: true }).click();
    const overview = deleter.getByTestId('sync-overview'); await expect(overview).toHaveAttribute('title', 'Sync needs attention');
    expect((await readReplica(deleter)).outbox).toEqual([{ type: 'delete' }]);
    await deleter.unroute(photo); await overview.click(); await deleter.getByRole('button', { name: 'Sync now' }).click(); await dispatched.wait;
    await editor.route('**/api/**', route => route.abort('internetdisconnected'));
    await editor.getByRole('textbox', { name: 'Title' }).fill('Keep this image');
    await editor.getByRole('button', { name: 'Close note', exact: true }).click();
    await expect.poll(async () => (await readReplica(editor)).notes.map(n => n.title)).toEqual(['Keep this image']);
    await editor.close();
    const image = await request.get(original.images[0].url); expect(image.status()).toBe(200); expect(await image.body()).toEqual(bytes);
    const retired = deleter.waitForResponse(r => r.request().method() === 'DELETE' && r.request().postDataJSON().expectedVersion === 1);
    deliver.release(); expect((await retired).status()).toBe(204); await deleter.close();
  } finally {deliver.release(); reply.release();}
  await page.getByTestId('sync-overview').click(); await page.getByRole('button', { name: 'Sync now' }).click();
  await expect(page.getByRole('button', { name: 'Synced', exact: true })).toBeVisible();
  const notes = await readNotes(request); expect(notes).toHaveLength(1);
  const [fork] = notes; expect(fork.id).not.toBe(original.id); expect(fork.title).toContain('Keep this image');
  expect(fork.body).toBe(''); expect(fork.images).toHaveLength(1);
  expect(await (await request.get(fork.images[0].url)).body()).toEqual(bytes);
  expect((await readReplica(page)).outbox).toEqual([]);
});
