import { Model } from 'mongoose';
import { type GerminationShape, germinationOf } from '@fg2/shared-types/v1-schemas/climate-presets.js';
import { StoredDevice } from '@database/schemas/v1/devices.schema';
import { hasWorkModes } from '@modules/device-protocol/work-modes';

const FIELDS = {
  id: 1,
  type: 1,
  spaceId: 1,
  'configuration.workmode': 1,
  'configuration.mode': 1,
  germinationChoices: 1,
  'appliedClimate.stage': 1,
} as const;

/** As much of a device as says what its alarms rest by. */
export type Placed = Pick<StoredDevice, 'id' | 'type' | 'spaceId' | 'germinationChoices'> & {
  configuration?: { workmode?: unknown; mode?: unknown } | null;
  appliedClimate?: { stage?: string } | null;
};

const shapeOf = (device: Placed): GerminationShape => ({
  type: device.type,
  workmode: device.configuration?.workmode,
  choices: device.germinationChoices,
  stage: device.appliedClimate?.stage ?? null,
  fanMode: device.configuration?.mode,
});

/**
 * The germination a device's "too humid" goes by (`germinationOf`): its own where it has a work mode, else its
 * place's - a lamp module, a fan or a socket rests where the controller beside it germinates, as the switch promises.
 * Its `workmode` says in the same way whether regulation is off there, which rests nearly every rule. Asked with the
 * device where the caller holds it already, as the engine does at every sample, else with its id.
 */
export const germinationHere = async (devices: Model<StoredDevice>, of: string | Placed): Promise<ReturnType<typeof germinationOf>> => {
  const device = typeof of === 'string' ? await devices.findOne({ id: of }, FIELDS).lean<Placed | null>() : of;
  if (!device) return { workmode: null, choices: null };
  const place =
    device.spaceId && !hasWorkModes(device.type)
      ? await devices.find({ spaceId: device.spaceId, id: { $ne: device.id } }, FIELDS).lean<Placed[]>()
      : [];
  return germinationOf(shapeOf(device), place.map(shapeOf));
};
