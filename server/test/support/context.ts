import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The suite runs in lanes: every jest worker has a server, a database, a broker
 * and the fakes to itself, and the specs it is given run one after another
 * against them. A lane is numbered as jest numbers its workers; globalSetup,
 * which runs in none of them, names the lane it is starting instead.
 */
const OWN_LANE = process.env.JEST_WORKER_ID ?? '1';

/** What a lane keeps on disk: the server's logs, the ffmpeg shim's state and the context below. */
export const laneDirectory = (lane = OWN_LANE): string => join(__dirname, '..', '.tmp', `lane-${lane}`);

/** Where globalSetup hands a lane's running stack over to its worker process. */
const contextFile = (lane = OWN_LANE): string => join(laneDirectory(lane), 'context.json');

export interface HarnessContext {
  /** Base URL of the API under test, e.g. http://127.0.0.1:34567 */
  baseUrl: string;
  /** Control plane of the fake InfluxDB and SMTP servers. */
  controlUrl: string;
  mongoUri: string;
  mqttPort: number;
  /** Credentials the bootstrapped admin account is created with. */
  admin: { username: string; password: string };
  /** Shared secret the RabbitMQ auth endpoints expect. */
  mqttAuthSecret: string;
  /** Token that authorises the automation-only endpoints. */
  automationToken: string;
  selfRegistrationPassword: string;
  /** The environment the app under test was started with, for specs that start another one. */
  appEnv: Record<string, string>;
}

export const writeContext = (lane: string, context: HarnessContext): void => {
  mkdirSync(laneDirectory(lane), { recursive: true });
  writeFileSync(contextFile(lane), JSON.stringify(context, null, 2));
};

export const readContext = (): HarnessContext => {
  try {
    return JSON.parse(readFileSync(contextFile(), 'utf8'));
  } catch {
    throw new Error(`No harness context at ${contextFile()}. Run the suite through jest so globalSetup starts the stack.`);
  }
};
