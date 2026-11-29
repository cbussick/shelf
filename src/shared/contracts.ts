import { z } from 'zod';

export const noteColorSchema = z.enum(['paper', 'butter', 'mint', 'lilac', 'peach', 'blue', 'orange', 'rose']);
export type NoteColor = z.infer<typeof noteColorSchema>;

export const imageRotationSchema = z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]);
export type ImageRotation = z.infer<typeof imageRotationSchema>;

export const MAX_VIDEO_BYTES = 100 * 1024 * 1024;
export const visualMimeTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'video/mp4', 'video/webm', 'video/quicktime'] as const;
export const VISUAL_ACCEPT = visualMimeTypes.join(',');
export const isVideo = (mimeType: string) => mimeType.startsWith('video/');

// Keep the existing images collection/URLs for both photos and videos so ordering,
// offline blobs, conflict copies and attachment removal share one lifecycle.
export const imageSchema = z.object({
  id: z.uuid(),
  url: z.string().startsWith('/api/images/'),
  alt: z.string().max(500),
  mimeType: z.enum(visualMimeTypes),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  size: z.number().int().nonnegative(),
  rotation: imageRotationSchema.default(0),
});
export type NoteImage = z.infer<typeof imageSchema>;

export const MAX_AUDIO_BYTES = 100 * 1024 * 1024;
export const MAX_RECORDING_SECONDS = 30 * 60;
export const audioMimeTypeSchema = z.enum(['audio/mpeg', 'audio/mp4', 'audio/wav', 'audio/ogg', 'audio/webm', 'audio/flac', 'audio/aac']);
export const audioSchema = z.object({
  id: z.uuid(),
  url: z.string().startsWith('/api/audio/'),
  name: z.string().max(500),
  mimeType: audioMimeTypeSchema,
  size: z.number().int().nonnegative().max(MAX_AUDIO_BYTES),
  duration: z.number().positive().finite().nullable(),
});
export type NoteAudio = z.infer<typeof audioSchema>;

export const noteSchema = z.object({
  id: z.uuid(),
  title: z.string().max(160),
  body: z.string().max(20_000),
  color: noteColorSchema,
  pinned: z.boolean(),
  position: z.number().int(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  version: z.number().int().positive(),
  images: z.array(imageSchema).max(6),
  audio: z.array(audioSchema).default([]),
});
export type Note = z.infer<typeof noteSchema>;

export const noteListResponseSchema = z.object({ notes: z.array(noteSchema) });
export const noteResponseSchema = z.object({ note: noteSchema });
export const errorResponseSchema = z.object({ error: z.string(), issues: z.unknown().optional(), note: noteSchema.optional(), createId: z.uuid().optional() });

export const noteWriteSchema = z.object({
  id: z.uuid(),
  title: z.string().trim().max(160),
  body: z.string().max(20_000),
  color: noteColorSchema,
  pinned: z.boolean(),
  // A diverged checkpoint requests a conflict response even if the target is
  // absent. Unlike a v0 PUT, it must never create or update this UUID.
  expectedVersion: z.union([z.number().int().nonnegative(), z.literal('conflict-only')]),
  // Stable across revisions of a not-yet-acknowledged first create.
  createId: z.uuid().optional(),
  // A durable local note may be cleared before it ever reaches the server.
  checkpointed: z.boolean().optional(),
  retainedImageIds: z.array(z.uuid()).max(6).refine(ids => new Set(ids).size === ids.length),
  newImageIds: z.array(z.uuid()).max(6).refine(ids => new Set(ids).size === ids.length).optional(),
  // Omitted by older clients: keep existing orientations unchanged.
  imageRotations: z.array(z.object({ id: z.uuid(), rotation: imageRotationSchema })).max(6)
    .refine(images => new Set(images.map(image => image.id)).size === images.length).optional(),
  // Older clients omit this field; preserve their note's existing audio.
  retainedAudioIds: z.array(z.uuid()).refine(ids => new Set(ids).size === ids.length).optional(),
  // Stable IDs reconcile editors opened during upload; browser recordings
  // sometimes need a duration fallback because their container omits it.
  newAudio: z.array(z.object({
    id: z.uuid(),
    duration: z.number().positive().finite().max(MAX_RECORDING_SECONDS).nullable(),
  })).refine(uploads => new Set(uploads.map(upload => upload.id)).size === uploads.length).optional(),
});
export type NoteWrite = z.infer<typeof noteWriteSchema>;

export const orderStampSchema = z.object({ device: z.uuid(), revision: z.number().int().positive() });
export const reorderNotesSchema = z.object({ ids: z.array(z.uuid()).max(10_000).refine(ids => new Set(ids).size === ids.length), stamp: orderStampSchema.optional() });
// Offline notes can be deleted before their first save reaches the server.
// An absent row is a no-op unless retireId also cancels future creates.
export const deleteNoteSchema = z.object({ expectedVersion: z.number().int().nonnegative(), retireId: z.boolean().optional(), expectedCreateId: z.uuid().optional() });
export const noteIdParamsSchema = z.object({ id: z.uuid() });

export const passwordSchema = z.string().min(12, 'Use at least 12 characters.').max(256);
export const credentialsSchema = z.object({ password: passwordSchema });
export const authStatusSchema = z.object({ authenticated: z.boolean(), setupRequired: z.boolean() });
export const okResponseSchema = z.object({ ok: z.literal(true) });

export const environmentSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
  DATA_DIR: z.string().min(1).default('./data'),
  SESSION_DAYS: z.coerce.number().int().min(1).max(365).default(30),
});
export type Environment = z.infer<typeof environmentSchema>;
