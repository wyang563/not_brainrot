import { z } from 'zod';
import { FEED_TYPES } from './constants';

export const FeedTypeSchema = z.enum(FEED_TYPES);
export const TopicSchema = z
  .string()
  .min(1)
  .max(50)
  .regex(/^[A-Z0-9_]+$/, 'Topic slug must be uppercase letters, digits, or underscores');
export const TopicLabelSchema = z.string().min(1).max(50);

export const CreateTopicSchema = z.object({
  slug: TopicSchema,
  label: TopicLabelSchema,
});

export const CreateFeedSchema = z.object({
  name: z.string().min(1).max(100),
  url: z.string().url(),
  type: FeedTypeSchema,
  topic: TopicSchema,
});

export const UpdateFeedSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  topic: TopicSchema.optional(),
  isActive: z.boolean().optional(),
});

export const CreateSavedLinkSchema = z.object({
  url: z.string().url(),
  title: z.string().min(1).max(200),
  topic: TopicSchema,
  notes: z.string().max(1000).optional(),
});

export const UpdateSavedLinkSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  topic: TopicSchema.optional(),
  notes: z.string().max(1000).optional(),
});

export const FeedItemsQuerySchema = z.object({
  type: z.union([FeedTypeSchema, z.literal('SAVED')]).optional(),
  topic: z.union([TopicSchema, z.literal('ALL')]).optional(),
  cursor: z.string().datetime().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  sort: z.enum(['recommended', 'new', 'random']).optional(),
});

export const RefreshBodySchema = z.object({
  feedId: z.string().optional(),
});

export const ArchiveQuerySchema = z.object({
  url: z.string().url(),
});

export type CreateFeedInput = z.infer<typeof CreateFeedSchema>;
export type UpdateFeedInput = z.infer<typeof UpdateFeedSchema>;
export type CreateSavedLinkInput = z.infer<typeof CreateSavedLinkSchema>;
export type UpdateSavedLinkInput = z.infer<typeof UpdateSavedLinkSchema>;
export type CreateTopicInput = z.infer<typeof CreateTopicSchema>;
