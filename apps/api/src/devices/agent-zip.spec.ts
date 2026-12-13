import {describe, expect, it} from 'vitest';
import {crc32, createStoredZip} from './agent-zip.js';

describe('crc32', () => {
  it('matches the standard check value', () => {
    expect(crc32(Buffer.from('123456789', 'utf8'))).toBe(0xcbf43926);
  });
});

describe('createStoredZip', () => {
  it('writes a valid stored archive with both entries', () => {
    const zip = createStoredZip([
      {name: 'EnergyHubAgent.exe', data: Buffer.from('MZ-fake-exe-bytes')},
      {name: 'energyhub.seed.json', data: Buffer.from('{"a":1}', 'utf8')},
    ]);

    // Local file header + first filename.
    expect(zip.readUInt32LE(0)).toBe(0x04034b50);
    expect(zip.subarray(30, 30 + 'EnergyHubAgent.exe'.length).toString('utf8')).toBe(
      'EnergyHubAgent.exe',
    );
    // Payload present verbatim (STORE).
    expect(zip.includes(Buffer.from('MZ-fake-exe-bytes'))).toBe(true);
    expect(zip.includes(Buffer.from('{"a":1}'))).toBe(true);
    // Central directory + end of central directory signatures.
    expect(zip.includes(Buffer.from([0x50, 0x4b, 0x01, 0x02]))).toBe(true);
    const eocd = zip.length - 22;
    expect(zip.readUInt32LE(eocd)).toBe(0x06054b50);
    expect(zip.readUInt16LE(eocd + 10)).toBe(2); // total entries
  });
});
