import { Module } from '@nestjs/common';
import { TelemetryGateway } from './telemetry.gateway.js';

@Module({
  providers: [TelemetryGateway],
  exports: [TelemetryGateway],
})
export class GatewayModule {}
