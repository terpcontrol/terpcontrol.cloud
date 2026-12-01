import { CamerasService } from '@modules/v1/camera/cameras.service';
import { EntitlementService } from '@modules/v1/camera/entitlement.service';
import { useV1TestDatabase } from './support/v1-database';

/**
 * A camera's first stored still dates when it began to deliver: set once, and
 * moved by neither a later still nor a failed try.
 */

const UNGATED = { enforced: false, freeStillWidth: 0, freeRetention: false, freeStillDays: 0, freeTimelapseDays: 0, extendUrl: '', priceLabel: '' };

const db = useV1TestDatabase();
let cameras: CamerasService;

const at = (minute: number) => new Date(Date.UTC(2026, 10, 3, 14, minute));
const stateOf = async () => (await db.cameras.findOne({ id: 'cam' }).lean())!.state;

beforeEach(async () => {
  await db.reset();
  cameras = new CamerasService(db.cameras, db.devices, db.memberships, new EntitlementService(UNGATED), db.users, db.alerts);
  await db.cameras.create({ id: 'cam', ownerId: 'user-owner', kind: 'terpcam_controller', name: 'Terp Cam', createdAt: at(0) });
});

it('dates a camera by its first still and keeps that date', async () => {
  expect((await stateOf()).firstStillAt).toBeNull();

  await cameras.noteCapture('cam', null, 'no answer');
  expect((await stateOf()).firstStillAt).toBeNull();

  await cameras.noteCapture('cam', at(2), null);
  await cameras.noteCapture('cam', at(3), null);
  await cameras.noteCapture('cam', null, 'no answer');
  expect(await stateOf()).toMatchObject({ firstStillAt: at(2), lastStillAt: at(3) });

  const served = cameras.serialise((await db.cameras.findOne({ id: 'cam' }).lean())!, 'owner');
  expect(served.state.firstStillAt).toBe(at(2).toISOString());
  expect(served.createdAt).toBe(at(0).toISOString());
});
