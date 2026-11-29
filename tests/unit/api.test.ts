import { noteResponseSchema, noteListResponseSchema } from '../fixtures/note-responses';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, readdir, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import type { Agent } from 'supertest';
import type { Express } from 'express';
import { createApp } from '../../src/server/app';
import { openDatabase } from '../../src/server/database';
import type { AppDatabase } from '../../src/server/database';
import { MAX_AUDIO_BYTES } from '../../src/shared/contracts';
import type { Environment } from '../../src/shared/contracts';
import { wavAudio } from '../fixtures/audio';

let directory: string;
let database: AppDatabase;
let app: Express;
let agent: Agent;
const password = 'correct horse battery staple';

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'shelf-test-'));
  const environment: Environment = { NODE_ENV: 'test', PORT: 3000, DATA_DIR: directory, SESSION_DAYS: 30 };
  database = openDatabase(environment);
  app = createApp(database, environment);
  agent = request.agent(app);
});
afterEach(async () => { database.close(); await rm(directory, { recursive: true, force: true }); });

async function setup() {
  const response = await agent.post('/api/auth/setup').send({ password });
  expect(response.status).toBe(201);
}

describe('authentication gates', () => {
  it('allows same-origin microphone/blob playback and upgrades insecure resources only in production', async () => {
    const development = await request(app).get('/api/auth/status');
    expect(development.headers['permissions-policy']).toContain('microphone=(self)');
    expect(development.headers['content-security-policy']).toContain("media-src 'self' blob:");
    expect(development.headers['content-security-policy']).not.toContain('upgrade-insecure-requests');
    const productionApp = createApp(database, { NODE_ENV: 'production', PORT: 3000, DATA_DIR: directory, SESSION_DAYS: 30 });
    expect((await request(productionApp).get('/api/auth/status')).headers['content-security-policy']).toContain('upgrade-insecure-requests');
  });

  it('sets up exactly one owner and stores an opaque server-side session', async () => {
    expect((await agent.get('/api/auth/status')).body).toEqual({ authenticated: false, setupRequired: true });
    expect((await agent.post('/api/auth/setup').send({ password: 'short' })).status).toBe(400);
    const setupResponse = await agent.post('/api/auth/setup').send({ password });
    expect(setupResponse.headers['set-cookie'][0]).toContain('shelf_session=');
    expect(setupResponse.headers['set-cookie'][0]).toContain('HttpOnly');
    expect(setupResponse.headers['set-cookie'][0]).toContain('SameSite=Strict');
    expect(database.prepare('SELECT password_hash FROM owner').get()).not.toMatchObject({ password_hash: password });
    expect(database.prepare('SELECT count(*) AS count FROM sessions').get()).toEqual({ count: 1 });
    expect((await agent.post('/api/auth/setup').send({ password })).status).toBe(409);
    expect((await agent.get('/api/auth/status')).body.authenticated).toBe(true);
  });

  it('rejects unauthenticated, incorrect, and cross-site requests', async () => {
    expect((await request(app).get('/api/notes')).status).toBe(401);
    await setup();
    expect((await request(app).post('/api/auth/login').send({ password: `${password}!` })).status).toBe(401);
    expect((await agent.post('/api/auth/logout').set('Sec-Fetch-Site', 'cross-site')).status).toBe(403);
  });

  it('accepts an HTTPS origin when TLS terminates before the HTTP application', async () => {
    const response = await request(app)
      .post('/api/auth/setup')
      .set('Host', 'shelf.example.ts.net:4444')
      .set('Origin', 'https://shelf.example.ts.net:4444')
      .send({ password: 'short' });
    expect(response.status).toBe(400);
    expect(response.body.error).not.toBe('Request origin is not allowed.');
  });
});

describe('first-create retirement', () => {
  it('fences a delayed duplicate when a legacy delete removed the note between proof and retry', async () => {
    await setup();
    const id = crypto.randomUUID(), createId = crypto.randomUUID();
    const path = `/api/notes/${id}`;
    const payload = JSON.stringify({ id, createId, title: 'Delete me', body: '', color: 'paper', pinned: false, expectedVersion: 0, retainedImageIds: [] });
    const deliverFirstSave = () => agent.put(path).field('payload', payload);
    expect((await deliverFirstSave()).status).toBe(201);
    const proof = await agent.delete(path).send({ expectedVersion: 0, retireId: true });
    expect(proof.status).toBe(409); expect(proof.body).toMatchObject({ createId, note: { id, version: 1 } });
    expect((await agent.delete(path).send({ expectedVersion: 1 })).status).toBe(204);
    // The row and its creation record are gone. Absence is not a live foreign note.
    expect((await agent.delete(path).send({ expectedVersion: 1, expectedCreateId: createId, retireId: true })).status).toBe(204);
    expect((await deliverFirstSave()).status).toBe(409);
    expect(noteListResponseSchema.parse((await agent.get('/api/notes')).body).notes).toEqual([]);
  });
});

describe('storage', () => {
  it('keeps owner and notes when a stopped database is moved to the Shelf filename', async () => {
    await setup();
    const id = crypto.randomUUID();
    expect((await agent.put(`/api/notes/${id}`).field('payload', JSON.stringify({
      id, title: 'Existing note', body: 'Still here', color: 'paper', pinned: false, expectedVersion: 0, retainedImageIds: [],
    }))).status).toBe(201);
    database.close();
    await rename(join(directory, 'shelf.sqlite'), join(directory, 'jot.sqlite'));
    await rename(join(directory, 'jot.sqlite'), join(directory, 'shelf.sqlite'));
    database = openDatabase({ NODE_ENV: 'test', PORT: 3000, DATA_DIR: directory, SESSION_DAYS: 30 });
    expect(database.prepare('SELECT count(*) AS count FROM owner').get()).toEqual({ count: 1 });
    expect(database.prepare('SELECT title FROM notes WHERE id = ?').get(id)).toEqual({ title: 'Existing note' });
    expect(await readdir(directory)).not.toContain('jot.sqlite');
  });
});

describe('image rotation', () => {
  it('persists lossless orientation on uploads and retained images, preserving it for old clients', async () => {
    await setup();
    const id = crypto.randomUUID();
    const imageId = crypto.randomUUID();
    const input = { id, title: 'Rotation', body: '', color: 'paper', pinned: false, expectedVersion: 0, retainedImageIds: [] };
    const created = await agent.put(`/api/notes/${id}`).field('payload', JSON.stringify({ ...input, newImageIds: [imageId], imageRotations: [{ id: imageId, rotation: 90 }] }))
      .attach('images', 'tests/fixtures/image.jpg');
    expect(created.status).toBe(201);
    expect(noteResponseSchema.parse(created.body).note.images[0]).toMatchObject({ id: imageId, rotation: 90 });
    const original = await readFile('tests/fixtures/image.jpg');
    expect((await agent.get(noteResponseSchema.parse(created.body).note.images[0].url)).body).toEqual(original);
    const retained = { ...input, retainedImageIds: [imageId], expectedVersion: 1 };
    const updated = await agent.put(`/api/notes/${id}`).field('payload', JSON.stringify({ ...retained, imageRotations: [{ id: imageId, rotation: 270 }] }));
    expect(updated.status).toBe(200);
    expect(noteResponseSchema.parse(updated.body).note.images[0].rotation).toBe(270);
    const oldClient = await agent.put(`/api/notes/${id}`).field('payload', JSON.stringify({ ...retained, expectedVersion: 2 }));
    expect(oldClient.status).toBe(200);
    expect(noteResponseSchema.parse(oldClient.body).note.images[0].rotation).toBe(270);
    const reset = await agent.put(`/api/notes/${id}`).field('payload', JSON.stringify({ ...retained, expectedVersion: 3, imageRotations: [{ id: imageId, rotation: 0 }] }));
    expect(reset.status).toBe(200);
    expect(noteListResponseSchema.parse((await agent.get('/api/notes')).body).notes[0].images[0].rotation).toBe(0);
    expect((await agent.get(noteResponseSchema.parse(created.body).note.images[0].url)).body).toEqual(original);
  });

  it('rejects invalid, duplicate and foreign rotation metadata without changing the note', async () => {
    await setup();
    const id = crypto.randomUUID();
    const input = { id, title: 'Rotation', body: '', color: 'paper', pinned: false, expectedVersion: 0, retainedImageIds: [] };
    const created = await agent.put(`/api/notes/${id}`).field('payload', JSON.stringify(input)).attach('images', 'tests/fixtures/image.jpg');
    expect(created.status).toBe(201);
    const imageId = noteResponseSchema.parse(created.body).note.images[0].id;
    const retained = { ...input, expectedVersion: 1, retainedImageIds: [imageId] };
    for (const imageRotations of [
      [{ id: imageId, rotation: 45 }], [{ id: imageId, rotation: -90 }],
      [{ id: crypto.randomUUID(), rotation: 90 }],
      [{ id: imageId, rotation: 90 }, { id: imageId, rotation: 180 }],
    ]) {
      expect((await agent.put(`/api/notes/${id}`).field('payload', JSON.stringify({ ...retained, imageRotations }))).status).toBe(400);
    }
    const otherId = crypto.randomUUID();
    expect((await agent.put(`/api/notes/${otherId}`).field('payload', JSON.stringify({ ...input, id: otherId, imageRotations: [{ id: imageId, rotation: 90 }] }))).status).toBe(400);
    expect(noteListResponseSchema.parse((await agent.get('/api/notes')).body).notes[0]).toMatchObject({ version: 1, images: [{ id: imageId, rotation: 0 }] });
  });
});

const payload = (id = crypto.randomUUID()) => ({ id, title: '', body: '', color: 'paper', pinned: false, expectedVersion: 0, retainedImageIds: [], retainedAudioIds: [] as Array<string> });

describe('wire-response test contracts', () => {
  const image = { id: crypto.randomUUID(), url: `/api/images/${crypto.randomUUID()}`, alt: '', mimeType: 'image/jpeg', width: 1, height: 1, size: 1, rotation: 0, unexpected: 'keep-image-field' };
  const note = { id: crypto.randomUUID(), title: '', body: '', color: 'paper', pinned: false, position: 0, version: 1, createdAt: '2026-11-20T00:00:00.000Z', updatedAt: '2026-11-20T00:00:00.000Z', images: [image], audio: [], unexpected: 'keep-note-field' };

  it('retains extra wire fields so equality assertions cannot silently lose them', () => {
    const response = { note, unexpected: 'keep-response-field' };
    expect(noteResponseSchema.parse(response)).toEqual(response);
    expect(noteListResponseSchema.parse({ notes: [note] })).toEqual({ notes: [note] });
  });

  it('does not supply absent fields that the application schema normally defaults', () => {
    const { audio: _audio, ...withoutAudio } = note;
    const { rotation: _rotation, ...withoutRotation } = image;
    expect(() => noteResponseSchema.parse({ note: withoutAudio })).toThrow();
    expect(() => noteResponseSchema.parse({ note: { ...note, images: [withoutRotation] } })).toThrow();
  });
});

describe('audio attachments', () => {

  it('stores audio-only notes, authenticates playback, supports ranges and downloads, and removes bytes', async () => {
    await setup();
    const input = payload();
    const bytes = wavAudio();
    const created = await agent.put(`/api/notes/${input.id}`).field('payload', JSON.stringify(input))
      .attach('audio', bytes, { filename: 'A sound.wav', contentType: 'audio/wav' });
    expect(created.status).toBe(201);
    const audio = noteResponseSchema.parse(created.body).note.audio[0];
    expect(audio).toMatchObject({ name: 'A sound.wav', mimeType: 'audio/wav', size: bytes.length, duration: 1 });
    expect((await request(app).get(audio.url)).status).toBe(401);
    const playback = await agent.get(audio.url).set('Range', 'bytes=0-43');
    expect(playback.status).toBe(206);
    expect(playback.headers['content-range']).toBe(`bytes 0-43/${bytes.length}`);
    expect(playback.headers['content-type']).toContain('audio/wav');
    expect(playback.headers['cache-control']).toContain('no-store');
    expect((await agent.get(`${audio.url}?download=1`)).headers['content-disposition']).toContain('A sound.wav');
    const removed = await agent.put(`/api/notes/${input.id}`).field('payload', JSON.stringify({ ...input, expectedVersion: 1 }));
    expect(removed.status).toBe(200);
    expect(noteResponseSchema.parse(removed.body).note.audio).toEqual([]);
    expect(await readdir(join(directory, 'audio'))).toEqual([]);
    await expect.poll(() => readdir(join(directory, 'uploads'))).toEqual([]);
    expect((await agent.get(audio.url)).status).toBe(404);
  });

  it('uploads real Ogg Opus audio and normalizes its codec-qualified MIME type', async () => {
    await setup();
    const input = payload();
    const created = await agent.put(`/api/notes/${input.id}`).field('payload', JSON.stringify(input))
      .attach('audio', 'tests/fixtures/audio.opus');
    expect(created.status).toBe(201);
    expect(noteResponseSchema.parse(created.body).note.audio[0]).toMatchObject({ name: 'audio.opus', mimeType: 'audio/ogg' });
    expect(noteResponseSchema.parse(created.body).note.audio[0].duration).toBeGreaterThan(0);
    const playback = await agent.get(noteResponseSchema.parse(created.body).note.audio[0].url);
    expect(playback.status).toBe(200);
    expect(playback.headers['content-type']).toContain('audio/ogg');
    expect(playback.body).toEqual(await readFile('tests/fixtures/audio.opus'));
  });

  it('supports more than six audio files alongside images, retains their order, and preserves audio for old clients', async () => {
    await setup();
    const input = payload();
    let upload = agent.put(`/api/notes/${input.id}`).field('payload', JSON.stringify(input));
    for (let index = 0; index < 9; index++) {upload = upload.attach('audio', wavAudio(), { filename: `${index}.wav`, contentType: 'audio/wav' });}
    const created = await upload.attach('images', 'tests/fixtures/image.jpg');
    expect(created.status).toBe(201);
    expect(noteResponseSchema.parse(created.body).note.audio.map((audio: { name: string }) => audio.name)).toEqual(Array.from({ length: 9 }, (_, index) => `${index}.wav`));
    const audioIds = noteResponseSchema.parse(created.body).note.audio.map((audio: { id: string }) => audio.id).reverse();
    const updated = await agent.put(`/api/notes/${input.id}`).field('payload', JSON.stringify({ ...input, retainedImageIds: [noteResponseSchema.parse(created.body).note.images[0].id], retainedAudioIds: audioIds, expectedVersion: 1 }));
    expect(updated.status).toBe(200);
    expect(noteResponseSchema.parse(updated.body).note.audio.map((audio: { id: string }) => audio.id)).toEqual(audioIds);
    const { retainedAudioIds: _omitted, ...oldInput } = input;
    const oldClient = await agent.put(`/api/notes/${input.id}`).field('payload', JSON.stringify({ ...oldInput, title: 'Older client edit', expectedVersion: 2 }));
    expect(oldClient.status).toBe(200);
    expect(noteResponseSchema.parse(oldClient.body).note.audio.map((audio: { id: string }) => audio.id)).toEqual(audioIds);
    expect((await agent.delete(`/api/notes/${input.id}`).send({ expectedVersion: 3 })).status).toBe(204);
    await expect.poll(() => readdir(join(directory, 'audio'))).toEqual([]);
  });

  it('allows audio above 25 MB and rejects audio above 100 MB without leaving temporary files', async () => {
    await setup();
    const input = payload();
    const bytes = Buffer.concat([wavAudio(), Buffer.alloc(26 * 1024 * 1024)]);
    const created = await agent.put(`/api/notes/${input.id}`).field('payload', JSON.stringify(input))
      .attach('audio', bytes, { filename: 'large.wav', contentType: 'audio/wav' });
    expect(created.status).toBe(201);
    expect(noteResponseSchema.parse(created.body).note.audio[0].size).toBe(bytes.length);
    const rejected = await agent.put(`/api/notes/${input.id}`).field('payload', JSON.stringify({ ...input, expectedVersion: 1 }))
      .attach('audio', Buffer.alloc(MAX_AUDIO_BYTES + 1), { filename: 'too-large.wav', contentType: 'audio/wav' });
    expect(rejected.status).toBe(400);
    expect(rejected.body.error).toContain('100 MB');
    await expect.poll(() => readdir(join(directory, 'uploads'))).toEqual([]);
    expect(noteListResponseSchema.parse((await agent.get('/api/notes')).body).notes[0].version).toBe(1);
  });

  it('rejects fake audio, empty files, and attachments belonging to another note, without orphaning files', async () => {
    await setup();
    const input = payload();
    const fake = await agent.put(`/api/notes/${input.id}`).field('payload', JSON.stringify(input))
      .attach('audio', wavAudio(), { filename: 'valid.wav', contentType: 'audio/wav' })
      .attach('audio', Buffer.from('<script>fake</script>'), { filename: 'fake.mp3', contentType: 'audio/mpeg' });
    expect(fake.status).toBe(400);
    expect(await readdir(join(directory, 'audio'))).toEqual([]);
    await expect.poll(() => readdir(join(directory, 'uploads'))).toEqual([]);
    const empty = await agent.put(`/api/notes/${input.id}`).field('payload', JSON.stringify(input))
      .attach('audio', Buffer.alloc(0), { filename: 'empty.wav', contentType: 'audio/wav' });
    expect(empty.status).toBe(400);
    const created = await agent.put(`/api/notes/${input.id}`).field('payload', JSON.stringify(input))
      .attach('audio', wavAudio(), { filename: 'real.wav', contentType: 'audio/wav' });
    const other = payload();
    const foreign = await agent.put(`/api/notes/${other.id}`).field('payload', JSON.stringify({ ...other, retainedAudioIds: [noteResponseSchema.parse(created.body).note.audio[0].id] }));
    expect(foreign.status).toBe(400);
    expect(foreign.body.error).toContain('does not belong');
  });

  it('keeps one winner when concurrent audio saves start at the same version', async () => {
    await setup();
    const input = payload();
    const responses = await Promise.all(['one', 'two'].map(name => agent.put(`/api/notes/${input.id}`).field('payload', JSON.stringify({ ...input, title: name }))
      .attach('audio', wavAudio(), { filename: `${name}.wav`, contentType: 'audio/wav' })));
    expect(responses.map(response => response.status).sort((a, b) => a - b)).toEqual([201, 409]);
    expect(await readdir(join(directory, 'audio'))).toHaveLength(1);
    await expect.poll(() => readdir(join(directory, 'uploads'))).toEqual([]);
    expect(noteListResponseSchema.parse((await agent.get('/api/notes')).body).notes[0].version).toBe(1);
  });
});

describe('notes API', () => {
  it.each(['blue', 'orange', 'rose'])('creates and updates %s notes', async color => {
    await setup();
    const id = crypto.randomUUID();
    const payload = { id, title: 'New color', body: '', color, pinned: false, expectedVersion: 0, retainedImageIds: [] };
    const created = await agent.put(`/api/notes/${id}`).field('payload', JSON.stringify(payload));
    expect(created.status).toBe(201);
    expect(noteResponseSchema.parse(created.body).note.color).toBe(color);
    const updated = await agent.put(`/api/notes/${id}`).field('payload', JSON.stringify({ ...payload, title: 'Updated', expectedVersion: 1 }));
    expect(updated.status).toBe(200);
    expect(noteListResponseSchema.parse((await agent.get('/api/notes')).body).notes[0]).toMatchObject({ color, title: 'Updated', version: 2 });
  });

  it('validates, creates, updates, detects conflicts, and deletes a note', async () => {
    await setup();
    const id = crypto.randomUUID();
    const payload = { id, title: 'A note', body: 'Hello', color: 'mint', pinned: true, expectedVersion: 0, retainedImageIds: [] };
    expect((await agent.put(`/api/notes/${id}`).field('payload', JSON.stringify({ ...payload, color: 'unknown' }))).status).toBe(400);
    const created = await agent.put(`/api/notes/${id}`).field('payload', JSON.stringify(payload));
    expect(created.status).toBe(201);
    expect(noteResponseSchema.parse(created.body).note).toMatchObject({ id, title: 'A note', version: 1, pinned: true });
    const updated = await agent.put(`/api/notes/${id}`).field('payload', JSON.stringify({ ...payload, title: 'Updated', expectedVersion: 1 }));
    expect(noteResponseSchema.parse(updated.body).note).toMatchObject({ title: 'Updated', version: 2 });
    const conflict = await agent.put(`/api/notes/${id}`).field('payload', JSON.stringify({ ...payload, expectedVersion: 1 }));
    expect(conflict.status).toBe(409);
    expect(noteResponseSchema.parse(conflict.body).note.version).toBe(2);
    expect((await agent.delete(`/api/notes/${id}`).send({ expectedVersion: 1 })).status).toBe(409);
    expect((await agent.delete(`/api/notes/${id}`).send({ expectedVersion: 2 })).status).toBe(204);
    expect(noteListResponseSchema.parse((await agent.get('/api/notes')).body).notes).toEqual([]);
  });

  it('accepts a version-zero deletion for an unsynced note without deleting a saved note', async () => {
    await setup();
    const id = crypto.randomUUID();
    expect((await agent.delete(`/api/notes/${id}`).send({ expectedVersion: 0 })).status).toBe(204);
    const payload = { id, title: 'Keep me', body: '', color: 'paper', pinned: false, expectedVersion: 0, retainedImageIds: [] };
    expect((await agent.put(`/api/notes/${id}`).field('payload', JSON.stringify(payload))).status).toBe(201);
    const conflict = await agent.delete(`/api/notes/${id}`).send({ expectedVersion: 0 });
    expect(conflict.status).toBe(409);
    expect(noteResponseSchema.parse(conflict.body).note).toMatchObject({ id, title: 'Keep me', version: 1 });
    expect(noteListResponseSchema.parse((await agent.get('/api/notes')).body).notes).toHaveLength(1);
    for (const expectedVersion of [-1, 0.5, '0', null]) {
      expect((await agent.delete(`/api/notes/${id}`).send({ expectedVersion })).status).toBe(400);
    }
  });

  it('reorders notes without changing their edit versions, and keeps that order after edits', async () => {
    await setup();
    const ids = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    for (const [index, id] of ids.entries()) {
      expect((await agent.put(`/api/notes/${id}`).field('payload', JSON.stringify({ id, title: `Note ${index}`, body: '', color: 'paper', pinned: false, expectedVersion: 0, retainedImageIds: [] }))).status).toBe(201);
    }
    expect((await agent.put('/api/notes/order').send({ ids: [ids[0], ids[2], ids[1]] })).status).toBe(200);
    expect(noteListResponseSchema.parse((await agent.get('/api/notes')).body).notes.map((note: { id: string }) => note.id)).toEqual([ids[0], ids[2], ids[1]]);
    expect((await agent.put('/api/notes/order').send({ ids: [ids[0]] })).status).toBe(200);
    expect(noteListResponseSchema.parse((await agent.get('/api/notes')).body).notes.map((note: { id: string }) => note.id)).toEqual([ids[0], ids[2], ids[1]]);
    expect((await agent.put('/api/notes/order').send({ ids: [ids[0], ids[0]] })).status).toBe(400);
    expect((await agent.put('/api/notes/order').send({ ids: [crypto.randomUUID()] })).status).toBe(409);
    const updated = await agent.put(`/api/notes/${ids[1]}`).field('payload', JSON.stringify({ id: ids[1], title: 'Edited', body: '', color: 'paper', pinned: false, expectedVersion: 1, retainedImageIds: [] }));
    expect(updated.status).toBe(200);
    expect(noteListResponseSchema.parse((await agent.get('/api/notes')).body).notes.map((note: { id: string }) => note.id)).toEqual([ids[0], ids[2], ids[1]]);
  });

  it('accepts images above 10 MB and rejects images above 20 MB', async () => {
    await setup();
    const id = crypto.randomUUID();
    const payload = { id, title: '', body: '', color: 'paper', pinned: false, expectedVersion: 0, retainedImageIds: [] };
    const jpeg = await readFile('tests/fixtures/image.jpg');
    const image = Buffer.concat([jpeg, Buffer.alloc(11 * 1024 * 1024)]);
    const accepted = await agent.put(`/api/notes/${id}`).field('payload', JSON.stringify(payload))
      .attach('images', image, { filename: 'large.jpg', contentType: 'image/jpeg' });
    expect(accepted.status).toBe(201);
    expect(noteResponseSchema.parse(accepted.body).note.images[0].size).toBe(image.length);

    const oversized = Buffer.concat([jpeg, Buffer.alloc(20 * 1024 * 1024)]);
    const rejected = await agent.put(`/api/notes/${id}`).field('payload', JSON.stringify({ ...payload, expectedVersion: 1 }))
      .attach('images', oversized, { filename: 'too-large.jpg', contentType: 'image/jpeg' });
    expect(rejected.status).toBe(400);
    expect(rejected.body.error).toBe('Images must be under 20 MB.');
  });

  it('rejects duplicate retained images without modifying the note', async () => {
    await setup();
    const id = crypto.randomUUID();
    const payload = { id, title: 'Original', body: '', color: 'paper', pinned: false, expectedVersion: 0, retainedImageIds: [] };
    const created = await agent.put(`/api/notes/${id}`).field('payload', JSON.stringify(payload)).attach('images', 'tests/fixtures/image.jpg');
    expect(created.status).toBe(201);
    const imageId = noteResponseSchema.parse(created.body).note.images[0].id;
    const rejected = await agent.put(`/api/notes/${id}`).field('payload', JSON.stringify({ ...payload, title: 'Changed', expectedVersion: 1, retainedImageIds: [imageId, imageId] }));
    expect(rejected.status).toBe(400);
    expect(noteListResponseSchema.parse((await agent.get('/api/notes')).body).notes).toEqual([noteResponseSchema.parse(created.body).note]);
  });

  it('rejects truncated images as client errors and cleans up staged files', async () => {
    await setup();
    const id = crypto.randomUUID();
    const payload = { id, title: '', body: '', color: 'paper', pinned: false, expectedVersion: 0, retainedImageIds: [] };
    const jpeg = await readFile('tests/fixtures/image.jpg');
    const response = await agent.put(`/api/notes/${id}`).field('payload', JSON.stringify(payload))
      .attach('images', 'tests/fixtures/image.jpg')
      .attach('images', jpeg.subarray(0, 20), { filename: 'truncated.jpg', contentType: 'image/jpeg' });
    expect(response.status).toBe(400);
    expect(response.body.error).toContain('valid');
    expect(noteListResponseSchema.parse((await agent.get('/api/notes')).body).notes).toEqual([]);
    expect(await readdir(join(directory, 'images'))).toEqual([]);
    expect(await readdir(join(directory, 'uploads'))).toEqual([]);
  });

  it('rejects files whose bytes do not match an accepted image format', async () => {
    await setup();
    const id = crypto.randomUUID();
    const payload = { id, title: '', body: '', color: 'paper', pinned: false, expectedVersion: 0, retainedImageIds: [] };
    const response = await agent.put(`/api/notes/${id}`).field('payload', JSON.stringify(payload)).attach('images', Buffer.from('<svg/>'), { filename: 'fake.jpg', contentType: 'image/jpeg' });
    expect(response.status).toBe(400);
    expect(response.body.error).toContain('JPG');
  });
});
