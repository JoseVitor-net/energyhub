import { Module } from '@nestjs/common';
import { TelemetryModule } from '../telemetry/telemetry.module.js';
import { MqttIngestService } from './mqtt-ingest.service.js';

@Module({
  imports: [TelemetryModule],
  providers: [MqttIngestService],
})
export class MqttModule {}
