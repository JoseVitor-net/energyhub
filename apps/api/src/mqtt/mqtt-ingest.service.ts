import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { connect, type MqttClient } from 'mqtt';
import { TelemetryService } from '../telemetry/telemetry.service.js';
import { DeviceSource } from '../generated/prisma/enums.js';
import { MQTT_TOPICS, parseMqttMessage, type ParsedSample } from './parse.js';

interface MetricCache {
  watts?: { value: number; at: number };
  voltageV?: { value: number; at: number };
  currentA?: { value: number; at: number };
}

/**
 * MQTT ingest bridge. Subscribes to the conventions in docs/mqtt.md
 * (generic energyhub topics, Tasmota SENSOR topics, Shelly Gen1 relay power,
 * ESPHome sensor states) and feeds the same normalized telemetry pipeline
 * as the REST ingest and the Windows agent. Devices must be registered in
 * the panel first, with externalId matching the topic segment.
 *
 * Env: MQTT_URL (default mqtt://localhost:1883), MQTT_ENABLED=false to skip.
 */
@Injectable()
export class MqttIngestService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MqttIngestService.name);
  private client: MqttClient | undefined;
  private readonly esphomeCache = new Map<string, MetricCache>();

  constructor(private readonly telemetry: TelemetryService) {}

  onModuleInit(): void {
    if (process.env.MQTT_ENABLED === 'false') {
      this.logger.log('MQTT ingest desligado (MQTT_ENABLED=false)');
      return;
    }
    const url = process.env.MQTT_URL ?? 'mqtt://localhost:1883';
    this.client = connect(url, {
      clientId: `energyhub-api-${process.pid}`,
      reconnectPeriod: 5000,
      connectTimeout: 10000,
    });
    this.client.on('connect', () => {
      this.logger.log(`MQTT conectado em ${url} — assinando ${MQTT_TOPICS.join(', ')}`);
      this.client?.subscribe(MQTT_TOPICS);
    });
    this.client.on('message', (topic, payload) => {
      void this.handleMessage(topic, payload.toString()).catch((err: unknown) =>
        this.logger.warn(`MQTT ${topic}: ${String(err)}`),
      );
    });
    this.client.on('error', (err) => {
      this.logger.warn(`MQTT erro: ${err.message}`);
    });
  }

  onModuleDestroy(): void {
    this.client?.end(true);
  }

  private async handleMessage(topic: string, text: string): Promise<void> {
    const parsed = parseMqttMessage(topic, text, new Date());
    if (!parsed) return;

    if (parsed.kind === 'esphome-metric') {
      const cache = this.esphomeCache.get(parsed.externalId) ?? {};
      const nowMs = Date.now();
      cache[parsed.metric] = { value: parsed.value, at: nowMs };
      this.esphomeCache.set(parsed.externalId, cache);
      if (parsed.metric !== 'watts') return; // emit samples on power updates
      await this.ingestSample({
        externalId: parsed.externalId,
        timestamp: new Date(),
        watts: parsed.value,
        voltageV: fresh(cache.voltageV, nowMs),
        currentA: fresh(cache.currentA, nowMs),
        source: DeviceSource.MQTT,
      });
      return;
    }

    await this.ingestSample(parsed.sample);
  }

  private async ingestSample(sample: {
    externalId: string;
    timestamp: Date;
    watts: number;
    voltageV?: number;
    currentA?: number;
    cumulativeKwh?: number;
    source: ParsedSample['source'];
  }): Promise<void> {
    try {
      await this.telemetry.ingest({
        deviceExternalId: sample.externalId,
        timestamp: sample.timestamp.toISOString(),
        watts: sample.watts,
        voltageV: sample.voltageV,
        currentA: sample.currentA,
        cumulativeKwh: sample.cumulativeKwh,
        source: sample.source,
      });
    } catch (err) {
      // Unknown device (not registered in the panel yet) — ignore quietly at debug level.
      this.logger.debug(`MQTT ignorado para ${sample.externalId}: ${String(err)}`);
    }
  }
}

function fresh(entry: { value: number; at: number } | undefined, nowMs: number): number | undefined {
  return entry && nowMs - entry.at <= 30_000 ? entry.value : undefined;
}
