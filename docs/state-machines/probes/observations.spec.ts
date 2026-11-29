import type { APIRequestContext, Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { readReplica } from './replica';
import { test, expect } from '../../../tests/fixtures/isolated-test';
import { readNotes } from '../../../tests/fixtures/note-responses';

// Characterizations, NOT normative regression expectations. All data is local
// to the disposable test server/context. Delays order genuine requests/replies.
async function write(request: APIRequestContext, title: string, id = crypto.randomUUID(), expectedVersion = 0) {
  const payload = { id, title, body: '', pinned: false, color: 'paper', expectedVersion, retainedImageIds: [] };
  expect((await request.put(`/api/notes/${id}`, { multipart: { payload: JSON.stringify(payload) } })).ok()).toBe(true);
  return id;
}
const synced = (p: Page) => expect(p.getByRole('button', { name: 'Synced', exact: true })).toBeVisible();
const card = (p: Page, title: string) => p.getByRole('button', { name: `Open note: ${title}`, exact: true });
async function open(p: Page) { await p.goto('/'); await synced(p); }
async function close(p: Page) {
  await p.getByRole('button', { name: 'Close note', exact: true }).click();
  await expect(p.locator('dialog[open]')).toHaveCount(0);
}
async function change(p: Page, title: string) {
  await p.getByRole('textbox', { name: 'Title', exact: true }).fill(title); await close(p);
}
function barrier() {
  let signal!: () => void, release!: () => void;
  const arrived = new Promise<void>(resolve => { signal = resolve; });
  const resume = new Promise<void>(resolve => { release = resolve; });
  return { arrived, release, hold: async () => { signal(); await resume; } };
}
async function pull(p: Page) {
  await p.getByTestId('sync-overview').click(); await p.getByRole('button', { name: 'Sync now' }).click();
}

test('sign-out can clear a checkpoint made after the empty queue check', async ({ page, context }) => {
  const b = await context.newPage(); await open(page); await open(b);
  const wait = barrier();
  await page.route('**/api/auth/logout', async route => {
    const response = await route.fetch(); await wait.hold(); await route.fulfill({ response });
  });
  try {
    await page.getByRole('button', { name: 'Sign out' }).click(); await wait.arrived;
    await context.setOffline(true);
    await b.getByRole('button', { name: 'New note' }).click(); await change(b, 'Not uploaded');
    await expect(card(b, 'Not uploaded')).toBeVisible();
    expect(await readReplica(b)).toMatchObject({ notes: [{ title: 'Not uploaded' }], outbox: [{ type: 'save' }] });
    await b.close();
  } finally { wait.release(); }
  await expect(page.getByRole('heading', { name: 'Shelf is offline' })).toBeVisible();
  await context.setOffline(false); await page.reload();
  await page.getByRole('textbox', { name: 'Password', exact: true }).fill('correct horse battery staple');
  await page.getByRole('button', { name: 'Open Shelf', exact: true }).click(); await synced(page);
  await expect(card(page, 'Not uploaded')).toHaveCount(0); expect(await readNotes(page.request)).toEqual([]);
});

test('an older pull overwrites a newer acknowledged local note but not the server', async ({ page, context, request }) => {
  await write(request, 'Old'); const b = await context.newPage(); await open(page); await open(b);
  const wait = barrier();
  await page.route('**/api/notes', async route => { const response = await route.fetch(); await wait.hold(); await route.fulfill({ response }); }, { times: 1 });
  try {
    await pull(page); await wait.arrived;
    await card(b, 'Old').click(); await change(b, 'New'); await synced(b);
    expect(await readReplica(b)).toMatchObject({ notes: [{ title: 'New', version: 2 }], outbox: [] }); await b.close();
  } finally { wait.release(); }
  await synced(page);
  expect(await readReplica(page)).toMatchObject({ notes: [{ title: 'Old', version: 1 }], outbox: [] });
  await card(page, 'Old').click();
  await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue('Old');
  expect((await readNotes(request)).map(n => n.title)).toEqual(['New']);
});

test('delete conflict drops a subsequent checkpoint from a second editor', async ({ page, context, request }) => {
  const id = await write(request, 'Initial'); const b = await context.newPage(); await open(page); await open(b);
  await card(b, 'Initial').click(); await b.route(/\/api\/notes/, route => route.abort('internetdisconnected'));
  await write(request, 'Remote', id, 1);
  const wait = barrier(); let status = 0;
  await page.route(`**/api/notes/${id}`, async route => { const response = await route.fetch(); status = response.status(); await wait.hold(); await route.fulfill({ response }); }, { times: 1 });
  try {
    await card(page, 'Initial').click({ button: 'right' }); await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
    await page.getByRole('button', { name: 'Delete note', exact: true }).click(); await wait.arrived; expect(status).toBe(409);
    await change(b, 'Newest'); await expect(card(b, 'Newest')).toBeVisible();
    expect(await readReplica(b)).toMatchObject({ notes: [{ title: 'Newest' }], outbox: [{ type: 'save' }] }); await b.close();
  } finally { wait.release(); }
  await synced(page); await expect(card(page, 'Remote')).toBeVisible(); await expect(card(page, 'Newest')).toHaveCount(0);
  expect((await readNotes(request)).map(n => n.title)).toEqual(['Remote']);
});

test('an acknowledged content save restores its send-time order', async ({ page, request }) => {
  await write(request, 'B'); const id = await write(request, 'A'); await open(page);
  const wait = barrier();
  await page.route(`**/api/notes/${id}`, async route => { const response = await route.fetch(); await wait.hold(); await route.fulfill({ response }); }, { times: 1 });
  try {
    await card(page, 'A').click(); await change(page, 'Edited A'); await wait.arrived;
    await card(page, 'Edited A').press('ArrowDown'); await expect(page.locator('[data-note-id]').first()).toHaveAccessibleName('Open note: B');
    await expect.poll(async () => (await readReplica(page)).order?.token).toBeTruthy();
    expect((await readReplica(page)).notes.sort((a,b) => a.position - b.position).map(n => n.title)).toEqual(['B','Edited A']);
  } finally { wait.release(); }
  await synced(page); expect((await readNotes(request)).map(n => n.title)).toEqual(['Edited A', 'B']);
});

test('local-first empty note is rejected on its first upload', async ({ page, context, request }) => {
  await open(page); await context.setOffline(true);
  await page.getByRole('button', { name: 'New note' }).click(); await change(page, 'Before clearing');
  await card(page, 'Before clearing').click(); await change(page, '');
  const put = page.waitForResponse(r => r.request().method() === 'PUT' && r.url().includes('/api/notes/'));
  await context.setOffline(false); expect((await put).status()).toBe(400);
  await expect(page.getByTestId('note-card-sync')).toHaveText('Sync failed'); expect(await readNotes(request)).toEqual([]);
});

test('reloading a checkpointed share before closing creates a second note', async ({ page, request }) => {
  await open(page); await page.evaluate(() => navigator.serviceWorker.ready); await page.reload();
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  const url = await page.evaluate(async bytes => {
    const form = new FormData(); form.append('images', new File([Uint8Array.from(bytes)], 'once.jpg', { type: 'image/jpeg' }));
    return (await fetch('/share-target', { method: 'POST', body: form })).url;
  }, [...await readFile('tests/fixtures/image.jpg')]);
  await page.goto(url); await expect.poll(async () => (await readNotes(request)).length).toBe(1);
  await expect(page.getByTestId('note-save-status')).toHaveText('Saved'); await page.reload();
  await expect.poll(async () => (await readNotes(request)).map(n => n.images[0]?.alt)).toEqual(['once.jpg', 'once.jpg']);
});
