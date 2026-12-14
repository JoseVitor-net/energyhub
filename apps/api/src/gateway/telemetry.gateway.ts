import { JwtService } from '@nestjs/jwt';
import {
  OnGatewayConnection,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';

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
  clientSampleId?: string | null;
  estimated?: boolean;
  batteryPct?: number | null;
  powerState?: string | null;
}

/**
 * Broadcasts normalized telemetry to connected dashboards ('telemetry' event).
 * The handshake must carry a valid API JWT (`auth.token`), so the live feed is
 * not readable by anyone else on the network.
 */
@WebSocketGateway({ cors: { origin: true }, transports: ['websocket', 'polling'] })
export class TelemetryGateway implements OnGatewayConnection {
  @WebSocketServer()
  server!: Server;

  constructor(private readonly jwt: JwtService) {}

  async handleConnection(client: Socket): Promise<void> {
    const header = client.handshake.headers.authorization;
    const token =
      (client.handshake.auth?.token as string | undefined) ??
      (header?.startsWith('Bearer ') ? header.slice(7) : undefined);
    if (!token) {
      client.disconnect();
      return;
    }
    try {
      await this.jwt.verifyAsync(token);
    } catch {
      client.disconnect();
    }
  }

  emitTelemetry(payload: TelemetryEventPayload): void {
    this.server?.emit('telemetry', payload);
  }
}
