/** Builds a small, valid ESP32 application image with `version` inside. It runs on nothing; it only passes the format checks. */
import { createHash } from 'node:crypto';

export function firmwareFile(version: string, opts: { size?: number; chip?: number } = {}): Buffer {
  const len = Math.ceil((opts.size ?? 4096) / 4) * 4;
  const data = Buffer.alloc(len);
  data.writeUInt32LE(0xabcd5432, 0);
  data.write('kgp-test', 48, 'latin1');
  for (let i = 256; i < len; i++) data[i] = (i * 31) & 255;
  data.write(`${version}\0`, 300, 'latin1');
  const head = Buffer.alloc(32);
  head[0] = 0xe9; head[1] = 1; head[23] = 1;
  head.writeUInt16LE(opts.chip ?? 0, 12);
  head.writeUInt32LE(0x3f400020, 24);
  head.writeUInt32LE(len, 28);
  const body = Buffer.concat([head, data]);
  const padded = Buffer.alloc((body.length | 15) + 1);
  body.copy(padded);
  padded[padded.length - 1] = data.reduce((s, b) => s ^ b, 0xef);
  return Buffer.concat([padded, createHash('sha256').update(padded).digest()]);
}
