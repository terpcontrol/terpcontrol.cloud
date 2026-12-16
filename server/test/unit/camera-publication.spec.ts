import { CameraPublicationService } from '@common/v1/camera-publication.service';
import { useV1TestDatabase } from './support/v1-database';

/**
 * Whether strangers see the stills of the cameras in a place: the check that keeps an API token from publishing a
 * camera's past by moving it (ADR 0008). Rows go in raw, holding only the fields the check reads.
 */

const db = useV1TestDatabase();
let publication: CameraPublicationService;

const OWNER = 'owner-1';
let links = 0;

beforeEach(async () => {
  await db.reset();
  publication = new CameraPublicationService(db.grows, db.shareLinks, db.cameras, db.spaces, db.devices);
  await db.grows.collection.insertOne({ id: 'grow-1', visibility: 'public', publicCameras: true, placements: [{ spaceId: 'shown' }] });
  await db.spaces.collection.insertMany([
    { id: 'shown', roomId: null },
    { id: 'cellar-tent', roomId: 'cellar' },
    { id: 'attic', roomId: null },
  ]);
});

const link = (subject: { type: string; id: string }, over: Record<string, unknown> = {}) =>
  db.shareLinks.collection.insertOne({
    id: `link-${++links}`,
    token: `token-${links}`,
    subject,
    includeCameras: true,
    revokedAt: null,
    expiresAt: null,
    ...over,
  });

describe('a place', () => {
  it('shows its cameras where a public grow with cameras stood, or a link with cameras reaches it or its room', async () => {
    await link({ type: 'space', id: 'cellar' });

    expect(await publication.inPlace('shown')).toBe(true);
    expect(await publication.inPlace('cellar-tent')).toBe(true);
    expect(await publication.inPlace('attic')).toBe(false);
  });

  it('counts no link that was revoked, ran out or carries no cameras', async () => {
    await link({ type: 'space', id: 'attic' }, { revokedAt: new Date() });
    await link({ type: 'space', id: 'attic' }, { expiresAt: new Date(Date.now() - 1000) });
    await link({ type: 'space', id: 'attic' }, { includeCameras: false });

    expect(await publication.inPlace('attic')).toBe(false);
  });
});

describe('a device moving', () => {
  beforeEach(async () => {
    await db.devices.collection.insertOne({ id: 'device-1', ownerId: OWNER, state: { hardware: { webcam_did: 'CAM-1' } } });
  });

  it('carries nothing into a published place when no camera hangs off it or comes back to it', async () => {
    expect(await publication.deviceInPlace('device-1', 'shown')).toBe(false);
  });

  it('carries the camera it reports, whose buried row the next report brings back where it stands', async () => {
    await db.cameras.collection.insertOne({
      id: 'camera-1',
      kind: 'terpcam_controller',
      ownerId: OWNER,
      did: 'CAM-1',
      deviceId: null,
      removedAt: new Date(),
    });

    expect(await publication.deviceInPlace('device-1', 'shown')).toBe(true);
    expect(await publication.deviceInPlace('device-1', 'attic')).toBe(false);
  });
});
