import { WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import type { Server } from 'socket.io';

export interface TelemetryEventPayload {
  deviceId: string;
  deviceExternalId?: string;
  timestamp: string;
  watts: number;
  voltageV?: number | null;
  currentA?: number | null;
  cumulativeKwh?: number | null;
  source?: string;
  externalId?: string | null;
}

/** Broadcasts normalized telemetry to connected dashboards ('telemetry' event). */
@WebSocketGateway({ cors: { origin: true }, transports: ['websocket', 'polling'] })
export class TelemetryGateway {
  @WebSocketServer()
  server!: Server;

  emitTelemetry(payload: TelemetryEventPayload): void {
    this.server?.emit('telemetry', payload);
  }
}
