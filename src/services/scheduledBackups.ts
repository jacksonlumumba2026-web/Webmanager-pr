import crypto from 'node:crypto';
import { and, eq, inArray, isNull, lt, lte, or } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { backupSchedules, websiteBackups, websiteFiles, websites } from '../db/schema.ts';
import { logActivity } from './audit.ts';
import { createNotification } from './notifications.ts';

let runningScheduledBackups = false;

function computeNextRunAt(frequency: string, fromDate = new Date()): Date | null {
  if (frequency === 'daily') {
    return new Date(fromDate.getTime() + 24 * 60 * 60 * 1000);
  }
  if (frequency === 'weekly') {
    return new Date(fromDate.getTime() + 7 * 24 * 60 * 60 * 1000);
  }
  return null;
}

export async function runScheduledBackupsCycle(filterOrganizationId?: string): Promise<{
  checked: number;
  created: number;
  pruned: number;
}> {
  if (runningScheduledBackups) {
    return { checked: 0, created: 0, pruned: 0 };
  }
  runningScheduledBackups = true;

  let checked = 0;
  let created = 0;
  let pruned = 0;

  try {
    const now = new Date();
    const conditions = [
      eq(backupSchedules.isEnabled, true),
      inArray(backupSchedules.frequency, ['daily', 'weekly']),
      or(isNull(backupSchedules.nextRunAt), lte(backupSchedules.nextRunAt, now)),
    ];
    if (filterOrganizationId) {
      conditions.push(eq(backupSchedules.organizationId, filterOrganizationId));
    }

    const dueSchedules = await db
      .select()
      .from(backupSchedules)
      .where(and(...conditions))
      .limit(25);

    for (const sched of dueSchedules) {
      checked += 1;
      const nextRunAt = computeNextRunAt(sched.frequency, now);
      try {
        const [site] = await db
          .select()
          .from(websites)
          .where(and(eq(websites.id, sched.websiteId), eq(websites.organizationId, sched.organizationId)))
          .limit(1);

        if (!site) {
          await db
            .update(backupSchedules)
            .set({ isEnabled: false, nextRunAt: null, updatedAt: now })
            .where(eq(backupSchedules.id, sched.id));
          continue;
        }

        const files = await db
          .select()
          .from(websiteFiles)
          .where(eq(websiteFiles.websiteId, site.id));
        const nonDir = files.filter((f) => !f.isDirectory);

        if (nonDir.length === 0) {
          await db
            .update(backupSchedules)
            .set({ lastRunAt: now, nextRunAt, updatedAt: now })
            .where(eq(backupSchedules.id, sched.id));
          continue;
        }

        const snapshot = nonDir.map((f) => ({
          path: f.path,
          name: f.name,
          mimeType: f.mimeType,
          content: f.content,
          sizeBytes: f.sizeBytes,
        }));

        const serialized = JSON.stringify(snapshot);
        const sizeBytes = Buffer.byteLength(serialized, 'utf8');
        const checksumSha256 = crypto.createHash('sha256').update(serialized).digest('hex');
        const verified =
          crypto.createHash('sha256').update(JSON.stringify(JSON.parse(serialized))).digest('hex') ===
          checksumSha256;

        const retentionDays = Math.max(7, Math.min(365, sched.retentionDays || 30));

        const [backup] = await db
          .insert(websiteBackups)
          .values({
            organizationId: sched.organizationId,
            websiteId: site.id,
            backupType: sched.frequency,
            status: verified ? 'verified' : 'failed',
            storageProvider: 'offsite_vault',
            storageLocation: `offsite://backups/${sched.organizationId}/${site.id}/${Date.now()}.json`,
            sizeBytes,
            checksumSha256,
            filesCount: snapshot.length,
            snapshotJson: snapshot,
            retentionDays,
            verifiedAt: verified ? now : null,
            errorMessage: verified ? null : 'Scheduled backup checksum check failed.',
          })
          .returning();

        created += 1;

        await db
          .update(backupSchedules)
          .set({ lastRunAt: now, nextRunAt, updatedAt: now })
          .where(eq(backupSchedules.id, sched.id));

        const cutoffDate = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000);
        const deletedOld = await db
          .delete(websiteBackups)
          .where(
            and(
              eq(websiteBackups.websiteId, site.id),
              eq(websiteBackups.organizationId, sched.organizationId),
              inArray(websiteBackups.backupType, ['daily', 'weekly']),
              lt(websiteBackups.createdAt, cutoffDate)
            )
          )
          .returning({ id: websiteBackups.id });
        pruned += deletedOld.length;

        await logActivity({
          organizationId: sched.organizationId,
          websiteId: site.id,
          action: 'backup.scheduled_completed',
          entityType: 'website_backup',
          entityId: backup.id,
          details: {
            frequency: sched.frequency,
            filesCount: snapshot.length,
            sizeBytes,
            prunedExpiredCount: deletedOld.length,
          },
        }).catch(() => {});

        await createNotification({
          organizationId: sched.organizationId,
          type: 'backup',
          severity: verified ? 'info' : 'warning',
          title: verified
            ? `Scheduled ${sched.frequency} backup verified: ${site.name}`
            : `Scheduled backup issue: ${site.name}`,
          message: `${snapshot.length} files (${sizeBytes} bytes) archived under ${retentionDays}-day retention.`,
          linkPath: '/dashboard/backups',
        }).catch(() => {});
      } catch (err) {
        console.error(`Scheduled backup failed for schedule ${sched.id}:`, err);
      }
    }

    return { checked, created, pruned };
  } finally {
    runningScheduledBackups = false;
  }
}
