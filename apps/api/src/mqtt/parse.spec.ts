import { describe, expect, it } from 'vitest';
import { parseMqttMessage } from './parse.js';

const now = new Date('2026-12-13T18:00:00.000Z');

describe('parseMqttMessage', () => {
  it('generic energyhub topic', () => {
    const r = parseMqttMessage(
      'energyhub/SIM-001/telemetry',
      '{"watts":450,"voltageV":220,"currentA":2.05}',
      now,
    );
    expect(r?.kind).toBe('sample');
    if (r?.kind === 'sample') {
      expect(r.sample.externalId).toBe('SIM-001');
      expect(r.sample.watts).toBe(450);
      expect(r.sample.voltageV).toBe(220);
    }
  });

  it('tasmota tele/*/SENSOR', () => {
    const r = parseMqttMessage(
      'tele/cozinha/SENSOR',
      '{"Time":"2026-12-13T18:00:00","ENERGY":{"Power":123,"Voltage":221,"Current":0.56,"Total":42.7}}',
      now,
    );
    expect(r?.kind).toBe('sample');
    if (r?.kind === 'sample') {
      expect(r.sample.externalId).toBe('cozinha');
      expect(r.sample.watts).toBe(123);
      expect(r.sample.cumulativeKwh).toBe(42.7);
    }
  });

  it('shelly gen1 relay power', () => {
    const r = parseMqttMessage('shellies/shellyplug-s-123456/relay/0/power', '87.5', now);
    expect(r?.kind).toBe('sample');
    if (r?.kind === 'sample') {
      expect(r.sample.externalId).toBe('shellyplug-s-123456');
      expect(r.sample.watts).toBe(87.5);
    }
  });

  it('shelly gen2 RPC status', () => {
    const r = parseMqttMessage(
      'shellyplug-s-abcdef/status/switch:0',
      '{"id":0,"apower":87.5,"voltage":231,"current":0.4,"aenergy":{"total":12345.6}}',
      now,
    );
    expect(r?.kind).toBe('sample');
    if (r?.kind === 'sample') {
      expect(r.sample.externalId).toBe('shellyplug-s-abcdef');
      expect(r.sample.watts).toBe(87.5);
      expect(r.sample.voltageV).toBe(231);
      expect(r.sample.cumulativeKwh).toBeCloseTo(12.3456, 6);
    }
  });

  it('esphome metric topics', () => {
    const r = parseMqttMessage('esphome/pc-quarto/power/state', '210', now);
    expect(r).toEqual({
      kind: 'esphome-metric',
      externalId: 'pc-quarto',
      metric: 'watts',
      value: 210,
    });
  });

  it('ignora topicos/payloads invalidos', () => {
    expect(parseMqttMessage('foo/bar', '{}', now)).toBeNull();
    expect(parseMqttMessage('energyhub/X/telemetry', '{"foo":1}', now)).toBeNull();
    expect(parseMqttMessage('tele/x/SENSOR', 'not json', now)).toBeNull();
  });
});
