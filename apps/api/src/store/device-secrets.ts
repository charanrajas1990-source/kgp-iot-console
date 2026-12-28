import { GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import type { Db } from './db.ts';

export interface DeviceSecret { hash: string; madeAt: string; madeByName: string }

/** The password each device signs in to the broker with. Only its hash is kept: SHA-256 for a random one (192 bits), scrypt for one a person chose. */
export const deviceSecrets = (db: Pick<Db, 'doc' | 't'>) => {
  const get = async (PK: string, SK: string) => (await db.doc.send(new GetCommand({ TableName: db.t.main, Key: { PK, SK } }))).Item;
  return {
    async put(deviceId: string, s: DeviceSecret): Promise<void> {
      await db.doc.send(new PutCommand({ TableName: db.t.main, Item: { PK: `DEV#${deviceId}`, SK: 'BROKER', entity: 'device-secret', ...s } }));
    },
    async info(deviceId: string): Promise<Omit<DeviceSecret, 'hash'> | null> {
      const r = await get(`DEV#${deviceId}`, 'BROKER');
      return r ? { madeAt: r.madeAt as string, madeByName: r.madeByName as string } : null;
    },
    /** For the broker: only for a device that exists and is not archived. */
    async hashOf(slug: string): Promise<string | null> {
      const id = (await get(`SLUG#${slug}`, 'SLUG'))?.deviceId as string | undefined;
      if (!id) return null;
      const [meta, secret] = await Promise.all([get(`DEV#${id}`, 'META'), get(`DEV#${id}`, 'BROKER')]);
      return !meta || meta.archivedAt ? null : (secret?.hash as string | undefined) ?? null;
    },
  };
};
