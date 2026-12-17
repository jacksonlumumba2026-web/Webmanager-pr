import { db } from '../db/index.ts';
import { notifications } from '../db/schema.ts';

export async function createNotification(params: {
  organizationId: string;
  recipientProfileId?: string | null;
  clientId?: string | null;
  type: 'payment' | 'uptime' | 'deployment' | 'backup' | 'domain' | 'ticket' | 'system';
  severity?: 'info' | 'warning' | 'critical' | 'success';
  title: string;
  message: string;
  linkPath?: string | null;
}) {
  try {
    const [row] = await db
      .insert(notifications)
      .values({
        organizationId: params.organizationId,
        recipientProfileId: params.recipientProfileId ?? null,
        clientId: params.clientId ?? null,
        type: params.type,
        severity: params.severity ?? 'info',
        title: params.title.slice(0, 160),
        message: params.message.slice(0, 600),
        linkPath: params.linkPath ?? null,
      })
      .returning();
    return row;
  } catch (err) {
    console.warn('Notification creation skipped:', err);
    return null;
  }
}
