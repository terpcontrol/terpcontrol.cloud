import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { DemoReadOnlyGuard } from './common/auth/demo-read-only.guard';
import { SecurityModule } from './common/auth/auth.module';
import { ApiExceptionFilter } from './common/exception.filter';
import { OutgoingMessagesService } from './common/outgoing-messages';
import { V1CommonModule } from './common/v1/v1.module';
import { ENV_FILE, configNamespaces } from './config/configuration';
import { validateEnvironment } from './config/validate-environment';
import { DatabaseModule } from './database/database.module';
import { MigrationsModule } from './migrations/migrations.module';
import { AlarmModule } from './modules/alarm/alarm.module';
import { CleanupModule } from './modules/cleanup/cleanup.module';
import { DataModule } from './modules/data/data.module';
import { DeviceProtocolModule } from './modules/device-protocol/device-protocol.module';
import { HealthModule } from './modules/health/health.module';
import { MailModule } from './modules/mail/mail.module';
import { MqttModule } from './modules/mqtt/mqtt.module';
import { MqttAuthModule } from './modules/mqtt-auth/mqtt-auth.module';
import { RetentionModule } from './modules/retention/retention.module';
import { TunnelModule } from './modules/tunnel/tunnel.module';
import { AccountDeletionModule } from './modules/v1/account-deletion/account-deletion.module';
import { AccountModule } from './modules/v1/account/account.module';
import { AdminUsersModule } from './modules/v1/admin-users/admin-users.module';
import { CameraModule } from './modules/v1/camera/camera.module';
import { ChartViewModule } from './modules/v1/chart-view/chart-view.module';
import { DeviceModule } from './modules/v1/device/device.module';
import { DiaryModule } from './modules/v1/diary/diary.module';
import { FleetModule } from './modules/v1/fleet/fleet.module';
import { GrowModule } from './modules/v1/grow/grow.module';
import { HomeModule } from './modules/v1/home/home.module';
import { NewsModule } from './modules/v1/news/news.module';
import { NotificationModule } from './modules/v1/notification/notification.module';
import { OverviewModule } from './modules/v1/overview/overview.module';
import { PhaseModule } from './modules/v1/phase/phase.module';
import { PlanModule } from './modules/v1/plan/plan.module';
import { SchemeModule } from './modules/v1/scheme/scheme.module';
import { SessionsModule } from './modules/v1/sessions/sessions.module';
import { ApiTokensModule } from './modules/v1/api-tokens/api-tokens.module';
import { FeedbackModule } from './modules/v1/feedback/feedback.module';
import { McpModule } from './modules/v1/mcp/mcp.module';
import { SharingModule } from './modules/v1/sharing/sharing.module';
import { MembersModule } from './modules/v1/members/members.module';
import { SpaceModule } from './modules/v1/space/space.module';
import { TimelineModule } from './modules/v1/timeline/timeline.module';
import { WiringModule } from './wiring.module';

/**
 * The server, assembled: the ground it stands on, the transports it speaks, the
 * loops that run without a caller, and the slices of `/v1`.
 *
 * The order here is the order of dependence rather than anything Nest enforces -
 * it builds the graph from the imports of each module - so it reads as what
 * rests on what. `WiringModule` is last because it is what joins the slices to
 * each other, and the migrations run before any of this serves: `main.ts` calls
 * the runner between building the application and letting it listen.
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: configNamespaces,
      validate: validateEnvironment,
      envFilePath: ENV_FILE,
      cache: true,
    }),
    DatabaseModule,
    MigrationsModule,
    SecurityModule,
    V1CommonModule,

    // The transports: a broker connection, a mail sender, and the relay that
    // reaches a device's own network through its MQTT connection.
    MqttModule,
    MailModule,
    TunnelModule,

    // The boundary towards the hardware, and the broker's authentication
    // backend, which answers about the same credentials.
    DeviceProtocolModule,
    MqttAuthModule,

    // The stores and the engines that run without anybody asking.
    DataModule,
    PhaseModule,
    PlanModule,
    AlarmModule,
    CameraModule,
    FleetModule,

    // The routes of `/v1`.
    SessionsModule,
    ApiTokensModule,
    AccountModule,
    AccountDeletionModule,
    AdminUsersModule,
    DeviceModule,
    SpaceModule,
    MembersModule,
    GrowModule,
    SchemeModule,
    ChartViewModule,
    DiaryModule,
    HomeModule,
    OverviewModule,
    TimelineModule,
    SharingModule,
    NotificationModule,
    NewsModule,
    FeedbackModule,

    // The same routes again, as tools for a person's AI assistant.
    McpModule,

    // The probes, the daily sweep for records nothing can reach any more, and
    // the nightly one that summarises climate past its window.
    HealthModule,
    CleanupModule,
    RetentionModule,

    WiringModule,
  ],
  providers: [OutgoingMessagesService, { provide: APP_FILTER, useClass: ApiExceptionFilter }, { provide: APP_GUARD, useClass: DemoReadOnlyGuard }],
})
export class AppModule {}
