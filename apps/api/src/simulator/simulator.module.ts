import { Module } from '@nestjs/common';
import { TelemetryModule } from '../telemetry/telemetry.module.js';
import { SimulatorService } from './simulator.service.js';

@Module({
  imports: [TelemetryModule],
  providers: [SimulatorService],
})
export class SimulatorModule {}
