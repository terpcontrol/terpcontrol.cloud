import { Module } from '@nestjs/common';
import { ApiTokensModule } from '../api-tokens/api-tokens.module';
import { McpController } from './mcp.controller';
import { McpService } from './mcp.service';

/** The endpoint AI assistants connect to: tools and context over the routes of `/v1`, which stay the only way to the data. */
@Module({
  imports: [ApiTokensModule],
  controllers: [McpController],
  providers: [McpService],
})
export class McpModule {}
