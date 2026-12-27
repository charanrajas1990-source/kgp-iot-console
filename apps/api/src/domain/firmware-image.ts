/**
 * Checks that a file is a complete ESP32 application image before it is accepted (scope OTA-02).
 * Format: Espressif "Firmware Image Format": 24-byte header, segments, one checksum byte at the end
 * of a 16-byte block, then the SHA-256 of everything before it.
 */
import { createHash } from 'node:crypto';
import { FIRMWARE_MAX_BYTES } from '@kgp/shared';
import { InputError } from './errors.ts';

const CHIPS: Record<number, string> = { 0: 'ESP32', 2: 'ESP32-S2', 5: 'ESP32-C3', 9: 'ESP32-S3', 12: 'ESP32-C2', 13: 'ESP32-C6', 16: 'ESP32-H2', 18: 'ESP32-P4' };
/** The board the starter code is written for. */
const ACCEPTED_CHIP = 0;
const APP_DESCRIPTOR = 0xabcd5432;

const refuse = (m: string): never => { throw new InputError([m]); };

export function inspectImage(b: Buffer, version: string): { chip: string; sha256: string } {
  if (b.length === 0) refuse('The file is empty.');
  if (b.length > FIRMWARE_MAX_BYTES) refuse(`The file is larger than ${FIRMWARE_MAX_BYTES / 1024 / 1024} MB.`);
  if (b.every((x) => x === b[0])) refuse('The file is blank.');
  if (b[0] !== 0xe9 || b.length < 24 + 8 + 256) refuse('This is not a firmware file for an ESP32. In Arduino IDE use Sketch, Export Compiled Binary, and choose the file that ends in ".ino.bin".');
  const chip = b.readUInt16LE(12);
  if (chip !== ACCEPTED_CHIP) refuse(`This file is made for another chip (${CHIPS[chip] ?? `number ${chip}`}). The devices use an ESP32: choose the ESP32 board and export the file again.`);
  const segments = b[1]!;
  if (segments < 1 || segments > 16) refuse('The file is damaged: its header is not valid.');
  if (b.readUInt32LE(32) !== APP_DESCRIPTOR) refuse('This is not the application file. Choose the file that ends in ".ino.bin", not the bootloader, partitions or merged file.');
  let at = 24;
  let sum = 0xef;
  for (let s = 0; s < segments; s++) {
    if (at + 8 > b.length) refuse('The file is damaged: it ends too early.');
    const len = b.readUInt32LE(at + 4);
    at += 8;
    if (at + len > b.length) refuse('The file is damaged: it ends too early.');
    for (let i = at; i < at + len; i++) sum ^= b[i]!;
    at += len;
  }
  const end = (at | 15) + 1;
  if (end > b.length || b[end - 1] !== sum) refuse('The file is damaged: its checksum does not match.');
  if (b[23] === 1) {
    if (end + 32 > b.length || !createHash('sha256').update(b.subarray(0, end)).digest().equals(b.subarray(end, end + 32))) refuse('The file is damaged: its check value does not match.');
  }
  // The version is compiled in as text. A device that reports another version could never be shown as updated.
  if (!b.includes(Buffer.from(`${version}\0`, 'latin1'))) refuse(`The version ${version} is not inside this file. Set FW_VERSION to "${version}" in the code, compile and export again.`);
  return { chip: CHIPS[chip]!, sha256: createHash('sha256').update(b).digest('hex') };
}
