import { ExistingProvider, Global, Module } from '@nestjs/common';
import { AlarmEngineService } from '@modules/alarm/alarm-engine.service';
import { AlarmModule } from '@modules/alarm/alarm.module';
import { DataModule } from '@modules/data/data.module';
import { CAMERA_DAYLIGHT } from '@modules/data/camera-daylight.port';
import { DataService } from '@modules/data/data.service';
import { DeviceConfigurationService } from '@modules/device-protocol/device-configuration.service';
import { DeviceProtocolModule } from '@modules/device-protocol/device-protocol.module';
import { DevicePublisherService } from '@modules/device-protocol/device-publisher.service';
import { SCHEDULE_FOLLOWER } from '@modules/device-protocol/schedule-clock';
import {
  DEVICE_CAMERA_REPORT_SINK,
  DEVICE_GERMINATION_SINK,
  DEVICE_METRIC_SINK,
  DEVICE_PRESENCE_SINK,
  DEVICE_SAMPLE_SINK,
  DEVICE_SETTINGS_SINK,
  DEVICE_TUNNEL_SINK,
} from '@modules/device-protocol/device-sinks';
import { TunnelModule } from '@modules/tunnel/tunnel.module';
import { TunnelService } from '@modules/tunnel/tunnel.service';
import { CameraModule } from '@modules/v1/camera/camera.module';
import { CameraReportsService } from '@modules/v1/camera/camera-reports.service';
import { LIGHT_STATE_READER } from '@modules/v1/camera/light-state';
import { SERIES_READER } from '@modules/v1/camera/series-reader';
import { StillDaylightService } from '@modules/v1/camera/still-daylight.service';
import { RELAY_REQUEST } from '@modules/v1/camera/relay-request';
import { FirmwareRolloutService } from '@modules/v1/fleet/firmware-rollout.service';
import { FleetModule } from '@modules/v1/fleet/fleet.module';
import { CLIMATE_PRESETS } from '@modules/v1/grow/climate-presets.port';
import { ALARM_ROUTING } from '@modules/alarm/alarm.types';
import { GerminationAlarmsService } from '@modules/alarm/germination-alarms.service';
import { StageAlarmsService } from '@modules/alarm/stage-alarms.service';
import { NotificationModule } from '@modules/v1/notification/notification.module';
import { NotificationService } from '@modules/v1/notification/notification.service';
import { PlanAnnouncerService } from '@modules/v1/notification/plan-announcer.service';
import { DEVICE_PLACEMENT } from '@modules/v1/device/placement.port';
import { MAINTENANCE_STARTER } from '@modules/v1/diary/maintenance.port';
import { DeviceGrowService } from '@modules/v1/diary/device-grow.service';
import { DiaryModule } from '@modules/v1/diary/diary.module';
import { DEVICE_GROW } from '@modules/device-protocol/device-grow.port';
import { PhaseWriterService } from '@modules/v1/phase/phase-writer.service';
import { PhaseModule } from '@modules/v1/phase/phase.module';
import { STAGE_ALARMS } from '@modules/v1/phase/stage-alarms.port';
import { DEVICE_CONFIGURATION_WRITER } from '@modules/v1/plan/device-configuration.port';
import { PLAN_ANNOUNCER } from '@modules/v1/plan/plan-announcer.port';
import { PlanModule } from '@modules/v1/plan/plan.module';
import { PlanService } from '@modules/v1/plan/plan.service';
import { ClimatePresetsModule, ClimatePresetsService } from '@modules/v1/space/climate-presets.service';

const PORTS: ExistingProvider[] = [
  // What a device published, once it has been read: the measurement store,
  // the alarm state machine, the camera pipeline, the tunnel, and the rollout
  // that decides from a device being there whether it is told to update.
  { provide: DEVICE_SAMPLE_SINK, useExisting: DataService },
  { provide: DEVICE_METRIC_SINK, useExisting: AlarmEngineService },
  { provide: DEVICE_CAMERA_REPORT_SINK, useExisting: CameraReportsService },
  { provide: DEVICE_TUNNEL_SINK, useExisting: TunnelService },
  { provide: DEVICE_PRESENCE_SINK, useExisting: FirmwareRolloutService },
  // A device written into germination, or told what germination does about
  // the humidity, has its "too humid" rested or given a rule to warn with by
  // the alarms, which the protocol module only knows to tell.
  { provide: DEVICE_GERMINATION_SINK, useExisting: GerminationAlarmsService },
  // What the camera pipeline needs of a device: a relay to its camera on
  // request, and whether its light is on, which is the one thing `nightOff` asks.
  { provide: RELAY_REQUEST, useExisting: DevicePublisherService },
  { provide: LIGHT_STATE_READER, useExisting: DataService },
  // And what the composer needs of one: the climate it draws over the frames,
  // and the light output that says which of them were taken in the dark.
  { provide: SERIES_READER, useExisting: DataService },
  // A plug has no lamp, so where it keeps no schedule the store asks the
  // cameras of its place whether their stills came out in colour or grey.
  { provide: CAMERA_DAYLIGHT, useExisting: StillDaylightService },
  // The plan puts a device on the settings its step carries, and the protocol
  // module is what knows how to say so.
  { provide: DEVICE_CONFIGURATION_WRITER, useExisting: DeviceConfigurationService },
  // And when the protocol module moves a device's times of day onto its
  // owner's clock, the plan's steps hold times written on the same clock.
  { provide: SCHEDULE_FOLLOWER, useExisting: PlanService },
  // A quarter of an hour in the tent keeps its devices quiet, and the same
  // module is what knows how to tell them.
  { provide: MAINTENANCE_STARTER, useExisting: DevicePublisherService },
  // A grow entering a phase with a preset puts the tent it stands in on that
  // climate, which is the space slice's table and the space slice's write.
  { provide: CLIMATE_PRESETS, useExisting: ClimatePresetsService },
  // And a device that had no settings to write that climate into is put on it as they arrive, which the protocol
  // module only knows to tell.
  { provide: DEVICE_SETTINGS_SINK, useExisting: ClimatePresetsService },
  // And the same phase moves the thresholds the stage binds, which are rules
  // the alarms own and the phase writer only knows the stage of.
  { provide: STAGE_ALARMS, useExisting: StageAlarmsService },
  // A device stood in a tent that is already in a stage takes that stage's
  // thresholds, and which stage that is only the phase writer can say.
  { provide: DEVICE_PLACEMENT, useExisting: PhaseWriterService },
  // An alarm is said out loud by the person's own notification settings
  // unless the rule addresses itself, and the alarms know only that there may
  // be somewhere to route a message to.
  { provide: ALARM_ROUTING, useExisting: NotificationService },
  // And a recipe step that waits for somebody is the same arrangement: the
  // plan knows it is standing still, and who keeps the tent and what each of
  // them asked to be told on is the notifications part's to answer.
  { provide: PLAN_ANNOUNCER, useExisting: PlanAnnouncerService },
  // The grow a device's display shows and what is done at it are the diary's to decide; when the command goes out
  // and how a line is read is the protocol's.
  { provide: DEVICE_GROW, useExisting: DeviceGrowService },
];

/**
 * Where the slices are joined to each other.
 *
 * Each of them names what it wants from outside as a port and depends on nobody
 * for it: the protocol module hands a reading on without knowing there is a
 * measurement store, the camera pipeline asks for a still without knowing what a
 * controller speaks, the plan says what a device should be running without
 * knowing how it is told. Several of those wants point both ways between the
 * same two modules, so binding them inside either would make a cycle of it - and
 * a slice that imported the module it borrows one function from would drag that
 * module's whole graph along with it.
 *
 * Global, because the binding has to be visible in the module that *consumes* the
 * port, and those are spread across the server. Nothing else is global.
 */
@Global()
@Module({
  imports: [
    AlarmModule,
    CameraModule,
    ClimatePresetsModule,
    DataModule,
    DeviceProtocolModule,
    DiaryModule,
    FleetModule,
    NotificationModule,
    PhaseModule,
    PlanModule,
    TunnelModule,
  ],
  providers: PORTS,
  exports: PORTS.map(port => port.provide),
})
export class WiringModule {}
