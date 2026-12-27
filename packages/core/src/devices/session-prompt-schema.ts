import { z } from 'zod';

/** A dialog the box read on a resident session and answered itself (ISS-1268 C2). */
export const sessionPromptSchema = z
  .strictObject({
    projectId: z.string().min(1).nullish(),
    session: z.string().trim().min(1).max(200),
    text: z.string().min(1).max(4000),
    needs: z.string().max(1000).nullish(),
    by: z.enum(['catalog', 'safe', 'unread', 'stuck', 'parked']),
    answer: z.string().trim().min(1).max(200),
  })
  .refine((b) => b.by === 'parked' || Boolean(b.projectId), {
    path: ['projectId'],
    message:
      'projectId is required unless by is `parked`, an interactive pane told its box owner alone',
  });
