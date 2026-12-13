import { Module } from '@nestjs/common';
import { TelemetryModule } from '../telemetry/telemetry.module.js';
import { MqttIngestService } from './mqtt-ingest.service.js';
import { MideaPairController } from './midea-pair.controller.js';
import { MideaPairService } from './midea-pair.service.js';

@Module({
  imports: [TelemetryModule],
  controllers: [MideaPairController],
  providers: [MqttIngestService, MideaPairService],
})
export class MqttModule {}
