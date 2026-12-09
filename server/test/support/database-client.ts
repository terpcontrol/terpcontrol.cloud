import * as os from 'node:os';
import { mongo } from 'mongoose';
import { context } from './api';

/**
 * A driver client on the suite's database, for what a spec puts there or reads back directly.
 *
 * Driver 7 loads `os` for its handshake with a dynamic `import()`, and jest's CommonJS sandbox refuses that without
 * `--experimental-vm-modules`. The handshake then goes out without the client metadata the server requires, the
 * server turns it away ("Missing required sub-document 'driver'"), and `connect()` waits out server selection - in
 * every spec that seeds a row. Handing the driver `os` itself leaves nothing to import. The app under test runs as a
 * process of its own and is not affected.
 */
export const databaseClient = (): mongo.MongoClient => new mongo.MongoClient(context.mongoUri, { runtimeAdapters: { os } });
