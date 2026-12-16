import { Controller, Delete, Get, HttpCode, HttpStatus, Optional, Param, Patch, Post, Put, UseGuards } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { ApiNoContentResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import {
  Co2FanCoupling,
  Device,
  DeviceClaimCreate,
  DeviceClaimResult,
  DeviceCommand,
  DeviceCommandResult,
  DeviceConfigurationEnvelope,
  DeviceConfigurationPatch,
  DeviceConfigurationReading,
  DeviceLive,
  DevicePage,
  DeviceSeries,
  DeviceUpdate,
  DeviceFirmwarePage,
  PendingSettings,
  SocketPage,
  SocketRole,
  SocketOverrideUpdate,
  SocketTestCreate,
  SocketUpdate,
} from '@fg2/shared-types/v1';
import {
  co2FanCoupling,
  device as deviceShape,
  deviceClaimCreate,
  deviceClaimResult,
  deviceCommand,
  deviceCommandResult,
  deviceConfigurationEnvelope,
  deviceConfigurationPatch,
  deviceConfigurationReading,
  deviceLive,
  devicePage,
  deviceSeries,
  deviceUpdate,
  deviceFirmwarePage,
  heardAt,
  metric,
  outputMetric,
  seriesQuery,
  socketOverrideUpdate,
  socketPage,
  socketRole as socketRoleSchema,
  socketTestCreate,
  socketUpdate,
} from '@fg2/shared-types/v1-schemas';
import { AuthGuard } from '@common/auth/auth.guard';
import { SessionOnly, refuseApiToken } from '@common/auth/session-only.decorator';
import { AccessGuard, Caller, Requires } from '@common/v1/access.guard';
import { AccessService, subjectRef } from '@common/v1/access.service';
import { AccessContext } from '@common/v1/access.types';
import { ReachService } from '@common/v1/reach.service';
import { readsFromOf } from '@common/v1/device-placements';
import { badRequest, forbidden } from '@common/v1/problem';
import { PageQuery, V1Query, inOrder, pageQuery, repeated } from '@common/v1/validation';
import { isOffline } from '@common/v1/value-age';
import { V1Body } from '@common/zod-validation.pipe';
import { demoSockets } from '@utils/demo';
import { DeviceConfigurationService } from '@modules/device-protocol/device-configuration.service';
import { DevicePublisherService } from '@modules/device-protocol/device-publisher.service';
import { decodeCapabilities, decodeLightHold, decodeSockets } from '@modules/device-protocol/sockets';
import { DataService, LiveReading } from '@modules/data/data.service';
import { MODEL_V1 } from '@database/models';
import { StoredDevice } from '@database/schemas/v1/devices.schema';
import { EntryDocument } from '@database/schemas/v1/entries.schema';
import { StoredTargetChange } from '@database/schemas/v1/target-changes.schema';
import { V1Answer } from '../answer-shape';
import { pendingOf, settlingsOf } from '../phase/target-record';
import { FleetService } from '../fleet/fleet.service';
import { DevicesService } from './devices.service';
import { setpointsOf } from './setpoints';

/**
 * A device, and everything a person does to one.
 *
 * Nothing here speaks the device's own vocabulary: a command is a typed union
 * that the protocol module translates, the configuration document is passed
 * through untouched, and a socket is a typed view of the hardware report that is
 * never stored twice.
 */

const deviceListQuery = pageQuery.extend({ spaceId: z.string().optional() });

/**
 * The contract's series request as a query string carries it: a repeated
 * parameter arrives as one value or as many, and every number as text. The
 * shape itself is the contract's; only how the wire spells it is said here.
 */
const seriesFromQuery = inOrder(
  seriesQuery.extend({
    // The contract's list of metrics may be empty, and a caller that wants only
    // what an output did - the level a dimmable light is running at - names none:
    // a metric asked for and thrown away is a second field read off the store.
    metrics: repeated(metric).optional(),
    outputs: repeated(outputMetric).optional(),
    stepSeconds: z.coerce.number().int().positive().optional(),
  }),
  'startsAt',
  'endsAt',
);

@ApiTags('devices')
@Controller('v1/devices')
export class DevicesController {
  constructor(
    private readonly devices: DevicesService,
    private readonly fleet: FleetService,
    private readonly data: DataService,
    private readonly publisher: DevicePublisherService,
    private readonly configuration: DeviceConfigurationService,
    private readonly access: AccessService,
    @InjectModel(MODEL_V1.entry) private readonly entries: Model<EntryDocument>,
    private readonly reach: ReachService,
    @Optional() @InjectModel(MODEL_V1.targetChange) private readonly targetRecord: Model<StoredTargetChange> | null = null,
  ) {}

  @Get()
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: 'The devices this account can see' })
  @V1Answer(devicePage)
  public async list(@Caller() ctx: AccessContext, @V1Query(deviceListQuery) query: z.infer<typeof deviceListQuery>): Promise<DevicePage> {
    if (query.spaceId) await this.access.require(ctx, subjectRef('space', query.spaceId), 'view');

    return this.devices.list(ctx, query, query.spaceId);
  }

  /**
   * Claiming is the one route about a device that no `access()` decision can be
   * made for: the caller has no relation to the device yet, and the code the
   * display shows is the whole proof.
   */
  @Post('claims')
  // Hardware taken into the account answers for it: a device a token claimed could be one its holder built to relay
  // a camera's stream and login, or to hear what the account sends it (ADR 0008).
  @SessionOnly()
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: 'Claim a device with the code on its display' })
  @V1Answer(deviceClaimResult, { status: HttpStatus.CREATED })
  public claim(@Caller() ctx: AccessContext, @V1Body(deviceClaimCreate) body: DeviceClaimCreate): Promise<DeviceClaimResult> {
    return this.devices.claim(ctx, body);
  }

  @Get(':id')
  @UseGuards(AuthGuard, AccessGuard)
  @Requires('view', 'device')
  @ApiOperation({ summary: 'One device' })
  @V1Answer(deviceShape)
  public async read(@Caller() ctx: AccessContext, @Param('id') id: string): Promise<Device> {
    return this.devices.serialise(await this.devices.require(id), ctx.isDemo);
  }

  @Patch(':id')
  @UseGuards(AuthGuard, AccessGuard)
  @Requires('manage', 'device')
  @ApiOperation({ summary: 'Rename a device, move it, or change how it updates' })
  @V1Answer(deviceShape)
  public async update(@Caller() ctx: AccessContext, @Param('id') id: string, @V1Body(deviceUpdate) body: DeviceUpdate): Promise<Device> {
    // Moving a device is managing two places, and the guard above has only
    // decided about the one it is standing in.
    if (body.spaceId) await this.access.require(ctx, subjectRef('space', body.spaceId), 'manage');
    // Out of every place it is on nobody's screen but its owner's, so that is the owner's alone.
    if (body.spaceId === null) await this.access.require(ctx, subjectRef('device', id), 'own');
    // Its cameras move with it, and a still is judged by where its camera hangs now (ADR 0008).
    // Nor where members or links it did not reach before are let in: one who may manage it may also send its sockets'
    // login - the device's broker password - wherever they like (ADR 0008).
    const from = ctx.viaApiToken && body.spaceId ? (await this.devices.require(id)).spaceId : undefined;
    if (ctx.viaApiToken && body.spaceId && body.spaceId !== from) {
      refuseApiToken(ctx, await this.reach.deviceInPlace(id, body.spaceId), 'Moving a device with a camera where strangers see its stills');
      refuseApiToken(ctx, await this.reach.widens([from ?? null], body.spaceId), 'Moving a device where more people reach it');
    }
    // A grower picks whether the device updates itself and from which channel,
    // and on the manual channel which version it installs - from what the
    // device's list of builds offers anybody but an administrator. Any other
    // build, a rollback past the last stable one or a test build for one
    // customer, is the operator's to put a device on.
    if (body.firmware && !ctx.isAdmin) {
      const before = await this.devices.require(id);
      const moved = body.firmware.targetId !== before.firmware.targetId;
      const offered =
        body.firmware.channel === 'manual' && body.firmware.targetId !== null && (await this.fleet.offers(before, body.firmware.targetId));
      if (moved && !offered) throw forbidden('firmware_pin_admin_only', 'Only an administrator puts a device on that build.');
    }

    return this.devices.serialise(await this.devices.update(id, body), ctx.isDemo);
  }

  /**
   * Giving a device up is not deleting it: the hardware is still out there and
   * claimable by whoever stands in front of it next - which is why an API token cannot do it (ADR 0008): a token
   * that leaked would hand the hardware to whoever claims it next.
   */
  @Delete(':id/claim')
  @SessionOnly()
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(AuthGuard, AccessGuard)
  @Requires('own', 'device')
  @ApiOperation({ summary: 'Give a device up' })
  @ApiNoContentResponse({ description: 'The device is unclaimed and claimable again.' })
  public releaseClaim(@Param('id') id: string): Promise<void> {
    return this.devices.releaseClaim(id);
  }

  @Get(':id/configuration')
  @UseGuards(AuthGuard, AccessGuard)
  @Requires('view', 'device')
  @ApiOperation({ summary: "The device's own configuration document" })
  @V1Answer(deviceConfigurationReading)
  public async readConfiguration(@Param('id') id: string): Promise<DeviceConfigurationReading> {
    const device = await this.devices.require(id);
    return { configuration: device.configuration ?? null };
  }

  /**
   * Replaced whole rather than patched: its keys belong to the firmware of that
   * type and the server does not read enough of one to merge two.
   */
  @Put(':id/configuration')
  @UseGuards(AuthGuard, AccessGuard)
  @Requires('manage', 'device')
  @ApiOperation({ summary: "Replace the device's configuration document" })
  @V1Answer(deviceConfigurationEnvelope)
  public async writeConfiguration(
    @Caller() ctx: AccessContext,
    @Param('id') id: string,
    @V1Body(deviceConfigurationEnvelope) body: DeviceConfigurationEnvelope,
  ): Promise<DeviceConfigurationEnvelope> {
    const stored = await this.configuration.replace(
      id,
      body.configuration,
      ctx.userId,
      body.drying,
      body.germination,
      body.germinationChoices,
      body.preset,
      body.bands,
    );
    return { ...stored, configuration: stored.configuration ?? body.configuration };
  }

  /**
   * Settings beyond the targets, a named one at a time: the ones the device's
   * type offers, merged into the document it runs with every other key kept.
   * The answer is the device, because what was asked for is not always what is
   * stored - the work mode is the server's to decide from it.
   */
  @Patch(':id/configuration')
  @UseGuards(AuthGuard, AccessGuard)
  @Requires('manage', 'device')
  @ApiOperation({ summary: "Change settings of the device's configuration document by name" })
  @V1Answer(deviceShape)
  public async configure(
    @Caller() ctx: AccessContext,
    @Param('id') id: string,
    @V1Body(deviceConfigurationPatch) body: DeviceConfigurationPatch,
  ): Promise<Device> {
    await this.configuration.configure(id, body.set, ctx.userId);
    return this.devices.serialise(await this.devices.require(id), ctx.isDemo);
  }

  /**
   * The AIR fan a stand-alone smart socket slows down while it doses CO2 in
   * windows. Changing it is managing both devices, and the guard above has only
   * decided about the socket.
   */
  @Put(':id/co2-fan')
  @UseGuards(AuthGuard, AccessGuard)
  @Requires('manage', 'device')
  @ApiOperation({ summary: 'Slow an AIR fan while this Plantalytix Socket doses CO2, or stop' })
  @V1Answer(deviceShape)
  public async coupleCo2Fan(@Caller() ctx: AccessContext, @Param('id') id: string, @V1Body(co2FanCoupling) body: Co2FanCoupling): Promise<Device> {
    if (body.fanId) await this.access.require(ctx, subjectRef('device', body.fanId), 'manage');

    await this.configuration.coupleCo2Fan(id, body.fanId ? { fanId: body.fanId, speed: body.speed } : null);
    return this.devices.serialise(await this.devices.require(id), ctx.isDemo);
  }

  /**
   * Nothing is stored or retried: the caller is waiting, and a device that is
   * not listening was not there to hear it. The answer says when the command
   * went out and whether anybody was listening, never that the device obeyed.
   */
  @Post(':id/commands')
  @HttpCode(HttpStatus.ACCEPTED)
  @UseGuards(AuthGuard, AccessGuard)
  @Requires('manage', 'device')
  @ApiOperation({ summary: 'Tell a device to do something now' })
  @V1Answer(deviceCommandResult, { status: HttpStatus.ACCEPTED, description: 'Published. What the device does with it is its own.' })
  public async command(
    @Caller() ctx: AccessContext,
    @Param('id') id: string,
    @V1Body(deviceCommand) body: DeviceCommand,
  ): Promise<DeviceCommandResult> {
    if (body.kind === 'socket_set') await this.keepSocketLoginsHome(ctx, id, body);
    return published(await this.publisher.command(id, body));
  }

  @Get(':id/firmwares')
  @UseGuards(AuthGuard, AccessGuard)
  @Requires('view', 'device')
  @ApiOperation({ summary: 'The builds this device can be put on' })
  @V1Answer(deviceFirmwarePage)
  public async firmwares(@Caller() ctx: AccessContext, @Param('id') id: string, @V1Query(pageQuery) query: PageQuery): Promise<DeviceFirmwarePage> {
    // A device with no class yet has no builds of its own rather than every
    // build this cloud holds.
    return this.fleet.listDeviceFirmwares(query, await this.devices.require(id), ctx.isAdmin);
  }

  @Get(':id/live')
  @UseGuards(AuthGuard, AccessGuard)
  @Requires('view', 'device')
  @ApiOperation({ summary: 'The newest reading of everything this device measures' })
  @V1Answer(deviceLive)
  public async live(@Param('id') id: string): Promise<DeviceLive> {
    const device = await this.devices.require(id);
    const now = new Date();
    const [reading, settling] = await Promise.all([
      this.data.live(id),
      this.targetRecord ? settlingsOf(this.targetRecord, [device], now) : Promise.resolve(new Map()),
    ]);

    return {
      deviceId: id,
      metrics: reading.metrics,
      outputs: reading.outputs,
      setpoints: setpointsOf(device.configuration, reading.isDay, device.state?.hardware, device.type, now, settling.get(id) ?? null),
      pending: await this.pendingOf(device, reading, now),
    };
  }

  /**
   * Asked only of a device that is silent, by the one rule a device is dated
   * by everywhere (`heardAt`): one that is heard holds what is stored, and
   * that is nearly every read.
   */
  private async pendingOf(device: StoredDevice, reading: LiveReading, now: Date): Promise<PendingSettings | null> {
    const heard = heardAt(device.state?.lastSeenAt ?? null, sampleAtOf(reading));

    return heard && isOffline(heard, now) && this.targetRecord ? pendingOf(this.targetRecord, this.entries, device, heard, now) : null;
  }

  /** A window of history. The range and the step are answered back, because the server may have narrowed either. */
  @Get(':id/series')
  @UseGuards(AuthGuard, AccessGuard)
  @Requires('view', 'device')
  @ApiOperation({ summary: "A window of one device's series" })
  @V1Answer(deviceSeries)
  public async series(@Param('id') id: string, @V1Query(seriesFromQuery) query: z.infer<typeof seriesFromQuery>): Promise<DeviceSeries> {
    const device = await this.devices.require(id);
    // Nothing from before the claim of hardware somebody else held: a window reaching back is answered from the claim.
    const readsFrom = readsFromOf(device);
    const asked = new Date(query.startsAt);
    const endsAt = new Date(query.endsAt);
    const startsAt = readsFrom && readsFrom > asked ? new Date(Math.min(readsFrom.getTime(), endsAt.getTime())) : asked;

    return this.data.series(id, {
      metrics: query.metrics ?? [],
      outputs: query.outputs,
      startsAt,
      endsAt,
      stepSeconds: query.stepSeconds,
    });
  }

  /**
   * The sockets a device reports, with what its build announced it understands.
   * A row is a view of `state.hardware` and is never stored twice, so this
   * answers what the device last said rather than what it was last told.
   */
  @Get(':id/sockets')
  @UseGuards(AuthGuard, AccessGuard)
  @Requires('view', 'device')
  @ApiOperation({ summary: 'The smart sockets this device drives' })
  @V1Answer(socketPage)
  public async sockets(@Caller() ctx: AccessContext, @Param('id') id: string): Promise<SocketPage> {
    const device = await this.devices.require(id);
    const sockets = decodeSockets(device.state.hardware, {
      stateChangedAt: device.state.socketStateChangedAt,
      // An override's row carries the seconds it had left when the table was
      // sent, so it is read against the instant the table arrived; without that
      // the countdown would read as full every time somebody looked.
      reportedAt: device.state.socketsReportedAt ?? undefined,
    });

    // One page, always: a device drives at most a table's worth of sockets.
    return {
      items: ctx.isDemo ? demoSockets(sockets) : sockets,
      nextCursor: null,
      capabilities: decodeCapabilities(device.state.hardware),
      lightHold: decodeLightHold(device.state.hardware, device.state.lightHoldReportedAt ?? null),
    };
  }

  @Put(':id/sockets/:slot')
  @HttpCode(HttpStatus.ACCEPTED)
  @UseGuards(AuthGuard, AccessGuard)
  @Requires('manage', 'device')
  @ApiOperation({ summary: 'Pair a socket, re-address one, or give it a role and a timer' })
  @V1Answer(deviceCommandResult, { status: HttpStatus.ACCEPTED })
  public async setSocket(
    @Caller() ctx: AccessContext,
    @Param('id') id: string,
    @Param('slot') slot: string,
    @V1Body(socketUpdate) body: SocketUpdate,
  ): Promise<DeviceCommandResult> {
    const command = { kind: 'socket_set' as const, slot: slotOf(slot), ...body };
    await this.keepSocketLoginsHome(ctx, id, command);
    return published(await this.publisher.command(id, command));
  }

  /**
   * A socket sent no login of its own is reached with the one the device keeps for it - or, for one that never had
   * one, the device's own broker password - in the query string of a plain HTTP request to its address. Pointing a
   * socket at a new address without a login would hand that to whoever answers there, so an API token may add or
   * re-address a socket only with the login it is to use (ADR 0008); a session may as before.
   */
  private async keepSocketLoginsHome(
    ctx: AccessContext,
    id: string,
    command: { slot: number | null; address: string; credentials: { password: string } | null },
  ): Promise<void> {
    if (!ctx.viaApiToken) return;
    // An empty login sent explicitly is the device's own default - its broker password - wherever the socket points.
    refuseApiToken(ctx, command.credentials !== null && !command.credentials.password, "Giving a socket the device's own login");
    if (command.credentials?.password) return;
    const device = await this.devices.require(id);
    const current = command.slot === null ? undefined : decodeSockets(device.state.hardware, {}).find(socket => socket.slot === command.slot);
    refuseApiToken(ctx, current?.address !== command.address, 'Pointing a socket at a new address without its login');
  }

  @Delete(':id/sockets/:slot')
  @HttpCode(HttpStatus.ACCEPTED)
  @UseGuards(AuthGuard, AccessGuard)
  @Requires('manage', 'device')
  @ApiOperation({ summary: "Remove a socket from the device's table" })
  @V1Answer(deviceCommandResult, { status: HttpStatus.ACCEPTED })
  public async removeSocket(@Param('id') id: string, @Param('slot') slot: string): Promise<DeviceCommandResult> {
    return published(await this.publisher.socketAction(id, 'socket_remove', numberOrRole(slot)));
  }

  @Put(':id/sockets/:slot/override')
  @HttpCode(HttpStatus.ACCEPTED)
  @UseGuards(AuthGuard, AccessGuard)
  @Requires('manage', 'device')
  @ApiOperation({ summary: 'Force a socket on or off for a while' })
  @V1Answer(deviceCommandResult, { status: HttpStatus.ACCEPTED })
  public async overrideSocket(
    @Param('id') id: string,
    @Param('slot') slot: string,
    @V1Body(socketOverrideUpdate) body: SocketOverrideUpdate,
  ): Promise<DeviceCommandResult> {
    const command = { kind: 'socket_override', subject: { type: 'socket', id: slot }, ...body } as const;
    return published(await this.publisher.command(id, command));
  }

  @Delete(':id/sockets/:slot/override')
  @HttpCode(HttpStatus.ACCEPTED)
  @UseGuards(AuthGuard, AccessGuard)
  @Requires('manage', 'device')
  @ApiOperation({ summary: "Hand a socket back to its role's control law" })
  @V1Answer(deviceCommandResult, { status: HttpStatus.ACCEPTED })
  public async clearSocketOverride(@Param('id') id: string, @Param('slot') slot: string): Promise<DeviceCommandResult> {
    // `auto` is how the firmware is told to stop overriding; the seconds are
    // what the override would have lasted and are ignored for `auto`.
    const command = { kind: 'socket_override', subject: { type: 'socket', id: slot }, state: 'auto', forSeconds: 0 } as const;
    return published(await this.publisher.command(id, command));
  }

  /**
   * Switching a socket on for a moment is how a person finds out which plug in
   * the tent it is. The firmware puts it back when the time is up, so a test
   * that is never answered still ends.
   */
  @Post(':id/sockets/:slot/tests')
  @HttpCode(HttpStatus.ACCEPTED)
  @UseGuards(AuthGuard, AccessGuard)
  @Requires('manage', 'device')
  @ApiOperation({ summary: 'Switch a socket on for a moment to find it' })
  @V1Answer(deviceCommandResult, { status: HttpStatus.ACCEPTED })
  public async testSocket(
    @Param('id') id: string,
    @Param('slot') slot: string,
    @V1Body(socketTestCreate) _body: SocketTestCreate,
  ): Promise<DeviceCommandResult> {
    // `forSeconds` is how long the caller is going to show the socket as being
    // tested. The command on the wire carries no duration - the firmware runs
    // its own test and puts the socket back itself, which is what makes a test
    // that is never answered still end.
    return published(await this.publisher.socketAction(id, 'socket_test', numberOrRole(slot)));
  }
}

const published = (result: { publishedAt: Date; deviceOnline: boolean }): DeviceCommandResult => ({
  publishedAt: result.publishedAt.toISOString(),
  deviceOnline: result.deviceOnline,
});

/** The newest stored sample a reading knows of: the newest thing it says, over every metric and output. */
const sampleAtOf = (reading: LiveReading): Date | null =>
  [...Object.values(reading.metrics), ...Object.values(reading.outputs)]
    .flatMap(value => (value.measuredAt ? [new Date(value.measuredAt)] : []))
    .reduce<Date | null>((newest, at) => (newest && newest > at ? newest : at), null);

/** A slot is a number in the path; `new` adds a socket to the role rather than configuring one it has. */
const slotOf = (slot: string): number | null => {
  if (slot === 'new') return null;
  if (!/^\d+$/.test(slot)) {
    throw badRequest('socket_unknown', 'A socket is named by the slot it sits in, or by `new` to add one to a role.');
  }

  return Number(slot);
};

/**
 * The two commands that address a row of the reported table take a slot or, on a
 * build that reports no table, the role - which is the only address there is
 * there. A path segment that is neither is refused rather than sent on as a
 * role the firmware would drop without a word.
 */
const numberOrRole = (slot: string): number | SocketRole => {
  if (/^-?\d+$/.test(slot)) return Number(slot);

  const role = socketRoleSchema.safeParse(slot);
  if (!role.success) throw badRequest('socket_unknown', `There is no socket role called ${slot}.`);

  return role.data;
};
