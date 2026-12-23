import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { deviceTag, givenName } from '@fg2/shared-types/v1-schemas/called.js';
import { MODEL_V1 } from '@database/models';
import { CameraDocument } from '@database/schemas/v1/cameras.schema';
import { StoredDevice } from '@database/schemas/v1/devices.schema';
import { SpaceDocument } from '@database/schemas/v1/spaces.schema';
import { StoredUser } from '@database/schemas/v1/users.schema';
import { CALLED_FIELDS, calledIn } from './device-called';
import { Language, Reader, WORDS, readerOf } from './words';

/** What a message calls the thing it is about, before anybody's language: a type and a tag where nobody has named it. */
export interface Named {
  /** The place it is in; null where it stands in none. */
  place: string | null;
  /** `tag` tells it from another of its kind in the same place. */
  device: { name: string | null; type: string; tag: string | null } | null;
  camera: string | null;
  /** Whose thing it is: whom a message with an address of its own is written for. */
  ownerId: string | null;
}

/**
 * What a place, a device and a camera are called in a message - as the app
 * calls them, and never by an id, which is on no label and in no list a grower
 * has.
 */
@Injectable()
export class NamesService {
  constructor(
    @InjectModel(MODEL_V1.space) private readonly spaces: Model<SpaceDocument>,
    @InjectModel(MODEL_V1.device) private readonly devices: Model<StoredDevice>,
    @InjectModel(MODEL_V1.camera) private readonly cameras: Model<CameraDocument>,
    @InjectModel(MODEL_V1.user) private readonly users: Model<StoredUser>,
  ) {}

  /** `spaceId` is the place it happened in; without one, the place the device or the camera stands in now. */
  public async of(subject: { spaceId?: string | null; deviceId?: string | null; cameraId?: string | null }): Promise<Named> {
    const [device, camera] = await Promise.all([
      subject.deviceId ? this.devices.findOne({ id: subject.deviceId }, { ...CALLED_FIELDS, spaceId: 1 }).lean<StoredDevice>() : null,
      subject.cameraId ? this.cameras.findOne({ id: subject.cameraId }).lean<CameraDocument>() : null,
    ]);
    const spaceId = subject.spaceId ?? device?.spaceId ?? camera?.spaceId ?? null;
    const place = spaceId
      ? await this.spaces.findOne({ id: spaceId }, { name: 1, ownerId: 1 }).lean<Pick<SpaceDocument, 'name' | 'ownerId'>>()
      : null;

    return {
      place: place?.name ?? null,
      device: device ? await this.deviceIn(device, spaceId, place?.ownerId ?? device.ownerId) : null,
      camera: camera ? await this.cameraName(camera) : null,
      ownerId: device?.ownerId ?? camera?.ownerId ?? null,
    };
  }

  /** The person a message with an address of its own is written for. */
  public async reader(userId: string | null): Promise<Reader> {
    return readerOf(userId ? await this.users.findOne({ id: userId }, { preferences: 1 }).lean<Pick<StoredUser, 'preferences'>>() : null);
  }

  private async deviceIn(device: StoredDevice, spaceId: string | null, ownerId: string | null): Promise<Named['device']> {
    const { type } = device;
    // Its name is its owner's, and is not told to the people of a place somebody else keeps.
    const nameOf = (one: StoredDevice): string | null => givenName({ type: one.type, name: ownerId ? calledIn(one, ownerId).name : one.name });
    const name = nameOf(device);
    if (name !== null || !spaceId) return { name, type, tag: null };

    const others = await this.devices.find({ spaceId, type, id: { $ne: device.id } }, CALLED_FIELDS).lean<StoredDevice[]>();
    return { name, type, tag: others.some(other => nameOf(other) === null) ? deviceTag(device) : null };
  }

  /** A camera a controller paired carries that controller's name until somebody gives it its own, and is called by what is printed on it. */
  private async cameraName(camera: CameraDocument): Promise<string> {
    const carrier = camera.deviceId
      ? await this.devices.findOne({ id: camera.deviceId }, { name: 1, type: 1 }).lean<Pick<StoredDevice, 'name' | 'type'>>()
      : null;
    if (!carrier || ![carrier.type, carrier.name].includes(camera.name)) return camera.name;

    return `Terp Cam · ${(camera.did ?? camera.id).slice(-4).toUpperCase()}`;
  }
}

/** The device in the reader's words: "Controller", "Controller · 4F2A" beside another, or the name it was given. */
export const deviceCalled = ({ device }: Named, language: Language): string => {
  if (!device) return WORDS[language].anyDevice;

  return device.name ?? [WORDS[language].device[device.type] ?? device.type, device.tag].filter(Boolean).join(' · ');
};

/** What a message opens with, so it says which tent before anything else; a device standing in no place is named by itself. */
export const placeCalled = (named: Named, language: Language): string => named.place ?? deviceCalled(named, language);
