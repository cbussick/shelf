import type { APIRequestContext, Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { readReplica } from '../fixtures/replica';
import { test, expect } from '../fixtures/isolated-test';
import { readNotes } from '../fixtures/note-responses';

// Each case uses a disposable server. Barriers delay genuine HTTP replies.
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

test('sign-out stops admitting edits before the network round trip', async ({ page, request }) => {
  await write(request, 'Original'); await open(page);
  const box = await card(page, 'Original').boundingBox(); expect(box).not.toBeNull();
  const wait = barrier();
  await page.route('**/api/auth/logout', async route => {
    const response = await route.fetch(); await wait.hold(); await route.fulfill({ response });
  });
  try {
    await page.getByRole('button', { name: 'Sign out' }).click(); await wait.arrived;
    await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.keyboard.press('n'); // A document shortcut must respect the same guard.
    await expect(page.getByRole('textbox', { name: 'Title', exact: true })).toHaveCount(0);
  } finally {wait.release();}
  await expect(page.getByRole('textbox', { name: 'Password', exact: true })).toBeVisible();
});

test('sign-out preserves a checkpoint made after the empty queue check', async ({ page, context }) => {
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
  await expect(page.getByRole('heading', { name: 'Your notes' })).not.toBeVisible();
  await context.setOffline(false); await page.reload();
  await page.getByRole('textbox', { name: 'Password', exact: true }).fill('correct horse battery staple');
  await page.getByRole('button', { name: 'Open Shelf', exact: true }).click(); await synced(page);
  await expect(card(page, 'Not uploaded')).toBeVisible(); expect((await readNotes(page.request)).map(n => n.title)).toEqual(['Not uploaded']);
});

test('a failed later pull cannot suppress a successful list and report Synced', async ({ page, context, request }) => {
  const id = await write(request, 'Old');
  const b = await context.newPage(); await open(page); await open(b);
  await write(request, 'New', id, 1);
  const wait = barrier();
  await page.route('**/api/notes', async route => {
    const response = await route.fetch(); expect(response.ok()).toBe(true);
    await wait.hold(); await route.fulfill({ response });
  }, { times: 1 });
  try {
    await pull(page); await wait.arrived;
    await b.route('**/api/notes', route => route.abort('internetdisconnected'));
    await pull(b); await expect(b.getByTestId('sync-overview')).toHaveAttribute('title', 'Offline');
  } finally {wait.release();}
  await synced(page);
  expect((await readReplica(page)).notes.map(n => n.title)).toEqual(['New']);
  await expect(card(page, 'New')).toBeVisible();
});

test('an older pull cannot roll back a newer acknowledged note', async ({ page, context, request }) => {
  await write(request, 'Old'); const b = await context.newPage(); await open(page); await open(b);
  const wait = barrier();
  await page.route('**/api/notes', async route => { const response = await route.fetch(); await wait.hold(); await route.fulfill({ response }); }, { times: 1 });
  try {
    await pull(page); await wait.arrived;
    await card(b, 'Old').click(); await change(b, 'New'); await synced(b);
    expect(await readReplica(b)).toMatchObject({ notes: [{ title: 'New', version: 2 }], outbox: [] }); await b.close();
  } finally { wait.release(); }
  await synced(page);
  expect(await readReplica(page)).toMatchObject({ notes: [{ title: 'New', version: 2 }], outbox: [] });
  await card(page, 'New').click();
  await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue('New');
  expect((await readNotes(request)).map(n => n.title)).toEqual(['New']);
});

test('delete conflict preserves both the remote note and the subsequent local edit', async ({ page, context, request }) => {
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
  await synced(page); await expect(card(page, 'Remote')).toBeVisible(); await expect(card(page, 'Newest (conflict copy)')).toBeVisible();
  expect((await readNotes(request)).map(n => n.title).sort()).toEqual(['Newest (conflict copy)', 'Remote']);
});

test('a content acknowledgement preserves a move made during upload', async ({ page, request }) => {
  await write(request, 'B'); const id = await write(request, 'A'); await open(page);
  const wait = barrier();
  await page.route(`**/api/notes/${id}`, async route => { const response = await route.fetch(); await wait.hold(); await route.fulfill({ response }); }, { times: 1 });
  try {
    await card(page, 'A').click(); await change(page, 'Edited A'); await wait.arrived;
    await card(page, 'Edited A').press('ArrowDown'); await expect(page.locator('[data-note-id]').first()).toHaveAccessibleName('Open note: B');
    await expect.poll(async () => (await readReplica(page)).order?.token).toBeTruthy();
    expect((await readReplica(page)).notes.sort((a,b) => a.position - b.position).map(n => n.title)).toEqual(['B','Edited A']);
  } finally { wait.release(); }
  await synced(page); expect((await readNotes(request)).map(n => n.title)).toEqual(['B', 'Edited A']);
});

test('overlapping uploads from two tabs finish with the later board intent', async ({ page, context, request }) => {
  for (const title of ['C', 'B', 'A']) {await write(request, title);}
  const b = await context.newPage(); await open(page); await open(b);
  const wait = barrier();
  await page.route('**/api/notes/order', async route => {await wait.hold(); await route.continue();}, { times: 1 });
  try {
    await card(page, 'A').press('ArrowDown'); await wait.arrived; // BAC, request not delivered yet.
    const bFinished = b.waitForResponse(r => r.url().endsWith('/api/notes') && r.request().method() === 'GET');
    await card(b, 'B').press('ArrowDown'); await bFinished; // ACB, B completed its upload opportunity.
    await expect(b.locator('[data-note-id]').nth(1)).toHaveAccessibleName('Open note: C');
  } finally { wait.release(); }
  await pull(page); await synced(page);
  expect((await readNotes(request)).map(n => n.title)).toEqual(['A', 'C', 'B']);
});

for (const mutation of ['create', 'delete'] as const) {
  test(`a delayed list cannot undo an acknowledged ${mutation}`, async ({ page, context, request }) => {
    if (mutation === 'delete') {await write(request, 'Survivor?');}
    const b = await context.newPage(); await open(page); await open(b);
    const wait = barrier();
    await page.route('**/api/notes', async route => {const response = await route.fetch(); await wait.hold(); await route.fulfill({ response });}, { times: 1 });
    try {
      await pull(page); await wait.arrived;
      if (mutation === 'create') {await b.getByRole('button', { name: 'New note' }).click(); await change(b, 'Survivor?');}
      else {
        await card(b, 'Survivor?').click({ button: 'right' }); await b.getByRole('menuitem', { name: 'Delete', exact: true }).click();
        await b.getByRole('button', { name: 'Delete note', exact: true }).click();
      }
      await synced(b); await b.close();
    } finally {wait.release();}
    await synced(page);
    await expect(card(page, 'Survivor?')).toHaveCount(mutation === 'create' ? 1 : 0);
    expect((await readReplica(page)).notes.map(n => n.title)).toEqual((await readNotes(request)).map(n => n.title));
  });
}

test('a checkpointed note cleared before first upload syncs as an empty note', async ({ page, context, request }) => {
  await open(page); await context.setOffline(true);
  await page.getByRole('button', { name: 'New note' }).click(); await change(page, 'Before clearing');
  await card(page, 'Before clearing').click(); await change(page, '');
  const put = page.waitForResponse(r => r.request().method() === 'PUT' && r.url().includes('/api/notes/'));
  await context.setOffline(false); expect((await put).status()).toBe(201);
  await synced(page); expect((await readNotes(request)).map(n => [n.title,n.body])).toEqual([['','']]);
});

test('reloading a checkpointed share before closing reopens the same note', async ({ page, request }) => {
  await open(page); await page.evaluate(() => navigator.serviceWorker.ready); await page.reload();
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  const url = await page.evaluate(async bytes => {
    const form = new FormData(); form.append('images', new File([Uint8Array.from(bytes)], 'once.jpg', { type: 'image/jpeg' }));
    return (await fetch('/share-target', { method: 'POST', body: form })).url;
  }, [...await readFile('tests/fixtures/image.jpg')]);
  await page.goto(url); await expect.poll(async () => (await readNotes(request)).length).toBe(1);
  await expect(page.getByTestId('note-save-status')).toHaveText('Saved');
  const [first] = await readNotes(request); await page.reload();
  await change(page, 'After replay'); await synced(page);
  expect((await readNotes(request)).map(n => [n.id,n.title,n.images.map(image => image.id)])).toEqual([[first.id,'After replay',first.images.map(image => image.id)]]);
});
