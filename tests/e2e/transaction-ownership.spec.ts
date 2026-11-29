import type { APIRequestContext, Page } from '@playwright/test';
import { test, expect } from '../fixtures/isolated-test';
import { readNotes } from '../fixtures/note-responses';
import { readReplica } from '../fixtures/replica';

// Force a scheduling gap without inventing data. A's real readonly IDB request
// has a result; delay just the delivery of its success notification to idb.
// Other operations, server replies and all B writes run unmodified.
declare global { interface Window { releaseAuditRead?: () => void } }
async function pauseRead(page: Page, store: string, key?: string) {
  await page.evaluate(({ store, key }) => {
    // Playwright serializes this callback into Chromium; a module helper isn't available there.
    // oxlint-disable-next-line unicorn/consistent-function-scoping
    const pause = (r: IDBRequest) => r.addEventListener('success', event => {
      event.stopImmediatePropagation();
      window.releaseAuditRead = () => { delete window.releaseAuditRead; r.dispatchEvent(new Event('success')); };
    }, { capture: true, once: true });
    if (key !== undefined) {
      // oxlint-disable-next-line typescript/unbound-method -- restore and call with original receiver
      const get = IDBObjectStore.prototype.get;
      IDBObjectStore.prototype.get = function (id) {
        const r = get.call(this, id);
        if (this.name === store && id === key && this.transaction.objectStoreNames.contains(store)) {
          IDBObjectStore.prototype.get = get;
          if (this.transaction.mode === 'readonly') { pause(r); }
          else {
            // Atomic protocol: B can commit *after* the transaction, but before
            // its completion is delivered to A. Never split a real transaction.
            const tx = this.transaction;
            tx.addEventListener('complete', event => {
              event.stopImmediatePropagation();
              window.releaseAuditRead = () => { delete window.releaseAuditRead; tx.dispatchEvent(new Event('complete')); };
            }, { capture: true, once: true });
          }
        }
        return r;
      };
    } else {
      // oxlint-disable-next-line typescript/unbound-method -- restore and call with original receiver
      const getAll = IDBObjectStore.prototype.getAll;
      IDBObjectStore.prototype.getAll = function (...args) {
        const r = getAll.apply(this, args);
        if (this.name === store && this.transaction.mode === 'readonly') { IDBObjectStore.prototype.getAll = getAll; pause(r); }
        return r;
      };
    }
  }, { store, key });
}
const paused = (p: Page) => expect.poll(() => p.evaluate(() => Boolean(window.releaseAuditRead))).toBe(true);
const resume = (p: Page) => p.evaluate(() => window.releaseAuditRead?.());
const card = (p: Page, t: string) => p.getByRole('button', { name: `Open note: ${t}`, exact: true });
const synced = (p: Page) => expect(p.getByRole('button', { name: 'Synced', exact: true })).toBeVisible();
async function seed(r: APIRequestContext, title: string) {
  const id = crypto.randomUUID();
  expect((await r.put(`/api/notes/${id}`, { multipart: { payload: JSON.stringify({ id, title, body: '', color: 'paper', pinned: false, retainedImageIds: [], expectedVersion: 0 }) } })).status()).toBe(201);
  return id;
}
async function ready(...pages: Array<Page>) { for (const page of pages) { await page.goto('/'); await synced(page); } }
async function editAndClose(page: Page) {
  await page.getByRole('textbox', { name: 'Title' }).fill('New');
  await page.getByRole('button', { name: 'Close note', exact: true }).click();
  await expect(card(page, 'New')).toBeVisible(); await expect(page.getByTestId('sync-overview')).toHaveText('1 not synced');
  expect(await readReplica(page)).toMatchObject({ notes: [{ title: 'New' }], outbox: [{ type: 'save' }] });
}
async function deleteFromBoard(p: Page, title: string) {
  await card(p, title).click({ button: 'right' }); await p.getByRole('menuitem', { name: 'Delete', exact: true }).click();
  await p.getByRole('button', { name: 'Delete note', exact: true }).click();
}

test.use({ serviceWorkers: 'block' });

test('delete 204 completion preserves a later save from another editor', async ({ page, context, request }) => {
  const id = await seed(request, 'Old'); const b = await context.newPage(); await ready(page, b);
  await card(b, 'Old').click(); await b.route(/\/api\/notes/, route => route.abort());
  await page.route(`**/api/notes/${id}`, async route => {
    const response = await route.fetch(); expect(response.status()).toBe(204);
    await pauseRead(page, 'outbox', id); await route.fulfill({ response });
  }, { times: 1 });
  try { await deleteFromBoard(page, 'Old'); await paused(page); await editAndClose(b); } finally { await resume(page); }
  await page.getByTestId('sync-overview').click(); await page.getByRole('button', { name: 'Sync now' }).click();
  await synced(page); await expect(card(page,'New (conflict copy)')).toBeVisible();
  expect((await readNotes(request)).map(n => n.title)).toEqual(['New (conflict copy)']);
});

test('order acknowledgement preserves the next reorder token and its move', async ({ page, context, request }) => {
  for (const t of ['C','B','A']) { await seed(request,t); }
  const b = await context.newPage(); await ready(page,b); await b.route(/\/api\/notes/, route => route.abort());
  await page.route('**/api/notes/order', async route => {
    const response = await route.fetch(); expect(response.ok()).toBe(true);
    await pauseRead(page, 'meta', 'pendingOrder'); await route.fulfill({ response });
  }, { times: 1 });
  try {
    await card(page, 'A').press('ArrowDown'); await paused(page); // server BAC
    const oldToken = (await readReplica(b)).order?.token;
    await card(b, 'B').press('ArrowDown'); // B's still-rendered ABC -> ACB
    await expect(b.locator('[data-note-id]').nth(1)).toHaveAccessibleName('Open note: C');
    await expect(b.getByTestId('sync-overview')).toHaveAttribute('title', 'Saved on device');
    const newer = await readReplica(b); expect(newer.order?.token).toBeTruthy(); expect(newer.order?.token).not.toBe(oldToken);
    expect(newer.notes.sort((a,z) => a.position - z.position).map(n => n.title)).toEqual(['A','C','B']);
  } finally { await resume(page); }
  await page.getByTestId('sync-overview').click(); await page.getByRole('button', { name: 'Sync now' }).click();
  await synced(page); expect((await readReplica(page)).order).toBeUndefined(); expect((await readNotes(request)).map(n => n.title)).toEqual(['A','C','B']);
  await expect(page.locator('[data-note-id]').first()).toHaveAccessibleName('Open note: A');
});

test('board color merges with a checkpoint queued immediately before its write', async ({ page, context, request }) => {
  const id = await seed(request, 'Old'); await ready(page); await context.setOffline(true);
  await card(page, 'Old').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Change color' }).click();
  // Queue the competing writer in the last legal slot *before* the color
  // transaction is granted. This works with either a split or an atomic read.
  await page.evaluate(noteId => {
    // oxlint-disable-next-line typescript/unbound-method -- restore and call with the real DB as receiver
    const transaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (...args) {
      if (this.name === 'shelf' && args[1] === 'readwrite') {
        IDBDatabase.prototype.transaction = transaction;
        const prior = this.transaction(['notes','outbox'], 'readwrite');
        const notes = prior.objectStore('notes'); const r = notes.get(noteId);
        r.onsuccess = () => {
          notes.put({ ...r.result, title: 'New' });
          prior.objectStore('outbox').put({ noteId, type: 'save', expectedVersion: 1, mutationId: crypto.randomUUID() });
        };
      }
      return transaction.apply(this,args);
    };
  }, id);
  await page.getByRole('menuitemradio', { name: 'Mint' }).click();
  await expect(card(page,'New')).toHaveCSS('background-color','rgb(219, 235, 225)');
  await context.setOffline(false); await synced(page); expect((await readNotes(request)).map(n => [n.title,n.color])).toEqual([['New','mint']]);
});

test('board delete completion leaves an unrelated editor usable', async ({ page, request }) => {
  await seed(request,'A'); await seed(request,'B'); await ready(page);
  await pauseRead(page,'outbox');
  try {
    await deleteFromBoard(page,'A'); await paused(page);
    await card(page,'B').click(); await expect(page.getByRole('dialog', { name:'Edit note' })).toBeVisible();
  } finally { await resume(page); }
  await expect(page.getByText('Note permanently deleted', { exact:true })).toBeVisible();
  await expect(page.getByRole('dialog', { name:'Edit note' })).toBeVisible();
  await page.getByRole('textbox', { name:'Title' }).fill('Still editing B'); await page.getByRole('button', { name:'Close note', exact:true }).click();
  await synced(page); expect((await readNotes(request)).map(n => n.title)).toEqual(['Still editing B']);
});
