import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { connect } from 'mqtt';

export interface MideaPairInput {
  email: string;
  password: string;
  region?: string;
  ip?: string;
}

export interface MideaPairResult {
  ok: boolean;
  error?: string;
  device?: {
    ip: string;
    id: number;
    name: string | null;
    sn: string | null;
    type: number | null;
    version: number | null;
  };
}

/**
 * Asks the Python midea-connector (subscrito em energyhub/midea/pair-request)
 * to cloud-pair the AC with the given SmartHome credentials. The password
 * transits only the local MQTT broker to the connector, is used once for the
 * cloud login, and is never persisted by the API or the connector (only the
 * resulting token/key live in the connector's local state file).
 */
@Injectable()
export class MideaPairService {
  private readonly logger = new Logger(MideaPairService.name);

  pair(input: MideaPairInput): Promise<MideaPairResult> {
    const brokerUrl = process.env.MQTT_URL ?? 'mqtt://localhost:1883';
    const requestId = randomUUID();
    const resultTopic = `energyhub/midea/pair-result/${requestId}`;

    return new Promise((resolve) => {
      const client = connect(brokerUrl, {
        clientId: `energyhub-pair-${process.pid}`,
        reconnectPeriod: 0,
        connectTimeout: 10000,
      });

      const finish = (result: MideaPairResult) => {
        clearTimeout(timer);
        client.end(true);
        resolve(result);
      };

      const timer = setTimeout(() => {
        finish({
          ok: false,
          error:
            'Timeout (120s): o conector Midea não respondeu. Verifique se ele está rodando (docker compose --profile midea up -d midea-connector) e se o ar está ligado na rede.',
        });
      }, 120000);

      client.on('connect', () => {
        client.subscribe(resultTopic);
        client.publish(
          'energyhub/midea/pair-request',
          JSON.stringify({ requestId, ...input }),
        );
      });

      client.on('message', (topic, payload) => {
        if (topic !== resultTopic) return;
        try {
          const json = JSON.parse(payload.toString()) as MideaPairResult;
          finish({ ok: Boolean(json.ok), error: json.error, device: json.device });
        } catch {
          finish({ ok: false, error: 'Resposta inválida do conector Midea.' });
        }
      });

      client.on('error', (err) => {
        this.logger.warn(`pareamento MQTT falhou: ${err.message}`);
        finish({ ok: false, error: `Broker MQTT indisponível: ${err.message}` });
      });
    });
  }
}
