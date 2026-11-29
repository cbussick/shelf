import { test, expect } from '../fixtures/isolated-test';

// The malformed row is unrelated to the real remote edit. A cached attachment
// on the edited row would be reclaimed by a successful merge.
test('rejecting a malformed pull transaction preserves rows, bytes and generation', async ({ page, request }) => {
  const id = crypto.randomUUID(), bad = crypto.randomUUID(), audioId = crypto.randomUUID(), ticket = crypto.randomUUID();
  async function save(title: string, expectedVersion: number) {
    expect((await request.put(`/api/notes/${id}`, {multipart:{payload:JSON.stringify({id,title,expectedVersion,body:'',color:'paper',pinned:false,retainedImageIds:[]})}})).ok()).toBe(true);
  }
  await save('Before',0); await page.goto('/'); await expect(page.getByRole('button', {name:'Synced', exact:true})).toBeVisible();
  await save('After',1);
  // Keep reads on the actual IDB API so validation of the bad row cannot mask
  // changes to valid rows. Each action finishes its transaction before return.
  const storage = (action: 'seed' | 'repair' | 'inspect') => page.evaluate(async ({action,id,bad,audioId,ticket}) => {
    // oxlint-disable-next-line unicorn/consistent-function-scoping -- serialized into the browser
    const read = <T,>(r: IDBRequest<T>) => new Promise<T>((resolve,reject) => {r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error);});
    const db = await read(indexedDB.open('shelf'));
    try {
      const tx = db.transaction(['notes','blobs','meta'], action === 'inspect' ? 'readonly' : 'readwrite');
      const done = new Promise<void>((resolve,reject) => {tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error);});
      const notes = tx.objectStore('notes'), blobs = tx.objectStore('blobs'), meta = tx.objectStore('meta');
      if (action === 'seed') {
        const note = await read(notes.get(id));
        notes.put({...note, audio:[{id:audioId, name:'old.wav', url:`/api/audio/${audioId}`, mimeType:'audio/wav', size:4, duration:null}]});
        blobs.put(new Blob(['kept']), `audio:${audioId}`); meta.put(ticket,'activePull'); notes.put({id:bad, title:'Incomplete row'});
      } else if (action === 'repair') {notes.delete(bad);}
      const [note, blob, generation, invalid] = await Promise.all([read(notes.get(id)),read<unknown>(blobs.get(`audio:${audioId}`)),read(meta.get('activePull')),read(notes.get(bad))]);
      await done;
      // IDB stores untyped values; identify the Blob in the browser realm.
      // oxlint-disable-next-line @nkzw/no-instanceof
      if (blob !== undefined && !(blob instanceof Blob)) {throw new Error('Invalid cached attachment');}
      return { note, bytes: blob === undefined ? undefined : await blob.text(), generation, invalid };
    } finally {db.close();}
  }, {action,id,bad,audioId,ticket});
  const before = await storage('seed');
  const pull = async () => {await page.getByTestId('sync-overview').click(); await page.getByRole('button', {name:'Sync now'}).click();};
  await pull(); await expect(page.getByTestId('sync-overview')).toHaveAttribute('title','Sync needs attention');
  expect(await storage('inspect')).toEqual(before);
  await storage('repair'); await pull(); await expect(page.getByRole('button', {name:'Synced', exact:true})).toBeVisible();
  expect(await storage('inspect')).toMatchObject({note:{title:'After',version:2,audio:[]},bytes:undefined,generation:undefined,invalid:undefined});
});
