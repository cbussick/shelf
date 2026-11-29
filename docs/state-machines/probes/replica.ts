import type { Page } from '@playwright/test';
import { z } from 'zod';

// Observation only: distinguish a durable checkpoint from an optimistic card,
// and an acknowledged local revision from the server's current revision.
const replica = z.object({
  notes: z.array(z.object({ title: z.string(), version: z.number(), position: z.number() })),
  outbox: z.array(z.object({ type: z.enum(['save','delete']) })),
  order: z.object({ token: z.string() }).optional(),
});
export async function readReplica(page: Page) {
  return replica.parse(await page.evaluate(async () => {
    // oxlint-disable-next-line unicorn/consistent-function-scoping -- helper must serialize into the browser
    const get = <T>(req: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
      req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error);
    });
    const db = await get(indexedDB.open('shelf'));
    try {
      const tx = db.transaction(['notes','outbox','meta']);
      const [notes,outbox,order] = await Promise.all([get(tx.objectStore('notes').getAll()), get(tx.objectStore('outbox').getAll()), get<unknown>(tx.objectStore('meta').get('pendingOrder'))]);
      return { notes,outbox,order };
    } finally { db.close(); }
  }));
}
