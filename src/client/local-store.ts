import { openDB } from 'idb';
import type { DBSchema, IDBPDatabase, IDBPObjectStore } from 'idb';
import { z } from 'zod';
import { audioSchema, errorResponseSchema, imageSchema, MAX_RECORDING_SECONDS, noteSchema, orderStampSchema } from '../shared/contracts';
import type { ImageRotation, Note, NoteAudio, NoteColor, NoteImage } from '../shared/contracts';
import { api, ApiError, syncErrorDetails } from './api';
import { audioMimeType, recordingDuration, validateAudioFile } from './audio';
import { visualDimensions } from './visual-media';

export type LocalImage = NoteImage & { blobId?: string };
export type LocalAudio = NoteAudio & { blobId?: string };
export type LocalNote = Omit<Note, 'images' | 'audio' | 'version'> & { images: Array<LocalImage>; audio: Array<LocalAudio>; version: number };
const localImageSchema = imageSchema.extend({ url: z.string(), blobId: z.string().optional() });
const localAudioSchema = audioSchema.extend({ url: z.string(), blobId: z.string().optional() });
const localNoteSchema = noteSchema.omit({ images: true, audio: true, version: true, position: true }).extend({ images: z.array(localImageSchema).max(6), audio: z.array(localAudioSchema).default([]), version: z.number().int().nonnegative(), position: z.number().int().default(0) });
// While a delete is pending, another open editor can still retain its media.
// Keep the handoff on the owning operation, not in an unbounded media cache.
const recoveryMediaSchema = z.array(z.object({ kind: z.enum(['images','audio']), id: z.uuid(), bytes: z.instanceof(Blob).nullable().optional() }));
type RecoveryMedia = z.infer<typeof recoveryMediaSchema>;
const outboxSchema = z.object({ noteId: z.uuid(), type: z.enum(['save', 'delete']), expectedVersion: z.number().int().nonnegative(), mutationId: z.uuid(), createId: z.uuid().optional(), retirementVersion: z.number().int().nonnegative().optional(), recoveryMedia: recoveryMediaSchema.optional(), conflictOnly: z.literal(true).optional(), editorSession: z.string().optional(), error: z.string().max(4000).optional() });
const parseNote = (value: unknown) => localNoteSchema.parse(value);
const parseOperation = (value: unknown) => outboxSchema.parse(value);
const parseOptionalNote = (value: unknown) => value === undefined ? undefined : parseNote(value);
const parseOptionalOperation = (value: unknown) => value === undefined ? undefined : parseOperation(value);
// Only a first PUT has a creation identity. Its mutation ID is the fallback
// sent by syncNotes. A later update's mutation ID is never creation proof.
function creationLineage(operation: z.infer<typeof outboxSchema> | undefined) {
  return operation?.createId ?? (operation?.type === 'save' && operation.expectedVersion === 0 ? operation.mutationId : undefined);
}
const parseBlob = (value: unknown) => z.instanceof(Blob).parse(value);
const pendingOrderSchema = z.object({ token: z.string(), stamp: orderStampSchema.optional() }).optional();

const visualMetadata = new WeakMap<File, ReturnType<typeof visualDimensions>>();
async function prepareVisual(file: File) {
  const pending = visualMetadata.get(file) ?? visualDimensions(file);
  visualMetadata.set(file, pending);
  try { return await pending; }
  catch (error) { visualMetadata.delete(file); throw error; }
}

// Persisted values are untrusted until the existing parsers validate them.
// Only store names are known here; do not claim reads already contain domain objects.
type RawStore = { key: IDBValidKey; value: unknown };
interface LocalDatabase extends DBSchema {
  notes: RawStore;
  outbox: RawStore;
  blobs: RawStore;
  meta: RawStore;
}
let databasePromise: Promise<IDBPDatabase<LocalDatabase>> | undefined;
function openDatabase() {
  const opening = openDB<LocalDatabase>('shelf', 1, {
    upgrade(database) {
      database.createObjectStore('notes', { keyPath: 'id' });
      database.createObjectStore('outbox', { keyPath: 'noteId' });
      database.createObjectStore('blobs');
      database.createObjectStore('meta');
    },
    terminated() {
      if (databasePromise === opening) {databasePromise = undefined;}
    },
  });
  return opening;
}

async function getDatabase() {
  const opening = databasePromise ??= openDatabase();
  try {
    const database = await opening;
    // A browser can close a connection while the app is backgrounded. Check
    // before returning a cached handle; only retry before starting any writes.
    const probe = database.transaction('meta');
    await probe.done;
    return database;
  } catch (error) {
    if (databasePromise === opening) {databasePromise = undefined;}
    if (!(error instanceof DOMException && error.name === 'InvalidStateError')) {throw error;}
    (await opening).close();
    return databasePromise ??= openDatabase();
  }
}

export async function localNotes(): Promise<Array<LocalNote>> {
  const database = await getDatabase();
  const notes = z.array(localNoteSchema).parse(await database.getAll('notes'));
  return notes.sort(boardOrder);
}

function boardOrder(a: LocalNote, b: LocalNote) {
  return a.position - b.position || b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id);
}

export async function pendingLocalChanges(): Promise<number> {
  const database = await getDatabase();
  const transaction = database.transaction(['outbox', 'meta']);
  const [count, order] = await Promise.all([
    transaction.objectStore('outbox').count(),
    transaction.objectStore('meta').get('pendingOrder'),
  ]);
  await transaction.done;
  return count + Number(Boolean(order));
}

export type PendingNoteSync = { mutationId: string; error?: string };
export type LocalSyncOverview = { pending: number; notes: Record<string, PendingNoteSync> };

// One snapshot: count only visible, pending saves as unsynced notes. Deletions
// and board reordering still contribute to the total work used by sign-out.
export async function localSyncOverview(): Promise<LocalSyncOverview> {
  const database = await getDatabase();
  const transaction = database.transaction(['notes', 'outbox', 'meta']);
  const [entries, ids, order] = await Promise.all([
    transaction.objectStore('outbox').getAll(),
    transaction.objectStore('notes').getAllKeys(),
    transaction.objectStore('meta').get('pendingOrder'),
  ]);
  await transaction.done;
  const operations = z.array(outboxSchema).parse(entries);
  const existing = new Set(ids);
  return {
    pending: operations.length + Number(Boolean(order)),
    notes: Object.fromEntries(operations.filter(entry => entry.type === 'save' && existing.has(entry.noteId)).map(entry => [entry.noteId, { mutationId: entry.mutationId, error: entry.error }])),
  };
}

type NoteSyncState = { note?: LocalNote; pending: boolean; mutationId?: string; error?: string };
export async function noteSyncState(id: string, editorSession?: string, shareId?: string): Promise<NoteSyncState> {
  const database = await getDatabase();
  const transaction = database.transaction(['notes', 'outbox', 'meta']);
  ({ id } = await editorTarget(transaction.objectStore('meta'), id, editorSession, shareId));
  const [note, operation] = await Promise.all([
    transaction.objectStore('notes').get(id),
    transaction.objectStore('outbox').get(id),
  ]);
  await transaction.done;
  const pending = parseOptionalOperation(operation);
  const state: NoteSyncState = { note: parseOptionalNote(note), pending: Boolean(pending) };
  if (pending?.type === 'save') { state.mutationId = pending.mutationId; }
  if (pending?.error) { state.error = pending.error; }
  return state;
}

export async function hasLocalData(): Promise<boolean> {
  return z.boolean().catch(false).parse(await (await getDatabase()).get('meta', 'initialized'));
}

// The earlier UI check cannot authorize destruction after a network round trip.
// A checkpoint before this transaction is protected; a writer after it is not erased.
export async function clearLocalDataIfSynced(): Promise<boolean> {
  const database = await getDatabase();
  const transaction = database.transaction(['notes', 'outbox', 'blobs', 'meta'], 'readwrite');
  const [count, order] = await Promise.all([transaction.objectStore('outbox').count(), transaction.objectStore('meta').get('pendingOrder')]);
  if (count || order) {
    await transaction.objectStore('meta').delete('activePull');
    await transaction.objectStore('meta').delete('initialized');
    await transaction.done;
    return false;
  }
  await Promise.all((['notes', 'outbox', 'blobs', 'meta'] as const).map(name => transaction.objectStore(name).clear()));
  await transaction.done;
  return true;
}

// A receipt and its first checkpoint commit together. A consumed but deleted
// note is distinct from an unconsumed share; reloading must not resurrect it.
export async function importedShare(shareId: string) {
  const tx = (await getDatabase()).transaction(['notes', 'meta']);
  const id = z.uuid().optional().parse(await tx.objectStore('meta').get(`share:${shareId}`));
  const note = id ? parseOptionalNote(await tx.objectStore('notes').get(id)) : undefined;
  await tx.done;
  return { consumed: Boolean(id), note };
}

export async function saveLocalNote(value: {
  shareId?: string; id?: string; editorSession?: string; baseNote?: LocalNote; title: string; body: string; color: NoteColor; pinned: boolean;
  retainedImages: Array<LocalImage>; newImages: Array<File>; newImageIds?: Array<string>; newImageRotations?: Array<ImageRotation>; version?: number; createdAt?: string;
  retainedAudio?: Array<LocalAudio>; newAudio?: Array<File>; newAudioIds?: Array<string>;
}): Promise<LocalNote> {
  for (const file of value.newAudio ?? []) {validateAudioFile(file);}
  const now = new Date().toISOString();
  let id = value.id ?? crypto.randomUUID();
  let images = [...value.retainedImages];
  const rotations = new Map(value.retainedImages.map(image => [image.id, image.rotation]));
  const blobs: Array<{ id: string; file: File }> = [];
  for (const [index, file] of value.newImages.entries()) {
    const dimensions = await prepareVisual(file);
    if (dimensions.width * dimensions.height > 40_000_000) {throw new Error('Images and videos may contain up to 40 megapixels.');}
    const imageId = value.newImageIds?.[index] ?? crypto.randomUUID();
    const rotation = value.newImageRotations?.[index];
    if (rotation !== undefined) {rotations.set(imageId, rotation);}
    const blobId = `blob:${imageId}`;
    blobs.push({ id: blobId, file });
    images.push({ id: imageId, blobId, url: '', alt: file.name, mimeType: imageSchema.shape.mimeType.parse(file.type), size: file.size, ...dimensions, rotation: value.newImageRotations?.[index] ?? 0 });
  }
  const database = await getDatabase();
  const transaction = database.transaction(['notes', 'outbox', 'meta', 'blobs'], 'readwrite');
  const notes = transaction.objectStore('notes');
  const outbox = transaction.objectStore('outbox');
  const redirect = await editorTarget(transaction.objectStore('meta'), id, value.editorSession, value.shareId);
  id = redirect.id;
  if (redirect.deleted) {throw new Error('This editor’s note has been deleted.');}
  let retainedAudio = value.retainedAudio;
  let newAudioIds = value.newAudioIds;
  let body = value.body;
  for (const { value: target } of redirect.path) {
    body = projectBody(body, target.bodySuffix);
    const remap = (attachmentId: string) => {
      if (Object.values(target.attachments).includes(attachmentId)) {return attachmentId;}
      if (!(attachmentId in target.attachments)) {target.attachments[attachmentId] = crypto.randomUUID();}
      return target.attachments[attachmentId];
    };
    images = images.flatMap(image => {
      const mapped = remap(image.id);
      if (mapped === null) {return [];}
      const rotation = rotations.get(image.id);
      if (rotation !== undefined) {rotations.set(mapped, rotation);}
      const redirected = { ...image, id: mapped };
      if (image.blobId) { redirected.blobId = `blob:${mapped}`; }
      return [redirected];
    });
    retainedAudio = retainedAudio?.flatMap(audio => {
      const mapped = remap(audio.id);
      if (mapped === null) { return []; }
      const redirected = { ...audio, id: mapped };
      if (audio.blobId) { redirected.blobId = `blob:${mapped}`; }
      return [redirected];
    });
    newAudioIds = (value.newAudio ?? []).map((_, index) => {
      const oldId = newAudioIds?.[index] ?? crypto.randomUUID();
      return oldId ? remap(oldId) ?? '' : '';
    });
    for (const blob of blobs) {
      const mapped = remap(blob.id.slice('blob:'.length));
      blob.id = mapped === null ? '' : `blob:${mapped}`;
    }
  }
  if (value.shareId && !value.baseNote && await transaction.objectStore('meta').get(`share:${value.shareId}`)) {
    throw new Error('This share was already opened. Reload to open the saved note.');
  }
  const current = parseOptionalNote(await notes.get(id));
  const existingOperation = parseOptionalOperation(await outbox.get(id));
  // Routing carries attachment identities, not permission to overwrite the
  // destination. Compare the editor's last checkpoint in destination space.
  let baseline = value.baseNote;
  for (const step of redirect.path) {
    if (baseline?.id === step.from) {baseline = forkBaseline(baseline, step.value);}
  }
  const changedElsewhere = current && baseline && contentKey(current) !== contentKey(baseline);
  if (changedElsewhere && existingOperation && existingOperation.editorSession !== value.editorSession) {
    throw new Error('This note changed in another tab. Copy your latest changes before reopening it.');
  }
  // A remote refresh must not silently advance an open editor's write version.
  // Acknowledgements with unchanged content can safely advance it, however.
  const conflictOnly = existingOperation?.conflictOnly || (changedElsewhere ? true : undefined);
  const expectedVersion = existingOperation?.expectedVersion ?? current?.version ?? value.version ?? 0;
  const currentImages = new Map(current?.images.map(image => [image.id, image]));
  // Reconcile upload metadata without discarding the editor's orientation.
  const reconciledImages = [...new Map(images.map(image => [image.id, {
    ...(currentImages.get(image.id) ?? image),
    rotation: rotations.get(image.id) ?? currentImages.get(image.id)?.rotation ?? image.rotation,
  }])).values()];
  if (reconciledImages.length > 6) {throw new Error('Up to 6 images or videos per note.');}
  const currentAudio = new Map(current?.audio.map(attachment => [attachment.id, attachment]));
  const audioById = new Map((retainedAudio ?? current?.audio ?? []).map(attachment => [attachment.id, currentAudio.get(attachment.id) ?? attachment]));
  for (const [index, file] of (value.newAudio ?? []).entries()) {
    const audioId = newAudioIds?.[index] ?? crypto.randomUUID();
    if (!audioId) {continue;}
    if (audioById.has(audioId)) {continue;}
    const existing = currentAudio.get(audioId);
    if (existing) { audioById.set(audioId, existing); continue; }
    const blobId = `blob:${audioId}`;
    blobs.push({ id: blobId, file });
    audioById.set(audioId, { id: audioId, blobId, url: '', name: file.name.slice(0, 500), mimeType: audioMimeType(file), size: file.size, duration: recordingDuration(file) });
  }
  const audio = [...audioById.values()];
  // Stable IDs may refer to attachments already uploaded by an earlier save.
  // Do not recreate their reclaimed blobs or rewrite still-pending bytes.
  const existingBlobIds = new Set([...(current?.images ?? []), ...(current?.audio ?? [])].map(attachment => attachment.blobId));
  const neededBlobIds = new Set([...reconciledImages, ...audio].map(attachment => attachment.blobId));
  for (const blob of blobs) {if (neededBlobIds.has(blob.id) && !existingBlobIds.has(blob.id)) {await transaction.objectStore('blobs').put(blob.file, blob.id);}}
  const position = current?.position ?? Math.min(0, ...((await notes.getAll()).map(item => parseNote(item).position))) - 1;
  const note: LocalNote = {
    id, title: redirect.path.length ? conflictTitle(value.title) : value.title, body, color: value.color, pinned: value.pinned,
    createdAt: redirect.path.length ? current?.createdAt ?? now : value.createdAt ?? current?.createdAt ?? now,
    updatedAt: now,
    position,
    version: current?.version ?? value.version ?? 0,
    images: reconciledImages, audio,
  };
  for (const attachment of current?.audio ?? []) {if (!audio.some(item => item.id === attachment.id)) {
    for (const key of audioBlobKeys(attachment)) {await transaction.objectStore('blobs').delete(key);}
  }}
  for (const image of current?.images ?? []) {if (image.blobId && !reconciledImages.some(item => item.id === image.id)) {await transaction.objectStore('blobs').delete(image.blobId);}}
  for (const { key, value: target } of redirect.path) {await transaction.objectStore('meta').put(target, key);}
  await notes.put(note);
  if (value.shareId) {await transaction.objectStore('meta').put(id, `share:${value.shareId}`);}
  // A queued delete owns the original ID, whether or not it has been synced
  // before. Preserve its version check and publish the later edit separately.
  const retirementVersion = existingOperation?.type === 'delete'
    ? existingOperation.expectedVersion : existingOperation?.retirementVersion;
  await outbox.put({ noteId: id, type: 'save', expectedVersion, conflictOnly, retirementVersion, recoveryMedia: retirementVersion !== undefined ? existingOperation?.recoveryMedia : undefined, createId: creationLineage(existingOperation), mutationId: crypto.randomUUID(), editorSession: value.editorSession });
  await transaction.objectStore('meta').put(true, 'initialized');
  await transaction.done;
  return note;
}

// A board action owns just this field. The rendered card can predate an edit
// (or deletion) in another tab, so never use it as the checkpoint payload.
export async function updateBoardField(id: string, field: { pinned: boolean } | { color: NoteColor }): Promise<boolean> {
  const database = await getDatabase();
  const transaction = database.transaction(['notes', 'outbox'], 'readwrite');
  const notes = transaction.objectStore('notes');
  const outbox = transaction.objectStore('outbox');
  const current = parseOptionalNote(await notes.get(id));
  if (current && ('pinned' in field ? current.pinned !== field.pinned : current.color !== field.color)) {
    const pending = parseOptionalOperation(await outbox.get(id));
    const operation = { noteId: id, type: 'save', expectedVersion: pending?.expectedVersion ?? current.version, createId: creationLineage(pending), conflictOnly: pending?.conflictOnly, recoveryMedia: pending?.recoveryMedia, retirementVersion: pending?.retirementVersion, mutationId: crypto.randomUUID() };
    await notes.put({ ...current, ...field, updatedAt: new Date().toISOString() });
    await outbox.put(operation);
  }
  await transaction.done;
  return Boolean(current);
}

type OrderMeta = Pick<IDBPObjectStore<LocalDatabase, ['meta'], 'meta', 'readwrite'>, 'get' | 'put'>;
async function advanceOrderClock(meta: OrderMeta) {
  const previous = orderStampSchema.optional().parse(await meta.get('orderClock'));
  const stamp = orderStampSchema.parse({ device: previous?.device ?? crypto.randomUUID(), revision: (previous?.revision ?? 0) + 1 });
  await meta.put(stamp, 'orderClock');
  return stamp;
}

export async function reorderLocalNotes(ids: Array<string>): Promise<void> {
  const database = await getDatabase();
  const transaction = database.transaction(['notes', 'meta'], 'readwrite');
  const current = z.array(localNoteSchema).parse(await transaction.objectStore('notes').getAll());
  const byId = new Map(current.map(note => [note.id, note]));
  if (ids.length !== current.length || new Set(ids).size !== ids.length || ids.some(id => !byId.has(id))) {throw new Error('Invalid note order.');}
  // JS validation errors do not automatically abort an IDB transaction.
  // Validate the persisted clock before modifying any positions.
  const meta = transaction.objectStore('meta');
  const stamp = await advanceOrderClock(meta);
  for (const [position, id] of ids.entries()) {
    const note = byId.get(id);
    if (!note) { throw new Error('Invalid note order.'); }
    await transaction.objectStore('notes').put({ ...note, position });
  }
  await meta.put({ token: crypto.randomUUID(), stamp }, 'pendingOrder');
  await transaction.done;
}

export async function deleteLocalNote(note: LocalNote, editorSession?: string, shareId?: string, mode: 'delete' | 'discard-draft' = 'delete'): Promise<void> {
  const database = await getDatabase();
  const transaction = database.transaction(['notes', 'outbox', 'blobs', 'meta'], 'readwrite');
  const redirect = await editorTarget(transaction.objectStore('meta'), note.id, editorSession, shareId);
  note = { ...note, id: redirect.id };
  const notes = transaction.objectStore('notes');
  const outbox = transaction.objectStore('outbox');
  const current = parseOptionalNote(await notes.get(note.id));
  const operation = parseOptionalOperation(await outbox.get(note.id));
  // Automatic dismissal owns only this draft checkpoint. Leave a newer edit
  // or pending conflict alone rather than deleting somebody else's contents.
  if (mode === 'discard-draft' && (!current || redirect.path.length || operation?.conflictOnly || operation?.retirementVersion !== undefined || contentKey(current) !== contentKey(note))) {return;}
  const attachments = current ?? (redirect.path.length ? { images: [], audio: [] } : note);
  const expectedVersion = operation?.retirementVersion ?? operation?.expectedVersion ?? current?.version ?? note.version;
  let recoveryMedia = operation?.recoveryMedia;
  if (expectedVersion > 0 && !recoveryMedia) {
    recoveryMedia = retirementManifest(attachments);
    for (const item of recoveryMedia) {
      const bytes = await transaction.objectStore('blobs').get(`blob:${item.id}`) ??
        (item.kind === 'audio' ? await transaction.objectStore('blobs').get(`audio:${item.id}`) : undefined);
      if (bytes !== undefined) {item.bytes = parseBlob(bytes);}
    }
  }
  if (editorSession) {await transaction.objectStore('meta').put({ id: redirect.id, attachments: {}, deleted: true }, redirectKey(editorSession, redirect.id));}
  await notes.delete(note.id);
  // A first save may already be in flight. Leave the deletion queued for its acknowledgement.
  if (!current?.version && !operation) {await outbox.delete(note.id);}
  else {await outbox.put({ noteId: note.id, type: 'delete', expectedVersion, createId: creationLineage(operation), recoveryMedia, mutationId: crypto.randomUUID() });}
  for (const image of attachments.images) {if (image.blobId) {await transaction.objectStore('blobs').delete(image.blobId);}}
  for (const audio of attachments.audio) {for (const key of audioBlobKeys(audio)) {await transaction.objectStore('blobs').delete(key);}}
  await transaction.done;
}

async function acknowledgeDelete(database: IDBPDatabase<LocalDatabase>, id: string, mutationId: string, matchedCreate?: Note) {
  const tx = database.transaction(['outbox', 'meta'], 'readwrite');
  const outbox = tx.objectStore('outbox');
  const latest = parseOptionalOperation(await outbox.get(id));
  if (latest?.mutationId === mutationId) {
    if (matchedCreate) {
      const advance = latest.type === 'delete' ? { expectedVersion: 1 } : { retirementVersion: 1 };
      await outbox.put({ ...latest, ...advance, recoveryMedia: latest.recoveryMedia ?? retirementManifest(matchedCreate) });
    }
    else {await outbox.delete(id);}
  }
  await tx.objectStore('meta').delete('activePull');
  await tx.done;
}

async function recordSyncError(entry: z.infer<typeof outboxSchema>, error?: string) {
  const database = await getDatabase();
  const transaction = database.transaction('outbox', 'readwrite');
  const current = parseOptionalOperation(await transaction.store.get(entry.noteId));
  // A failed old upload must not label a newer edit or deletion as failed.
  if (current?.mutationId === entry.mutationId) {await transaction.store.put({ ...current, error });}
  await transaction.done;
}

async function reportSyncFailure(entry: z.infer<typeof outboxSchema>, error: unknown, onProgress?: () => Promise<void>) {
  if (error instanceof ApiError && error.status === 401 || typeof navigator !== 'undefined' && !navigator.onLine) {return;}
  try { await recordSyncError(entry, syncErrorDetails(error)); await onProgress?.(); }
  catch { /* Keep the original failure if the local database also failed. */ }
}

// If another tab has reclaimed a pending blob, ask the server to retain the
// stable ID instead. It must either own that attachment, reject the write, or
// report a version/retirement conflict. Never silently upload a truncated note.
async function uploadMedia<T extends { id: string; blobId?: string }>(database: IDBPDatabase<LocalDatabase>, attachments: Array<T>) {
  const parts = await Promise.all(attachments.map(async attachment => {
    const value = attachment.blobId ? await database.get('blobs', attachment.blobId) : undefined;
    return { attachment, blob: value === undefined ? undefined : parseBlob(value) };
  }));
  return {
    retained: parts.filter(part => !part.blob).map(part => part.attachment.id),
    uploads: parts.flatMap(({ attachment, blob }) => blob ? [{ attachment, blob }] : []),
  };
}

export async function syncNotes(onProgress?: () => Promise<void>, onUploadChange?: (mutationId: string | undefined) => void): Promise<{ notes: Array<LocalNote>; pending: number; conflict: boolean; missingAttachments: Array<string>; conflictCopies: Record<string, string>; connection: 'connected' | 'offline' | 'unauthorized' }> {
  let database = await getDatabase();
  const queuedIds = await database.getAllKeys('outbox');
  let conflict = false;
  const conflictCopies: Record<string, string> = {};
  const missingAttachments: Array<string> = [];
  let connection: 'connected' | 'offline' | 'unauthorized' = 'connected';
  syncEntries: for (const id of queuedIds) {
    // A note can change while an earlier upload is running. Read its payload
    // and mutation together so the in-flight indicator identifies that revision.
    const snapshot = database.transaction(['notes', 'outbox']);
    const [rawEntry, rawNote] = await Promise.all([snapshot.objectStore('outbox').get(id), snapshot.objectStore('notes').get(id)]);
    await snapshot.done;
    const entry = parseOptionalOperation(rawEntry);
    if (!entry) {continue;}
    const note = parseOptionalNote(rawNote);
    let serverNote: Note | undefined;
    let preparingRetirement = false;
    const deleteVersion = entry.type === 'delete' ? entry.expectedVersion : entry.retirementVersion === 0 ? 0 : undefined;
    const expectedCreateId = deleteVersion === 1 ? entry.createId : undefined;
    try {
      if (entry.error && (typeof navigator === 'undefined' || navigator.onLine)) { await recordSyncError(entry); await onProgress?.(); }
      if (deleteVersion !== undefined) {
        // A positive-version DELETE can remove the only remaining source bytes.
        if (deleteVersion > 0) {
          preparingRetirement = true;
          if (!await protectRetirement(database, entry)) {queuedIds.push(entry.noteId); continue;}
          preparingRetirement = false;
        }
        await api.deleteNote(entry.noteId, deleteVersion, expectedCreateId);
        if (entry.type === 'delete') {
          await acknowledgeDelete(await getDatabase(), entry.noteId, entry.mutationId);
          await onProgress?.(); continue;
        }
      } else if (note && entry.retirementVersion !== undefined) {
        // Two operations share this slot. Reconcile with the server before
        // splitting them: a newer remote edit keeps the original, and an
        // unreachable server leaves the checkpoint intact for the next sync.
        preparingRetirement = true;
        serverNote = (await api.notes()).notes.find(item => item.id === entry.noteId);
        preparingRetirement = false;
      } else if (note) {
        const images = await uploadMedia(database, entry.conflictOnly ? [] : note.images), audio = await uploadMedia(database, entry.conflictOnly ? [] : note.audio);
        const files = images.uploads.map(({attachment, blob}) => new File([blob], attachment.alt || 'image', {type: attachment.mimeType}));
        const audioFiles = audio.uploads.map(({attachment, blob}) => new File([blob], attachment.name || 'recording', {type: attachment.mimeType}));
        onUploadChange?.(entry.mutationId);
        const result = await api.saveNote({
          id: note.id, title: note.title, body: note.body, color: note.color, pinned: note.pinned,
          expectedVersion: entry.conflictOnly ? 'conflict-only' : entry.expectedVersion, checkpointed: true,
          createId: entry.expectedVersion === 0 ? entry.createId ?? entry.mutationId : undefined,
          retainedImageIds: images.retained,
          newImageIds: images.uploads.map(({attachment}) => attachment.id),
          imageRotations: note.images.map(image => ({ id: image.id, rotation: image.rotation })),
          retainedAudioIds: audio.retained,
          newAudio: audio.uploads.map(({attachment: audio}) => ({ id: audio.id, duration: audio.duration && audio.duration <= MAX_RECORDING_SECONDS ? audio.duration : null })),
        }, files, audioFiles).finally(() => onUploadChange?.(undefined));
        database = await getDatabase();
        // Reconcile the server acknowledgement and any newer local edit in one transaction.
        // A save can arrive while the request is in flight; never overwrite it with the old response.
        const transaction = database.transaction(['notes', 'outbox', 'blobs', 'meta'], 'readwrite');
        await transaction.objectStore('meta').delete('activePull');
        const notes = transaction.objectStore('notes');
        const outbox = transaction.objectStore('outbox');
        const latestOperation = parseOptionalOperation(await outbox.get(entry.noteId));
        const latestNote = parseOptionalNote(await notes.get(entry.noteId));
        for (const { attachment, blob } of audio.uploads) {
          // Keep audio added on this device available offline, but never download
          // every other device's recordings merely to show a note card.
          if (latestNote?.audio.some(item => item.id === attachment.id)) {
            await transaction.objectStore('blobs').put(blob, `audio:${attachment.id}`);
          }
        }
        if (latestOperation?.mutationId === entry.mutationId) {
          await notes.put({ ...result.note, position: latestNote?.position ?? result.note.position });
          await outbox.delete(entry.noteId);
        } else if (latestOperation) {
          if (latestOperation.type === 'save') {
            const latest = parseNote(await notes.get(entry.noteId));
            // The acknowledgement supplies URLs, not the newer edit's orientation.
            latest.images = reconcileAttachments(latest.images, result.note.images).map((image, index) => ({ ...image, rotation: latest.images[index].rotation }));
            latest.audio = reconcileAttachments(latest.audio, result.note.audio);
            await notes.put({ ...latest, version: result.note.version });
          }
          if (latestOperation.type === 'delete' && entry.expectedVersion === 0) {
            // Direct delivery of the 201 is another path to the same retry.
            const created = entry.createId ?? entry.mutationId;
            if (latestOperation.createId === created) {await outbox.put({ ...latestOperation, expectedVersion: 1, recoveryMedia: latestOperation.recoveryMedia ?? retirementManifest(result.note) });}
          } else {
            // If a locally acknowledged update advanced the version while an
            // editor was carrying a pending delete, advance that delete too.
            if (entry.expectedVersion > 0 && latestOperation.retirementVersion === entry.expectedVersion && result.note.version === entry.expectedVersion + 1) {
              latestOperation.retirementVersion = result.note.version;
            }
            await outbox.put({ ...latestOperation, expectedVersion: result.note.version });
          }
        }
        await transaction.done;
        await removeBlobs(note);
        await onProgress?.();
        continue;
      } else if (!note) {
        await acknowledgeDelete(await getDatabase(), entry.noteId, entry.mutationId);
        await onProgress?.(); continue;
      }
    } catch (error) {
      if (preparingRetirement || !(error instanceof ApiError && error.status === 409)) {
        await reportSyncFailure(entry, error, onProgress);
        if (error instanceof ApiError && (error.status === 0 || error.status === 401)) {
          connection = error.status === 0 ? 'offline' : 'unauthorized'; break;
        }
        throw error;
      }
      const reply = errorResponseSchema.safeParse(error.body);
      serverNote = reply.success ? reply.data.note : undefined;
      if (deleteVersion !== undefined) {
        // DELETE of an absent note succeeds. A real rejection identifies a live
        // row at another version (or a different creation at the guarded v1).
        if (!reply.success || !serverNote || serverNote.id !== entry.noteId ||
          (serverNote.version === deleteVersion && (expectedCreateId === undefined || reply.data.createId === expectedCreateId))) {
          const invalid = new ApiError('Could not confirm the delete. Sync again to retry.', 409);
          await reportSyncFailure(entry, invalid, onProgress); throw invalid;
        }
        const matched = deleteVersion === 0 && entry.createId !== undefined &&
          reply.data.createId === entry.createId && serverNote.version === 1;
        if (matched || entry.type === 'delete') {
          await acknowledgeDelete(await getDatabase(), entry.noteId, entry.mutationId, matched ? serverNote : undefined);
          if (matched) {queuedIds.push(entry.noteId);} else {conflict = true;}
          continue;
        }
      }
    }
    conflict = true;
    // Copy the latest local edit. Preparing a copy can fetch bytes; validate
    // its mutation again before publishing so an intervening write wins.
    while (true) {
      database = await getDatabase();
      const operation = parseOptionalOperation(await database.get('outbox', entry.noteId));
      const latest = parseOptionalNote(await database.get('notes', entry.noteId));
      if (operation?.type !== 'save' || !latest) {break;}
      if (operation.retirementVersion !== entry.retirementVersion) {queuedIds.push(entry.noteId); break;}
      let copy: Awaited<ReturnType<typeof cloneAsConflict>>;
      try { copy = await cloneAsConflict(latest, operation.recoveryMedia); }
      catch (error) {
        if (error instanceof ApiError && (error.status === 0 || error.status === 401)) {
          await reportSyncFailure(operation, error, onProgress);
          connection = error.status === 0 ? 'offline' : 'unauthorized';
          break syncEntries;
        }
        database = await getDatabase();
        const currentOperation = parseOptionalOperation(await database.get('outbox', entry.noteId));
        // A removal can reclaim a blob while copying waits for a fetch.
        // If its owner changed, prepare the newer edit instead of failing.
        if (currentOperation?.mutationId !== operation.mutationId) {continue;}
        await reportSyncFailure(operation, error, onProgress);
        throw error;
      }
      database = await getDatabase();
      const transaction = database.transaction(['notes', 'outbox', 'blobs', 'meta'], 'readwrite');
      const currentOperation = parseOptionalOperation(await transaction.objectStore('outbox').get(entry.noteId));
      // A first-create acknowledgement can advance retirement on the same
      // mutation while byte preparation yields. Re-read that debt as well.
      if (currentOperation?.mutationId !== operation.mutationId || currentOperation.retirementVersion !== operation.retirementVersion) {await transaction.done; continue;}
      await transaction.objectStore('meta').delete('activePull');
      for (const attachment of copy.blobs) {await transaction.objectStore('blobs').put(attachment.blob, attachment.blobId);}
      // Commit both debts together: only expose a dispatchable retirement
      // once the replacement, its bytes and its upload are durable in IDB.
      const retireLiveSource = operation.retirementVersion !== undefined && operation.retirementVersion > 0 &&
        (!serverNote || serverNote.version === operation.retirementVersion);
      if (retireLiveSource) {
        await transaction.objectStore('outbox').put({ noteId: entry.noteId, type: 'delete', expectedVersion: operation.retirementVersion,
          createId: operation.createId, recoveryMedia: copy.recoveryMedia, mutationId: crypto.randomUUID() });
      } else {await transaction.objectStore('outbox').delete(entry.noteId);}
      for (const audio of latest.audio) {if (retireLiveSource || !serverNote?.audio.some(attachment => attachment.id === audio.id)) {
        for (const key of audioBlobKeys(audio)) {await transaction.objectStore('blobs').delete(key);}
      }}
      if (serverNote && !retireLiveSource) {await transaction.objectStore('notes').put(serverNote);}
      else {await transaction.objectStore('notes').delete(entry.noteId);}
      await transaction.objectStore('notes').put(copy.note);
      await transaction.objectStore('outbox').put({ ...copy.operation, editorSession: operation.editorSession });
      const meta = transaction.objectStore('meta');
      const target = { id: copy.note.id, attachments: copy.attachmentIds, bodySuffix: copy.bodySuffix };
      if (operation.editorSession) {await meta.put(target, redirectKey(operation.editorSession, entry.noteId));}
      // A share receipt follows the durable local work, not the remote original.
      let receipt = await meta.openCursor(IDBKeyRange.bound('share:', 'share:\uffff'));
      while (receipt) {
        if (receipt.value === entry.noteId && typeof receipt.key === 'string') {
          await meta.put(target, redirectKey(receipt.key, entry.noteId));
          await receipt.update(copy.note.id);
        }
        receipt = await receipt.continue();
      }
      await transaction.done;
      if (retireLiveSource) {queuedIds.push(entry.noteId);}
      await removeBlobs(latest);
      conflictCopies[entry.noteId] = copy.note.id;
      missingAttachments.push(...copy.missingAttachments);
      await onProgress?.();
      break;
    }
  }

  const order = connection !== 'unauthorized' ? await orderForUpload(database) : undefined;
  if (order) {
    try {
      // Include newly created notes, but leave notes added on another device for the server to append.
      await api.reorderNotes({ ids: order.ids, stamp: order.stamp });
      database = await getDatabase();
      const tx = database.transaction('meta', 'readwrite');
      const latest = pendingOrderSchema.parse(await tx.store.get('pendingOrder'));
      if (latest?.token === order.token) {await tx.store.delete('pendingOrder');}
      await tx.store.delete('activePull');
      await tx.done;
    } catch (error) {
      if (!(error instanceof ApiError && [0, 401, 409].includes(error.status))) {throw error;}
      if (error.status === 0 || error.status === 401) {connection = error.status === 0 ? 'offline' : 'unauthorized';}
    }
  }

  if (connection !== 'unauthorized') {try {
    if (!await pullAndMerge() && !await pullAndMerge()) {
      throw new Error('This device changed during both sync attempts. Sync again.');
    }
  } catch (error) {
    if (!(error instanceof ApiError && (error.status === 0 || error.status === 401))) {throw error;}
    connection = error.status === 0 ? 'offline' : 'unauthorized';
  }}
  return { notes: await localNotes(), pending: await pendingLocalChanges(), conflict, conflictCopies, missingAttachments, connection };
}

async function orderForUpload(database: IDBPDatabase<LocalDatabase>) {
  // Do not require writable notes storage to discover that there's no order
  // to upload. In particular, the subsequent GET must still observe a 401.
  const snapshot = database.transaction(['meta', 'notes']);
  const order = pendingOrderSchema.parse(await snapshot.objectStore('meta').get('pendingOrder'));
  if (!order || order.stamp) {
    const ids = order ? orderedIds(await snapshot.objectStore('notes').getAll()) : [];
    await snapshot.done;
    return order && { ...order, ids };
  }
  await snapshot.done;
  // Only an old {token} needs migration. It may have been replaced since the
  // readonly check, so re-read the slot AND its positions under the write lock.
  const migrate = database.transaction(['meta', 'notes'], 'readwrite');
  const meta = migrate.objectStore('meta');
  const current = pendingOrderSchema.parse(await meta.get('pendingOrder'));
  const ids = current ? orderedIds(await migrate.objectStore('notes').getAll()) : [];
  if (current && !current.stamp) {
    current.stamp = await advanceOrderClock(meta);
    await meta.put(current, 'pendingOrder');
  }
  await migrate.done;
  return current && { ...current, ids };
}

function orderedIds(rows: Array<unknown>) {
  return z.array(localNoteSchema).parse(rows).sort(boardOrder).map(note => note.id);
}

async function pullAndMerge(): Promise<boolean> {
    // Overlapping reads share a generation. Starting (or failing) another GET
    // does not change the replica. Only an ack, clear or committed merge fences it.
    const start = (await getDatabase()).transaction('meta', 'readwrite');
    const previous = z.uuid().optional().parse(await start.store.get('activePull'));
    const ticket = previous ?? crypto.randomUUID();
    if (!previous) {await start.store.put(ticket, 'activePull');}
    await start.done;
    const remote = await api.notes();
    const remoteIds = new Set(remote.notes.map(note => note.id));
    const transaction = (await getDatabase()).transaction(['notes', 'outbox', 'meta', 'blobs'], 'readwrite');
    if (await transaction.objectStore('meta').get('activePull') !== ticket) {await transaction.done; return false;}
    // A thrown schema error does not roll back successful requests in IDB.
    // Validate the entire input snapshot before any note/blob/ticket writes.
    const localRows = z.array(localNoteSchema).parse(await transaction.objectStore('notes').getAll());
    const localById = new Map(localRows.map(note => [note.id, note]));
    const pendingOrder = pendingOrderSchema.parse(await transaction.objectStore('meta').get('pendingOrder'));
    const pending = new Set(z.array(outboxSchema).parse(await transaction.objectStore('outbox').getAll()).map(item => item.noteId));
    for (const note of remote.notes) {if (!pending.has(note.id)) {
      const local = localById.get(note.id);
      for (const audio of local?.audio ?? []) {if (!note.audio.some(attachment => attachment.id === audio.id)) {
        for (const key of audioBlobKeys(audio)) {await transaction.objectStore('blobs').delete(key);}
      }}
      await transaction.objectStore('notes').put(pendingOrder && local ? { ...note, position: local.position } : note);
    }}
    for (const local of localRows) {
      if (local.version > 0 && !pending.has(local.id) && !remoteIds.has(local.id)) {
        await transaction.objectStore('notes').delete(local.id);
        for (const audio of local.audio) {for (const key of audioBlobKeys(audio)) {await transaction.objectStore('blobs').delete(key);}}
      }
    }
    await transaction.objectStore('meta').put(true, 'initialized');
    await transaction.objectStore('meta').delete('activePull');
    await transaction.done;
    return true;
}

export async function audioSource(audio: LocalAudio): Promise<string> {
  const database = await getDatabase();
  const blob = audio.blobId ? await database.get('blobs', audio.blobId) ?? await database.get('blobs', `audio:${audio.id}`) : await database.get('blobs', `audio:${audio.id}`);
  if (blob !== undefined) {return URL.createObjectURL(parseBlob(blob));}
  if (audio.blobId) {throw new Error('This recording is no longer available on this device.');}
  return audio.url;
}

export async function imageSource(image: LocalImage): Promise<string> {
  if (!image.blobId) {return image.url;}
  const blob = await (await getDatabase()).get('blobs', image.blobId);
  // An editor can still hold the pre-upload shape after acknowledgement.
  // Attachment IDs remain stable, so its synced URL is deterministic.
  if (blob === undefined) {return `/api/images/${image.id}`;}
  return URL.createObjectURL(parseBlob(blob));
}

async function conflictBytes(database: IDBPDatabase<LocalDatabase>, keys: Array<string>, url: string) {
  for (const key of keys) {
    const value = await database.get('blobs', key);
    if (value !== undefined) {return parseBlob(value);}
  }
  // Only a successful local miss AND confirmed remote absence authorize
  // omission. IDB errors, bad bytes, 401s, 5xx and disconnects remain retryable.
  try {return await attachmentBlob(url);} catch (error) {
    if (error instanceof ApiError && [404, 410].includes(error.status)) {return undefined;}
    throw error;
  }
}

function retirementManifest(note: Pick<Note, 'images' | 'audio'>): RecoveryMedia {
  return [...note.images.map(i => ({ kind: 'images' as const, id: i.id })), ...note.audio.map(a => ({ kind: 'audio' as const, id: a.id }))];
}

async function protectRetirement(database: IDBPDatabase<LocalDatabase>, entry: z.infer<typeof outboxSchema>) {
  // Pre-upgrade retries may lack a manifest. Never infer absence from a failed read.
  let manifest = entry.recoveryMedia;
  if (!manifest) {
    const source = (await api.notes()).notes.find(n => n.id === entry.noteId);
    manifest = source?.version === entry.expectedVersion ? retirementManifest(source) : [];
  }
  if (entry.recoveryMedia && manifest.every(item => item.bytes !== undefined)) {return true;}
  const staged: RecoveryMedia = [];
  for (const item of manifest) {
    const keys = [`blob:${item.id}`, ...(item.kind === 'audio' ? [`audio:${item.id}`] : [])];
    const bytes = item.bytes !== undefined ? item.bytes : await conflictBytes(database, keys, `/api/${item.kind}/${item.id}`) ?? null;
    staged.push({ ...item, bytes });
  }
  // The server request can outlive this tab and cannot be recalled. A later
  // checkpoint must inherit these bytes even if DELETE commits before sync.
  const tx = database.transaction('outbox', 'readwrite');
  const current = parseOptionalOperation(await tx.store.get(entry.noteId));
  const owned = current?.mutationId === entry.mutationId;
  if (owned && !current.recoveryMedia?.every(item => item.bytes !== undefined)) {
    await tx.store.put({ ...current, recoveryMedia: staged });
  }
  await tx.done;
  return owned;
}

async function cloneAsConflict(note: LocalNote, protectedMedia?: RecoveryMedia) {
  const database = await getDatabase();
  const id = crypto.randomUUID();
  const images: Array<LocalImage> = [];
  const blobs: Array<{ blobId: string; blob: Blob }> = [];
  const missingAttachments: Array<string> = [];
  const attachmentIds: Record<string, string | null> = {};
  const recoveryMedia: RecoveryMedia = [];
  for (const image of note.images) {
    const blob = protectedMedia?.find(item => item.kind === 'images' && item.id === image.id)?.bytes ?? await conflictBytes(database, image.blobId ? [image.blobId] : [], image.url || `/api/images/${image.id}`);
    recoveryMedia.push({ kind: 'images', id: image.id, bytes: blob ?? null });
    if (!blob) {missingAttachments.push(image.alt || 'Image'); attachmentIds[image.id] = null; continue;}
    const imageId = crypto.randomUUID();
    attachmentIds[image.id] = imageId;
    const blobId = `blob:${imageId}`;
    blobs.push({ blobId, blob });
    images.push({ ...image, id: imageId, url: '', blobId });
  }
  const audio: Array<LocalAudio> = [];
  for (const attachment of note.audio) {
    const blob = protectedMedia?.find(item => item.kind === 'audio' && item.id === attachment.id)?.bytes ?? await conflictBytes(database, audioBlobKeys(attachment), attachment.url || `/api/audio/${attachment.id}`);
    recoveryMedia.push({ kind: 'audio', id: attachment.id, bytes: blob ?? null });
    if (!blob) {missingAttachments.push(attachment.name || 'Audio'); attachmentIds[attachment.id] = null; continue;}
    const audioId = crypto.randomUUID();
    attachmentIds[attachment.id] = audioId;
    const blobId = `blob:${audioId}`;
    blobs.push({ blobId, blob });
    audio.push({ ...attachment, id: audioId, url: '', blobId });
  }
  const now = new Date().toISOString();
  const warning = missingAttachments.length ? `\n\nAttachments no longer available to copy: ${missingAttachments.join(', ')}.` : '';
  const bodySuffix = note.body.length + warning.length <= 20_000 ? warning : '';
  const copy: LocalNote = { ...note, id, title: conflictTitle(note.title), body: projectBody(note.body, bodySuffix), images, audio, version: 0, createdAt: now, updatedAt: now };
  return { note: copy, bodySuffix, blobs, recoveryMedia, missingAttachments, attachmentIds, operation: { noteId: id, type: 'save' as const, expectedVersion: 0, mutationId: crypto.randomUUID() } };
}

const editorRedirectSchema = z.object({ id: z.string(), attachments: z.record(z.string(), z.string().nullable()), bodySuffix: z.string().max(20_000).optional(), deleted: z.boolean().optional() });
type EditorRedirect = z.infer<typeof editorRedirectSchema>;
type MetaReader = Pick<IDBPObjectStore<LocalDatabase, ['meta'], 'meta'>, 'get'>;
const redirectKey = (session: string, id: string) => `editorRedirect:${session}:${id}`;

// Resolve under the caller's transaction: conflict retargeting and a queued
// writer must serialize, including media prepared before the conflict committed.
async function followRedirects(meta: MetaReader, id: string, session?: string) {
  const path: Array<{ from: string; key: string; value: EditorRedirect }> = [];
  if (session) {while (true) {
    const key = redirectKey(session, id);
    const value = editorRedirectSchema.optional().parse(await meta.get(key));
    if (!value) {break;}
    path.push({ from: id, key, value });
    if (id === value.id) {break;} // A terminal tombstone fences writers already targeting the copy.
    id = value.id;
  }}
  return { id, path, deleted: path.some(target => target.value.deleted) };
}

// A reload creates a new editor session, not a new share destination. Follow
// receipt-owned media mappings under the same transaction as the checkpoint.
async function editorTarget(meta: MetaReader, id: string, session?: string, shareId?: string) {
  const local = await followRedirects(meta, id, session);
  if (!shareId || local.deleted) {return local;}
  const owner = `share:${shareId}`;
  const destination = z.uuid().optional().parse(await meta.get(owner));
  if (!destination || destination === local.id) {return local;}
  const shared = await followRedirects(meta, local.id, owner);
  if (shared.id !== destination) {throw new Error('This share moved. Reopen it before saving.');}
  return { ...shared, path: [...local.path, ...shared.path] };
}

function conflictTitle(title: string) {
  const suffix = ' (conflict copy)';
  return title.endsWith(suffix) ? title : `${(title || 'Untitled').slice(0, 160 - suffix.length)}${suffix}`;
}

async function removeBlobs(note: LocalNote) {
  const database = await getDatabase();
  await Promise.all([...note.images, ...note.audio].flatMap(attachment => attachment.blobId ? [database.delete('blobs', attachment.blobId)] : []));
}

function audioBlobKeys(audio: LocalAudio): Array<string> {
  return [...(audio.blobId ? [audio.blobId] : []), `audio:${audio.id}`];
}

function reconcileAttachments<T extends { id: string; blobId?: string }>(local: Array<T>, uploaded: Array<T>): Array<T> {
  const byId = new Map(uploaded.map(attachment => [attachment.id, attachment]));
  return local.map(attachment => attachment.blobId ? byId.get(attachment.id) ?? attachment : attachment);
}

// A live editor of the source does not display the fork's generated notice.
// Apply the publication transform to its input as well as its baseline. An
// editor opened directly on the fork edits the real body without a transform.
function projectBody(body: string, suffix?: string) {
  if (!suffix || body.endsWith(suffix)) {return body;}
  if (body.length + suffix.length > 20_000) {throw new Error('The note and its attachment recovery notice exceed 20,000 characters. Shorten the note or reopen the copy.');}
  return body + suffix;
}

function forkBaseline(base: LocalNote, target: EditorRedirect): LocalNote {
  const mapped = <T extends { id: string }>(items: Array<T>) => items.flatMap(item => {
    const id = target.attachments[item.id];
    return id === null ? [] : [{ ...item, id: id ?? item.id }];
  });
  // A fork starts as a local v0. Never transfer the source's version to it.
  return { ...base, id: target.id, version: 0, title: conflictTitle(base.title), body: projectBody(base.body, target.bodySuffix), images: mapped(base.images), audio: mapped(base.audio) };
}

function contentKey(note: LocalNote) {
  return JSON.stringify([note.title, note.body, note.color, note.pinned, note.images.map(image => [image.id, image.rotation]), note.audio.map(audio => audio.id)]);
}

async function attachmentBlob(url: string): Promise<Blob> {
  let response: Response;
  try { response = await fetch(url); }
  catch { throw new ApiError('Could not download the attachment to preserve this conflict.', 0); }
  if (!response.ok) {throw new ApiError('Could not download the attachment to preserve this conflict.', response.status);}
  return response.blob();
}
