import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { link, rm } from 'node:fs/promises';
import { join } from 'node:path';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { fileTypeFromFile } from 'file-type';
import helmet from 'helmet';
import { MulterError } from 'multer';
import type { Logger } from 'pino';
import sharp from 'sharp';
import type { Metadata } from 'sharp';
import { ZodError } from 'zod';
import { authStatusSchema, credentialsSchema, deleteNoteSchema, noteIdParamsSchema, noteWriteSchema, reorderNotesSchema, isVideo, MAX_VIDEO_BYTES } from '../shared/contracts.js';
import type { Environment, Note } from '../shared/contracts.js';
import { createOwner, createSession, destroySession, hasOwner, isAuthenticated, requireAuthentication, verifyOwner } from './auth.js';
import { readNote, readNotes } from './database.js';
import type { AppDatabase } from './database.js';
import { inspectAudio } from './audio-files.js';
import { inspectVideo } from './video-files.js';
import { noteUploadFiles, withNoteUploads } from './note-uploads.js';
import { logger, recordRequestError, requestLogger, requestLogging, safeError } from './logging.js';

const acceptedTypes = new Map([
  ['image/jpeg', 'jpg'], ['image/png', 'png'], ['image/webp', 'webp'], ['image/gif', 'gif'],
]);

export function createApp(database: AppDatabase, environment: Environment, log: Logger = logger) {
  const app = express();
  app.use(requestLogging(log));
  const imageDirectory = join(environment.DATA_DIR, 'images');
  const audioDirectory = join(environment.DATA_DIR, 'audio');
  const uploadDirectory = join(environment.DATA_DIR, 'uploads');
  // Incomplete request files from a stopped process are never note attachments.
  rmSync(uploadDirectory, { recursive: true, force: true });
  for (const directory of [imageDirectory, audioDirectory, uploadDirectory]) {mkdirSync(directory, { recursive: true, mode: 0o700 });}

  app.set('trust proxy', 'loopback');
  app.disable('x-powered-by');
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", 'blob:', 'data:'],
        mediaSrc: ["'self'", 'blob:'],
        connectSrc: ["'self'"],
        workerSrc: ["'self'"],
        manifestSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        frameAncestors: ["'none'"],
        formAction: ["'self'"],
        upgradeInsecureRequests: environment.NODE_ENV === 'production' ? [] : null,
      },
    },
    crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
    strictTransportSecurity: environment.NODE_ENV === 'production' ? { maxAge: 300 } : false,
  }));
  app.use((_request, response, next) => {
    response.setHeader('Permissions-Policy', 'camera=(), geolocation=(), microphone=(self)');
    next();
  });
  app.use(express.json({ limit: '32kb' }));
  app.use('/api', rejectCrossSiteRequests);

  const authLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 10, standardHeaders: 'draft-8', legacyHeaders: false });
  app.get('/api/auth/status', (request, response) => {
    response.json(authStatusSchema.parse({ authenticated: isAuthenticated(database, request), setupRequired: !hasOwner(database) }));
  });
  app.post('/api/auth/setup', authLimiter, async (request, response) => {
    if (hasOwner(database)) {return response.status(409).json({ error: 'Owner setup is already complete.' });}
    const { password } = credentialsSchema.parse(request.body);
    try {
      await createOwner(database, password);
    } catch (error) {
      if (hasOwner(database)) {return response.status(409).json({ error: 'Owner setup is already complete.' });}
      throw error;
    }
    createSession(database, environment, response, environment.NODE_ENV === 'production' || request.secure);
    response.status(201).json({ ok: true });
  });
  app.post('/api/auth/login', authLimiter, async (request, response) => {
    const { password } = credentialsSchema.parse(request.body);
    if (!(await verifyOwner(database, password))) {return response.status(401).json({ error: 'Incorrect password.' });}
    createSession(database, environment, response, environment.NODE_ENV === 'production' || request.secure);
    response.json({ ok: true });
  });
  app.post('/api/auth/logout', (request, response) => {
    destroySession(database, request, response);
    response.setHeader('Clear-Site-Data', '"cookies"');
    response.json({ ok: true });
  });

  app.use('/api', requireAuthentication(database));
  app.get('/api/notes', (_request, response) => response.json({ notes: readNotes(database) }));
  app.put('/api/notes/order', (request, response) => {
    const { ids, stamp } = reorderNotesSchema.parse(request.body);
    const accepted = database.transaction(() => {
      // Order revisions belong to one local replica, not a global device clock.
      // A delayed upload from that replica cannot undo one already accepted.
      if (stamp) {
        const latest = database.prepare<[string], { revision: number }>('SELECT revision FROM order_clocks WHERE device = ?').get(stamp.device);
        if (latest && latest.revision >= stamp.revision) {return true;}
      }
      const existing = database.prepare<Array<unknown>, { id: string }>('SELECT id FROM notes ORDER BY position ASC, updated_at DESC, id ASC').all();
      const known = new Set(existing.map(note => note.id));
      if (ids.some(id => !known.has(id))) {return false;}
      const requested = new Set(ids);
      const ordered = [...ids, ...existing.filter(note => !requested.has(note.id)).map(note => note.id)];
      const update = database.prepare('UPDATE notes SET position = ? WHERE id = ?');
      ordered.forEach((id, index) => update.run(index, id));
      if (stamp) {database.prepare('INSERT OR REPLACE INTO order_clocks(device,revision) VALUES (?,?)').run(stamp.device, stamp.revision);}
      return true;
    })();
    if (!accepted) {return response.status(409).json({ error: 'The notes changed. Try reordering again.' });}
    response.json({ ok: true });
  });
  app.get('/api/images/:id', (request, response) => {
    const { id } = noteIdParamsSchema.parse(request.params);
    const image = database.prepare<Array<unknown>, { filename: string; mime_type: string }>('SELECT filename, mime_type FROM images WHERE id = ?').get(id);
    if (!image) {return response.status(404).json({ error: 'Image not found.' });}
    if (isVideo(image.mime_type)) {response.setHeader('Cache-Control', 'private, no-store');}
    response.type(image.mime_type).sendFile(image.filename, { root: imageDirectory, dotfiles: 'deny' });
  });

  app.get('/api/audio/:id', (request, response) => {
    const { id } = noteIdParamsSchema.parse(request.params);
    const audio = database.prepare<Array<unknown>, { filename: string; mime_type: string; name: string }>('SELECT filename, mime_type, name FROM audio WHERE id = ?').get(id);
    if (!audio) {return response.status(404).json({ error: 'Audio not found.' });}
    response.setHeader('Cache-Control', 'private, no-store');
    if (request.query.download === '1') {response.attachment(audio.name);}
    response.type(audio.mime_type).sendFile(audio.filename, { root: audioDirectory, dotfiles: 'deny' });
  });

  app.put('/api/notes/:id', withNoteUploads(uploadDirectory, async (request, response) => {
    const { id } = noteIdParamsSchema.parse(request.params);
    const attachments = noteUploadFiles(request);
    const files = attachments.images ?? [];
    const audioFiles = attachments.audio ?? [];
    let rawPayload: unknown;
    const fields: unknown = request.body;
    const payload = typeof fields === 'object' && fields !== null && 'payload' in fields ? fields.payload : undefined;
    try { rawPayload = JSON.parse(String(payload)); }
    catch { return response.status(400).json({ error: 'Invalid note payload.' }); }
    const input = noteWriteSchema.parse(rawPayload);
    if (input.newImageIds && input.newImageIds.length !== files.length) {return response.status(400).json({ error: 'Image IDs do not match the uploaded files.' });}
    if (input.newAudio && input.newAudio.length !== audioFiles.length) {return response.status(400).json({ error: 'Audio metadata does not match the uploaded files.' });}
    if (input.id !== id) {return response.status(400).json({ error: 'Note ID does not match the URL.' });}
    if (input.retainedImageIds.length + files.length > 6) {return response.status(400).json({ error: 'Up to 6 images or videos per note.' });}

    const retired = database.prepare('SELECT 1 FROM retired_note_ids WHERE id=?');
    const current = readNote(database, id);
    if (input.expectedVersion === 'conflict-only') {throw new NoteConflictError(current);}
    if (!current && retired.get(id)) {throw new NoteConflictError(undefined);}
    const retainedAudioIds = input.retainedAudioIds ?? current?.audio.map(audio => audio.id) ?? [];
    if (!current && !input.checkpointed && !input.title && !input.body && input.retainedImageIds.length + files.length + retainedAudioIds.length + audioFiles.length === 0) {
      return response.status(400).json({ error: 'Add some text, an image, video or audio first.' });
    }
    if ((current?.version ?? 0) !== input.expectedVersion) {
      return response.status(409).json({ error: 'This note changed on another device.', note: current });
    }
    const retained = new Set(input.retainedImageIds);
    if ([...retained].some(imageId => !current?.images.some(image => image.id === imageId))) {
      return response.status(400).json({ error: 'An attached image does not belong to this note.' });
    }

    const imageIds = new Set([...input.retainedImageIds, ...(input.newImageIds ?? [])]);
    if (input.imageRotations?.some(image => !imageIds.has(image.id))) {
      return response.status(400).json({ error: 'A rotated image does not belong to this note.' });
    }

    if (input.imageRotations?.some(image => image.rotation !== 0 && current?.images.some(item => item.id === image.id && isVideo(item.mimeType)))) {
      return response.status(400).json({ error: 'Videos cannot be rotated.' });
    }

    const retainedAudio = new Set(retainedAudioIds);
    if ([...retainedAudio].some(audioId => !current?.audio.some(audio => audio.id === audioId))) {
      return response.status(400).json({ error: 'An audio attachment does not belong to this note.' });
    }

    if (input.newImageIds?.some(imageId => database.prepare('SELECT id FROM images WHERE id=?').get(imageId))) {
      return response.status(400).json({ error: 'An uploaded image ID is already in use.' });
    }
    if (input.newAudio?.some(audio => database.prepare('SELECT id FROM audio WHERE id=?').get(audio.id))) {
      return response.status(400).json({ error: 'An uploaded audio ID is already in use.' });
    }

    const prepared: Array<{ id: string; filename: string; alt: string; mimeType: string; width: number; height: number; size: number }> = [];
    const preparedAudio: Array<{ id: string; filename: string; name: string; mimeType: string; size: number; duration: number | null }> = [];
    const writtenPaths: Array<string> = [];
    try {
      for (const [index, file] of files.entries()) {
        const detected = await fileTypeFromFile(file.path);
        if (!detected) {throw new ClientError('Choose a JPG, PNG, WebP or GIF image, or an MP4, WebM or MOV video.');}
        let extension = acceptedTypes.get(detected.mime);
        let width: number;
        let height: number;
        if (isVideo(detected.mime)) {
          if (file.size > MAX_VIDEO_BYTES) {throw new ClientError('Videos must be under 100 MB.');}
          let metadata: Awaited<ReturnType<typeof inspectVideo>>;
          try { metadata = await inspectVideo(file.path); }
          catch { throw new ClientError('Choose a valid MP4, WebM or MOV video up to 40 megapixels.'); }
          ({ extension, width, height } = metadata);
        } else {
          if (file.size > 20 * 1024 * 1024) {throw new ClientError('Images must be under 20 MB.');}
          if (!extension) {throw new ClientError('Choose a JPG, PNG, WebP or GIF image, or an MP4, WebM or MOV video.');}
          let metadata: Metadata;
          try { metadata = await sharp(file.path, { animated: true, limitInputPixels: 40_000_000 }).metadata(); }
          catch { throw new ClientError('Choose a valid JPG, PNG, WebP or GIF image up to 40 megapixels.'); }
          width = metadata.width ?? 0;
          height = metadata.height ?? 0;
          if (!width || !height || width * height * (metadata.pages ?? 1) > 40_000_000) {throw new ClientError('Images may contain up to 40 megapixels.');}
        }
        const imageId = input.newImageIds?.[index] ?? randomUUID();
        if (isVideo(detected.mime) && input.imageRotations?.some(image => image.id === imageId && image.rotation !== 0)) {throw new ClientError('Videos cannot be rotated.');}
        const filename = `${imageId}.${extension}`;
        const path = join(imageDirectory, filename);
        try { await link(file.path, path); }
        catch (error) {
          if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'EEXIST') {throw new ClientError('An uploaded image ID is already in use.');}
          throw error;
        }
        writtenPaths.push(path);
        prepared.push({ id: imageId, filename, alt: file.originalname.slice(0, 500), mimeType: detected.mime, width, height, size: file.size });
      }

      for (const [index, file] of audioFiles.entries()) {
        let metadata: Awaited<ReturnType<typeof inspectAudio>>;
        try { metadata = await inspectAudio(file.path); }
        catch { throw new ClientError('Choose a valid MP3, M4A, WAV, Ogg, WebM, FLAC or AAC audio file (not a video).'); }
        const audioId = input.newAudio?.[index].id ?? randomUUID();
        const filename = `${audioId}.${metadata.extension}`;
        const path = join(audioDirectory, filename);
        try { await link(file.path, path); }
        catch (error) {
          if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'EEXIST') {throw new ClientError('An uploaded audio ID is already in use.');}
          throw error;
        }
        writtenPaths.push(path);
        preparedAudio.push({ id: audioId, filename, name: file.originalname.slice(0, 500), mimeType: metadata.mimeType, size: file.size, duration: metadata.duration ?? input.newAudio?.[index].duration ?? null });
      }

      const now = new Date().toISOString();
      const removedFiles = database.transaction(() => {
        // File inspection yields to other requests. Recheck the version at commit.
        const latest = readNote(database, id);
        if ((latest?.version ?? 0) !== input.expectedVersion || (!latest && retired.get(id))) {throw new NoteConflictError(latest);}
        if (prepared.some(image => database.prepare('SELECT id FROM images WHERE id=?').get(image.id))) {throw new ClientError('An uploaded image ID is already in use.');}
        if (preparedAudio.some(audio => database.prepare('SELECT id FROM audio WHERE id=?').get(audio.id))) {throw new ClientError('An uploaded audio ID is already in use.');}
        if (current) {
          database.prepare('UPDATE notes SET title=?, body=?, color=?, pinned=?, updated_at=?, version=version+1 WHERE id=?')
            .run(input.title, input.body, input.color, Number(input.pinned), now, id);
        } else {
          const first = database.prepare<Array<unknown>, { position: number | null }>('SELECT MIN(position) AS position FROM notes').get();
          if (!first) { throw new Error('The note position aggregate returned no row.'); }
          database.prepare('INSERT INTO notes (id,title,body,color,pinned,created_at,updated_at,version,position) VALUES (?,?,?,?,?,?,?,1,?)')
            .run(id, input.title, input.body, input.color, Number(input.pinned), now, now, (first.position ?? 0) - 1);
          if (input.createId) {database.prepare('INSERT INTO note_creations(note_id,create_id) VALUES (?,?)').run(id, input.createId);}
        }
        const oldImages = database.prepare<Array<unknown>, { id: string; filename: string }>('SELECT id, filename FROM images WHERE note_id=?').all(id);
        const removed = oldImages.filter(image => !retained.has(image.id));
        for (const image of removed) {database.prepare('DELETE FROM images WHERE id=?').run(image.id);}
        let position = 0;
        for (const imageId of input.retainedImageIds) {database.prepare('UPDATE images SET position=? WHERE id=?').run(position++, imageId);}
        for (const image of prepared) {
          database.prepare('INSERT INTO images (id,note_id,filename,alt,mime_type,width,height,size,position) VALUES (?,?,?,?,?,?,?,?,?)')
            .run(image.id, id, image.filename, image.alt, image.mimeType, image.width, image.height, image.size, position++);
        }
        for (const image of input.imageRotations ?? []) {database.prepare('UPDATE images SET rotation=? WHERE id=? AND note_id=?').run(image.rotation, image.id, id);}
        const oldAudio = database.prepare<Array<unknown>, { id: string; filename: string }>('SELECT id, filename FROM audio WHERE note_id=?').all(id);
        const removedAudio = oldAudio.filter(audio => !retainedAudio.has(audio.id));
        for (const audio of removedAudio) {database.prepare('DELETE FROM audio WHERE id=?').run(audio.id);}
        let audioPosition = 0;
        for (const audioId of retainedAudioIds) {database.prepare('UPDATE audio SET position=? WHERE id=?').run(audioPosition++, audioId);}
        for (const audio of preparedAudio) {database.prepare('INSERT INTO audio (id,note_id,filename,name,mime_type,size,duration,position) VALUES (?,?,?,?,?,?,?,?)')
          .run(audio.id, id, audio.filename, audio.name, audio.mimeType, audio.size, audio.duration, audioPosition++);}
        return [...removed.map(image => join(imageDirectory, image.filename)), ...removedAudio.map(audio => join(audioDirectory, audio.filename))];
      })();
      await Promise.all(removedFiles.map(path => rm(path, { force: true }))).catch((error: unknown) => requestLogger(response).error({ error: safeError(error) }, 'Could not remove replaced attachment files.'));
      response.status(current ? 200 : 201).json({ note: readNote(database, id) });
    } catch (error) {
      await Promise.all(writtenPaths.map(path => rm(path, { force: true })));
      throw error;
    }
  }));

  app.delete('/api/notes/:id', (request, response) => {
    const { id } = noteIdParamsSchema.parse(request.params);
    const { expectedVersion, retireId, expectedCreateId } = deleteNoteSchema.parse(request.body);
    const files = database.transaction(() => {
      const current = readNote(database, id);
      // Guard a live row against both an intervening edit and a new creation
      // at the same version. An absent row has no creation identity to compare.
      if (current) {
        const proveFirstCreate = current.version === 1 && expectedVersion === 0;
        const creation = proveFirstCreate || expectedCreateId !== undefined
          ? database.prepare<[string], { create_id: string }>('SELECT create_id FROM note_creations WHERE note_id=?').get(id) : undefined;
        if (current.version !== expectedVersion || (expectedCreateId !== undefined && expectedCreateId !== creation?.create_id)) {
          throw new NoteConflictError(current, proveFirstCreate ? creation?.create_id : undefined);
        }
      }
      // Retire absence too: another tab may still deliver a duplicate first PUT
      // after a legacy client removed the row but before this retry arrived.
      if (retireId) {database.prepare('INSERT OR IGNORE INTO retired_note_ids(id) VALUES (?)').run(id);}
      if (!current) {return [];}
      const filenames = database.prepare<Array<unknown>, { filename: string }>('SELECT filename FROM images WHERE note_id=?').all(id);
      const audioFilenames = database.prepare<Array<unknown>, { filename: string }>('SELECT filename FROM audio WHERE note_id=?').all(id);
      database.prepare('DELETE FROM notes WHERE id=?').run(id);
      return [...filenames.map(file => join(imageDirectory, file.filename)), ...audioFilenames.map(file => join(audioDirectory, file.filename))];
    })();
    void Promise.all(files.map(path => rm(path, { force: true })))
      .catch((error: unknown) => requestLogger(response).error({ error: safeError(error) }, 'Could not remove deleted attachment files.'));
    response.status(204).end();
  });

  app.use('/api', (_request, response) => response.status(404).json({ error: 'Not found.' }));
  app.use((error: unknown, _request: Request, response: Response, _next: NextFunction) => {
    if (error instanceof NoteConflictError) {return response.status(409).json({ error: 'This note changed on another device.', note: error.note, createId: error.createId });}
    if (error instanceof ClientError) {return response.status(400).json({ error: error.message });}
    recordRequestError(response, error);
    if (error instanceof ZodError) {return response.status(400).json({ error: 'Invalid request.', issues: error.issues });}
    if (error instanceof MulterError) {return response.status(400).json({ error: error.code === 'LIMIT_FILE_SIZE' ? 'Audio and videos must be under 100 MB; images must be under 20 MB.' : error.message });}
    response.status(500).json({ error: 'Something went wrong.' });
  });
  return app;
}

function rejectCrossSiteRequests(request: Request, response: Response, next: NextFunction) {
  response.vary('Sec-Fetch-Site');
  if (request.get('Sec-Fetch-Site') === 'cross-site') {return response.status(403).json({ error: 'Cross-site requests are not allowed.' });}
  if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
    const origin = request.get('Origin');
    const host = request.get('host');
    if (origin) {
      try {
        const originUrl = new URL(origin);
        if (!host || !['http:', 'https:'].includes(originUrl.protocol) || originUrl.host.toLowerCase() !== host.toLowerCase()) {
          return response.status(403).json({ error: 'Request origin is not allowed.' });
        }
      } catch {
        return response.status(403).json({ error: 'Request origin is not allowed.' });
      }
    }
  }
  next();
}

class ClientError extends Error {}
class NoteConflictError extends Error {
  constructor(readonly note: Note | undefined, readonly createId?: string) { super('This note changed on another device.'); }
}
