import type { APIRequestContext, Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { readReplica } from '../fixtures/replica';
import { test, expect } from '../fixtures/isolated-test';
import { readNotes } from '../fixtures/note-responses';

// Each case uses a disposable server. Barriers delay genuine HTTP replies.
async function write(request: APIRequestContext, title: string, id: string = crypto.randomUUID(), expectedVersion = 0, retainedImageIds: Array<string> = []) {
  const payload = { id, title, body: '', pinned: false, color: 'paper', expectedVersion, retainedImageIds };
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
  // Failure before server logout must release the same admission guard.
  await page.route('**/api/auth/logout', route => route.abort(), { times: 1 });
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByText('Could not sign out. Try again.', { exact: true })).toBeVisible();
  await card(page, 'Original').click(); await close(page);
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

test('an offline delete of a synced note keeps later typing under a fresh ID', async ({ page, context, request }) => {
  const original = await write(request, 'Already synced'); const editor = await context.newPage();
  await open(page); await open(editor); await card(editor, 'Already synced').click();
  await context.setOffline(true);
  await card(page, 'Already synced').click({button:'right'}); await page.getByRole('menuitem', {name:'Delete', exact:true}).click();
  await page.getByRole('button', {name:'Delete note', exact:true}).click();
  await expect.poll(async () => (await readReplica(page)).outbox).toEqual([{type:'delete'}]); await page.close();
  await change(editor, 'Keep my later typing'); await context.setOffline(false); await synced(editor);
  const notes = await readNotes(request); expect(notes).toHaveLength(1);
  expect(notes[0].id).not.toBe(original); expect(notes[0].title).toBe('Keep my later typing (conflict copy)');
  expect((await readReplica(editor)).outbox).toEqual([]);
});

test('a later edit keeps its photo across an in-flight delete of a synced note', async ({page, context, request}) => {
  const id = crypto.randomUUID(); const bytes = await readFile('tests/fixtures/image.jpg');
  const fields = { id, title:'Photo', body:'', color:'paper', pinned:false, expectedVersion:0, retainedImageIds:[] };
  expect((await request.put(`/api/notes/${id}`, {multipart:{ payload:JSON.stringify(fields), images:{name:'photo.jpg', mimeType:'image/jpeg', buffer:bytes} }})).status()).toBe(201);
  const [source] = await readNotes(request); await write(request, 'Photo v2', id, 1, [source.images[0].id]);
  const editor = await context.newPage(); await open(page); await open(editor); await card(editor, 'Photo v2').click();
  await editor.route('**/api/**', r => r.abort('internetdisconnected'));
  const wait = barrier(); await page.route(`**/api/notes/${id}`, async r => { if (r.request().method() === 'DELETE') {await wait.hold();} await r.continue(); });
  const deleted = page.waitForResponse(r => r.request().method() === 'DELETE');
  try {
    await card(page, 'Photo v2').click({button:'right'}); await page.getByRole('menuitem', {name:'Delete', exact:true}).click();
    await page.getByRole('button', {name:'Delete note', exact:true}).click(); await wait.arrived;
    await change(editor, 'Later words and photo'); expect((await readReplica(editor)).outbox).toEqual([{type:'save'}]); await editor.close();
  } finally {wait.release();}
  expect((await deleted).status()).toBe(204); await pull(page); await synced(page);
  const notes = await readNotes(request); expect(notes).toHaveLength(1);
  expect(notes[0].id).not.toBe(id); expect(notes[0].title).toBe('Later words and photo (conflict copy)'); expect(notes[0].images).toHaveLength(1);
  expect(await (await request.get(notes[0].images[0].url)).body()).toEqual(bytes);
});

test('a delete survives unrecognized conflict replies and succeeds on retry', async ({ page, request }) => {
  const id = await write(request, 'Delete me'); const [original] = await readNotes(request); await open(page);
  const replies = [{ unexpected:true }, {error:'No evidence'}, {error:'Wrong note', note:{...original, id:crypto.randomUUID()}}, {error:'Same version', note:original}];
  let body = replies[0];
  const endpoint = `**/api/notes/${id}`;
  await page.route(endpoint, route => route.request().method() === 'DELETE' ? route.fulfill({ status:409, contentType:'application/json', body:JSON.stringify(body) }) : route.continue());
  await card(page, 'Delete me').click({button:'right'}); await page.getByRole('menuitem', {name:'Delete', exact:true}).click();
  await page.getByRole('button', {name:'Delete note', exact:true}).click();
  const attention = () => expect(page.getByTestId('sync-overview')).toHaveAttribute('title','Sync needs attention');
  await attention();
  for (body of replies.slice(1)) {
    const reply = page.waitForResponse(r => r.request().method() === 'DELETE'); await page.reload(); await reply; await attention();
    expect((await readReplica(page)).outbox).toEqual([{type:'delete'}]);
    expect((await readNotes(request)).map(n => n.id)).toEqual([id]);
  }
  await page.unroute(endpoint); await pull(page); await synced(page);
  expect(await readNotes(request)).toEqual([]); expect((await readReplica(page)).outbox).toEqual([]);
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

for (const source of ['current move', 'post-upgrade legacy queue']) {
  test(`overlapping uploads finish with the later board intent: ${source}`, async ({ page, context, request }) => {
    const cId = await write(request, 'C'), bId = await write(request, 'B'), aId = await write(request, 'A');
    const b = await context.newPage(); await open(page); await open(b);
    const wait = barrier();
    await page.route('**/api/notes/order', async route => {
      expect(route.request().postDataJSON().ids).toEqual([bId, aId, cId]);
      await wait.hold(); await route.continue();
    }, { times: 1 });
    try {
      if (source === 'current move') {await card(page, 'A').press('ArrowDown');}
      else {
        // Both running tabs are upgraded. Only the durable offline queue is old.
        await page.evaluate(() => new Promise<void>((resolve, reject) => {
          const open = indexedDB.open('shelf'); open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const db = open.result, tx = db.transaction(['notes', 'meta'], 'readwrite');
            const notes = tx.objectStore('notes'), rows = notes.getAll();
            rows.onsuccess = () => {for (const row of rows.result) {notes.put({ ...row, position: ['B','A','C'].indexOf(row.title) });}};
            tx.objectStore('meta').put({ token: crypto.randomUUID() }, 'pendingOrder');
            tx.oncomplete = () => {db.close(); resolve();}; tx.onabort = () => {db.close(); reject(tx.error);};
          };
        }));
        await pull(page);
      }
      await wait.arrived;
      const accepted = b.waitForResponse(r => r.url().endsWith('/api/notes/order') && r.request().method() === 'PUT');
      await card(b, 'B').press('ArrowDown');
      const reply = await accepted; expect(reply.ok()).toBe(true);
      expect(reply.request().postDataJSON().ids).toEqual([aId,cId,bId]);
      await synced(b); expect((await readNotes(request)).map(n => n.title)).toEqual(['A','C','B']);
    } finally {wait.release();}
    await synced(page); expect((await readNotes(request)).map(n => n.title)).toEqual(['A','C','B']);
  });
}

test('invalid order metadata cannot partially persist a rejected move', async ({ page, context, request }) => {
  await write(request, 'B'); await write(request, 'A'); await open(page); await context.setOffline(true);
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('shelf'); open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result, tx = db.transaction('meta', 'readwrite');
      tx.objectStore('meta').put({ revision: 'not a number' }, 'orderClock');
      tx.oncomplete = () => {db.close(); resolve();}; tx.onabort = () => {db.close(); reject(tx.error);};
    };
  }));
  const before = await readReplica(page);
  await card(page, 'A').press('ArrowDown');
  await expect(page.getByText('Could not reorder notes. Try again.', {exact: true})).toBeVisible();
  expect(await readReplica(page)).toEqual(before);
  await expect(page.locator('[data-note-id]').first()).toHaveAccessibleName('Open note: A');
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

async function openShare(page: Page, request: APIRequestContext) {
  await open(page); await page.evaluate(() => navigator.serviceWorker.ready); await page.reload();
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  const url = await page.evaluate(async bytes => {
    const form = new FormData(); form.append('images', new File([Uint8Array.from(bytes)], 'once.jpg', { type: 'image/jpeg' }));
    return (await fetch('/share-target', { method: 'POST', body: form })).url;
  }, [...await readFile('tests/fixtures/image.jpg')]);
  await page.goto(url); await expect.poll(async () => (await readNotes(request)).length).toBe(1);
  await expect(page.getByTestId('note-save-status')).toHaveText('Saved');
  return (await readNotes(request))[0];
}

async function reloadBeforeShareFork(page: Page, request: APIRequestContext, removeImage = false) {
  const context = page.context();
  const original = await openShare(page, request); await context.setOffline(true);
  const originalImages = original.images.map(image => image.id);
  await write(request, 'Remote', original.id, original.version, removeImage ? [] : originalImages);
  const title = page.getByRole('textbox', { name: 'Title' }); await title.fill('Offline edit');
  await expect.poll(async () => (await readReplica(page)).outbox.length).toBe(1);
  await page.reload(); await expect(title).toHaveValue('Offline edit');
  if (removeImage) {
    expect((await request.get(original.images[0].url)).status()).toBe(404);
    await page.evaluate(() => caches.delete('shelf-images'));
    const cdp = await context.newCDPSession(page); await cdp.send('Network.clearBrowserCache'); await cdp.detach();
  }
  await context.setOffline(false); await expect.poll(async () => (await readNotes(request)).length).toBe(2);
  await expect(page.getByTestId('note-save-status')).toHaveText('Saved');
  const fork = (await readNotes(request)).find(n => n.id !== original.id)!;
  if (removeImage) {expect(fork.images).toHaveLength(0); expect(fork.body).toContain('once.jpg');}
  else {expect(fork.images).toHaveLength(1); expect(fork.images[0].id).not.toBe(originalImages[0]);}
  return { original, fork };
}

test('an editor reloaded before share conflict publication keeps writing the same fork', async ({ page, request }) => {
  const { original, fork } = await reloadBeforeShareFork(page, request);
  await change(page, 'Still editing the fork'); await synced(page);
  const saved = await readNotes(request); expect(saved).toHaveLength(2);
  expect(saved.find(n => n.id === original.id)).toMatchObject({ title: 'Remote', images: original.images });
  const sameFork = saved.find(n => n.id === fork.id)!; expect(sameFork.title).toContain('Still editing the fork');
  expect(sameFork.images).toEqual(fork.images);
  expect(await (await request.get(sameFork.images[0].url)).body()).toEqual(await readFile('tests/fixtures/image.jpg'));
});

async function pullIndependentForkBody(page: Page, request: APIRequestContext, fork: Awaited<ReturnType<typeof openShare>>) {
  const payload = { ...fork, body: 'Independent body', expectedVersion: fork.version, retainedImageIds: fork.images.map(i => i.id) };
  expect((await request.put(`/api/notes/${fork.id}`, { multipart: { payload: JSON.stringify(payload) } })).status()).toBe(200);
  const reader = await page.context().newPage(); await open(reader);
  await expect.poll(async () => (await readReplica(reader)).notes.find(n => n.title === fork.title)?.version).toBe(2);
  await reader.close();
}

test('a title-only checkpoint preserves the independent fork body', async ({ page, request }) => {
  const { original, fork } = await reloadBeforeShareFork(page, request);
  await pullIndependentForkBody(page, request, fork);
  await change(page, 'Stale title edit'); await synced(page);
  const saved = await readNotes(request);
  expect(saved.find(n => n.id === original.id)).toMatchObject({ title: 'Remote', images: original.images });
  expect(saved.find(n => n.id === fork.id)?.body).toBe('Independent body');
  const edit = saved.find(n => n.title.startsWith('Stale title edit'))!;
  expect(edit.id).not.toBe(original.id);
  expect(await (await request.get(edit.images[0].url)).body()).toEqual(await readFile('tests/fixtures/image.jpg'));
});

test('a known divergent title reaches a new ID if its previous fork disappears before delivery', async ({ page, request }) => {
  const { original, fork } = await reloadBeforeShareFork(page, request);
  await pullIndependentForkBody(page, request, fork);
  await page.route(`**/api/notes/${fork.id}`, async route => {
    expect(route.request().method()).toBe('PUT');
    expect((await request.delete(`/api/notes/${fork.id}`, { data: { expectedVersion: 2 } })).status()).toBe(204);
    const reply = await route.fetch(); expect(reply.status()).toBe(409); await route.fulfill({ response: reply });
  }, { times: 1 });
  await change(page, 'Words after removal'); await synced(page);
  const saved = await readNotes(request); expect(saved).toHaveLength(2);
  expect(saved.map(n => n.id)).not.toContain(fork.id);
  expect(saved.find(n => n.id !== original.id)?.title).toContain('Words after removal');
});

for (const contested of [false, true]) {
  test(`a title edit retains the published missing-image notice: ${contested ? 'independent body edit' : 'same fork'}`, async ({ page, request }) => {
    const { original, fork } = await reloadBeforeShareFork(page, request, true);
    if (contested) {await pullIndependentForkBody(page, request, fork);}
    await change(page, 'Latest title'); await synced(page);
    const notes = await readNotes(request); expect(notes).toHaveLength(contested ? 3 : 2);
    const latest = notes.find(n => n.title.startsWith('Latest title'))!;
    expect(latest.id).not.toBe(original.id); expect(latest.body).toBe(fork.body); expect(latest.images).toHaveLength(0);
    if (contested) {
      expect(latest.id).not.toBe(fork.id); expect(notes.find(n => n.id === fork.id)?.body).toBe('Independent body');
    } else {expect(latest.id).toBe(fork.id);}
  });
}

test('share reload after a conflict reopens the editable local fork', async ({ page, context, request }) => {
  const first = await openShare(page, request); await context.setOffline(true);
  await write(request, 'Remote', first.id, first.version, first.images.map(image => image.id));
  await page.getByRole('textbox', { name: 'Title' }).fill('Local');
  await expect.poll(async () => (await readReplica(page)).outbox.length).toBe(1);
  await context.setOffline(false);
  await expect.poll(async () => (await readNotes(request)).length).toBe(2);
  await expect(page.getByTestId('note-save-status')).toHaveText('Saved');
  const fork = (await readNotes(request)).find(n => n.id !== first.id)!;
  expect(fork.title).toBe('Local (conflict copy)');
  await page.reload(); await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue(fork.title);
  await change(page, 'After fork'); await synced(page);
  const notes = await readNotes(request); expect(notes).toHaveLength(2);
  expect(notes.find(n => n.id === first.id)?.title).toBe('Remote');
  expect(notes.find(n => n.id === fork.id)?.title).toBe('After fork');
});

test('reloading a checkpointed share before closing reopens the same note', async ({ page, request }) => {
  const first = await openShare(page, request); await page.reload();
  await change(page, 'After replay'); await synced(page);
  expect((await readNotes(request)).map(n => [n.id,n.title,n.images.map(image => image.id)])).toEqual([[first.id,'After replay',first.images.map(image => image.id)]]);
});
