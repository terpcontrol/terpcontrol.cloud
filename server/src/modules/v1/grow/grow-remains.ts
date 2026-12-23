import { Model } from 'mongoose';
import { BY_THE_GROWER } from '@common/v1/entries';
import { ChartViewDocument } from '@database/schemas/v1/chart-views.schema';
import { EntryDocument } from '@database/schemas/v1/entries.schema';
import { FollowDocument } from '@database/schemas/v1/follows.schema';
import { MediaDocument } from '@database/schemas/v1/media.schema';
import { StoredPlan } from '@database/schemas/v1/plans.schema';
import { PlantDocument } from '@database/schemas/v1/plants.schema';
import { ReminderDocument } from '@database/schemas/v1/reminders.schema';
import { ShareLinkDocument } from '@database/schemas/v1/share-links.schema';

export interface GrowRemainsModels {
  entries: Model<EntryDocument>;
  media: Model<MediaDocument>;
  follows: Model<FollowDocument>;
  chartViews: Model<ChartViewDocument>;
  plans: Model<StoredPlan>;
  plants: Model<PlantDocument>;
  shareLinks: Model<ShareLinkDocument>;
  reminders: Model<ReminderDocument>;
}

/**
 * Everything of a deleted grow that would otherwise outlive it - the grow's own row has to be gone already.
 *
 * A line is the grow's when a person or a preset wrote it, or when it is the grow's phase, move or harvest - those go.
 * What a device or a plan wrote names the grow only because the grow stood there at the time; it is the place's
 * line and stays, no longer naming a grow or plants that are not there. Alarm and camera lines never name a grow.
 * The pictures that name the grow are the ones uploaded to its diary; camera stills and films belong to the camera.
 *
 * Every step is a delete or an update by the grow's id, so a run that stops halfway is finished by running it again,
 * which is what the daily sweep does for a grow whose remains are still there. Its pictures, lines and plants go last:
 * they are what the sweep finds such a grow by.
 *
 * Answers how many lines were deleted.
 */
export const removeGrowRemains = async (models: GrowRemainsModels, growIds: string[]): Promise<number> => {
  if (growIds.length === 0) return 0;
  const growId = { $in: growIds };

  await models.shareLinks.deleteMany({ 'subject.type': 'grow', 'subject.id': growId });
  await models.reminders.deleteMany({ 'subject.type': 'grow', 'subject.id': growId });
  await models.follows.deleteMany({ growId });
  await models.chartViews.deleteMany({ 'definition.growId': growId });
  await models.plans.updateMany({ growId }, { $set: { growId: null } });
  // The schema's delete hook takes the stored bytes along.
  await models.media.deleteMany({ growId });
  const { deletedCount } = await models.entries.deleteMany({
    growId,
    $or: [{ source: { $in: ['human', 'preset'] } }, { kind: { $in: ['phase', 'move', 'harvest'] } }, ...BY_THE_GROWER.$or!],
  });
  await models.entries.updateMany({ growId }, { $set: { growId: null, plantIds: [] } });
  await models.plants.deleteMany({ growId });

  return deletedCount ?? 0;
};
