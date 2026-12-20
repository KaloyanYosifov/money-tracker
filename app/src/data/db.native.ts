import { open } from "@op-engineering/op-sqlite";
import { PowerSyncDatabase } from "@powersync/react-native";

import type { AppDatabase } from "./db";
import { getEncryptionKey } from "./encryptionKey.native";
import { AppSchema } from "./schema";

const DB_FILENAME = "money.db";

// PowerSync React Native v2 opens op-sqlite through its built-in
// OPSqliteOpenFactory. The encryption key needs "op-sqlite": { "sqlcipher": true }
// in package.json.
export async function createDatabase(): Promise<AppDatabase> {
  const encryptionKey = await getEncryptionKey(removeDatabaseFiles);
  return new PowerSyncDatabase({
    schema: AppSchema,
    database: {
      dbFilename: DB_FILENAME,
      sqliteOptions: { encryptionKey },
    },
  });
}

// A new key cannot read files that an older key wrote, for example after a
// backup restore to a new phone. The synced data comes back from the server.
function removeDatabaseFiles(key: string): void {
  for (const name of [DB_FILENAME, `${DB_FILENAME}-wal`, `${DB_FILENAME}-shm`]) {
    open({ name, encryptionKey: key }).delete();
  }
}
