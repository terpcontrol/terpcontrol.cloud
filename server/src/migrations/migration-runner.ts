import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, mongo } from 'mongoose';
import { V1_MODELS_MIGRATED_IN_PLACE } from '@database/models.module';
import type { MigrationRejectDocument } from '@database/schemas/v1/migrations.schema';
import { migrationConfig } from '@config/configuration';
import { errorText } from '@utils/error-text';
import { logger } from '@utils/logger';
import { keyAccounts, refuseAccountsSharingAName } from './account-names';
import { derivedId } from './ids';
import { MigrationContext, MigrationStep } from './migration';
import { MigrationLock } from './migration-lock';
import {
  MigrationRefusal,
  PreflightFailure,
  StaleMigrationRecord,
  TwoGenerationsOfOldData,
  plural,
  preflight,
  twoGenerationsOfOldData,
  unmigratedCollections,
} from './preflight';
import { MIGRATION_STEPS } from './steps';

/** Where a run is recorded, and what says a migration has already been applied. */
const MIGRATIONS = 'migrations';

interface MigrationOutcome {
  name: string;
  durationMs: number;
  stats: Record<string, number>;
  rejects: MigrationRejectDocument[];
  rejectCount: number;
}

/**
 * What a run throws when a transform could not take a row.
 *
 * Its message is the step's whole report rather than a sentence, so whoever
 * reads it sees every row that step rejected and why - which is the thing to
 * act on, and the thing a count alone hides.
 */
export class RejectedRows extends MigrationRefusal {
  constructor(outcome: MigrationOutcome) {
    super(formatRejects(outcome));
  }
}

/** The report a person reads: what was refused, why, and which row it was. */
const formatRejects = (outcome: MigrationOutcome): string => {
  const shown = outcome.rejects.map(reject => {
    const where = reject.detail ? ` (${reject.detail})` : '';
    const kept = reject.dropped ? 'not migrated' : 'migrated without it';
    return `  ${reject.source}/${reject.id}${where}\n    ${reject.reason}\n    ${kept}`;
  });
  const more = outcome.rejectCount > shown.length ? `\n  … and ${outcome.rejectCount - shown.length} more of the same kind.` : '';

  return [
    `${outcome.name} could not take ${plural(outcome.rejectCount, 'row')}, and the run stopped there.`,
    '',
    'What it was written after is kept, so fixing these and running again carries on rather than starting over.',
    'If leaving them behind is what you want, run again with --allow-rejects (MIGRATION_ALLOW_REJECTS=true at boot).',
    '',
    ...shown,
    more,
  ].join('\n');
};

export interface MigrationRunReport {
  dryRun: boolean;
  applied: MigrationOutcome[];
  /** Named rather than counted: an operator reading the report wants to see what was already there. */
  alreadyApplied: string[];
}

/**
 * What a run is doing, as it happens.
 *
 * A run that only reports when it returns is silent for exactly as long as it
 * takes - four minutes of nothing on a database with a few hundred thousand
 * rows in it - and a run that throws says nothing at all about the steps that
 * applied before it. Neither is something an operator can read, so the report
 * the caller gets at the end is what a run *did*, and this is what it is doing.
 */
export type RunEvent =
  | { at: 'nothing-to-do'; applied: number }
  | { at: 'checking'; pending: string[]; applied: string[] }
  | { at: 'starting'; pending: string[] }
  | { at: 'step-starting'; name: string; index: number; of: number }
  | { at: 'step-finished'; outcome: MigrationOutcome; index: number; of: number }
  | { at: 'finished'; applied: MigrationOutcome[]; durationMs: number }
  | { at: 'stopped'; step: string | null };

type RunWatcher = (event: RunEvent) => void;

/**
 * One wording for what a run is doing, so the boot log and the command cannot
 * drift apart. `Migrations:` for the run, `Migration <name>` for a step, which
 * is the prefix the lock and the index builder already use. A dry run says
 * rehearsed where a real one says applied, because it wrote none of it.
 */
export const runProgress = (event: RunEvent, dryRun = false): { level: 'info' | 'warn' | 'error'; line: string } => {
  const took = dryRun ? 'rehearsed' : 'applied';

  switch (event.at) {
    case 'nothing-to-do':
      // The line that tells "already migrated" from "never looked", which
      // nothing said before: both were silence.
      return { level: 'info', line: `Migrations: nothing to do; all ${event.applied} of them have already been applied` };
    case 'checking':
      return {
        level: 'info',
        line:
          `Migrations: ${event.pending.length} of ${MIGRATION_STEPS.length} to apply` +
          `${event.applied.length > 0 ? ` (${event.applied.length} already applied)` : ''}; checking the database first`,
      };
    case 'starting':
      return event.pending.length === 0
        ? { level: 'info', line: 'Migrations: nothing left to apply; another instance had just finished' }
        : { level: 'info', line: `Migrations: ${dryRun ? 'rehearsing' : 'applying'} ${event.pending.join(', ')}` };
    case 'step-starting':
      return { level: 'info', line: `Migration ${event.name} starting (${event.index} of ${event.of})` };
    case 'step-finished':
      return {
        level: event.outcome.rejectCount > 0 ? 'warn' : 'info',
        line:
          `Migration ${event.outcome.name} ${took} in ${event.outcome.durationMs} ms` +
          `${event.outcome.rejectCount > 0 ? `, ${plural(event.outcome.rejectCount, 'row')} refused` : ''}: ${describe(event.outcome)}`,
      };
    case 'finished': {
      const refused = event.applied.reduce((total, outcome) => total + outcome.rejectCount, 0);
      return {
        level: 'info',
        line:
          `Migrations: finished; ${plural(event.applied.length, 'migration')} ${took} in ${event.durationMs} ms` +
          `${refused > 0 ? `, ${plural(refused, 'row')} refused` : ''}` +
          // A rehearsal's duration is not the outage, and the number on its own
          // reads exactly as if it were. What it leaves out is said where it is
          // printed rather than in a paragraph further down.
          `${dryRun ? `, of which ${plural(documentsCopied(event.applied), 'document')} were transformed and none written` : ''}`,
      };
    }
    case 'stopped':
      return { level: 'error', line: `Migrations: stopped${event.step ? ` at ${event.step}` : ''}; nothing after that was written` };
  }
};

/**
 * Every document a run copied - and on a rehearsal, every document it did not.
 *
 * It is the size of the part a dry run leaves out. A rehearsal reads every row
 * and runs every transform, and then writes none of them: each of these would
 * have been an upsert with an index to maintain, which is the work the server is
 * down for and the work the rehearsal's duration says nothing about.
 */
export const documentsCopied = (applied: MigrationOutcome[]): number =>
  applied.reduce(
    (total, outcome) =>
      total + Object.entries(outcome.stats).reduce((written, [key, value]) => (key.endsWith('.written') ? written + value : written), 0),
    0,
  );

/** A refusal is a report to read, not a crash: it prints as it was written, with no stack in front of it. */
export const migrationFailureText = (error: unknown): string => (error instanceof MigrationRefusal ? error.message : errorText(error));

/**
 * Applies the migrations in order, once each.
 *
 * It runs at boot, before the server listens or subscribes to MQTT, so that
 * nothing reads or writes a collection while it is being renamed aside and
 * copied. A failure throws, which ends the boot: a half-migrated server serving
 * requests is the one outcome nothing here can reason about afterwards.
 */
@Injectable()
export class MigrationRunner {
  constructor(@InjectConnection() private readonly connection: Connection) {}

  private get db(): mongo.Db {
    // Nest opens the connection before the first provider that needs it is
    // built, so the driver's handle is there by the time anything calls this.
    return this.connection.db!;
  }

  public async runAtBoot(): Promise<void> {
    try {
      // Nobody types a flag when a container starts, so the deliberate way past
      // a rejected row is set where the rest of the deployment is.
      await this.run({
        dryRun: false,
        allowRejects: migrationConfig().allowRejects,
        watch: event => {
          const { level, line } = runProgress(event);
          logger[level](line);
        },
      });
    } catch (error) {
      // Written here rather than left to the fatal handler, which would put a
      // stack between the reason and the reader and print the whole of it twice.
      logger.error(migrationFailureText(error));
      throw new Error('Migrations: the database was not migrated; the reason is above');
    }

    await this.finish();
  }

  /**
   * Everything a run refuses to start on, in the order it asks: the database
   * against itself and the record against the database first, because an answer
   * about a database holding two copies of the old data is an answer about
   * neither of them. `migrate:check` is this and nothing else.
   */
  public async check(): Promise<void> {
    await this.refuseTwoGenerationsOfOldData();
    await this.refuseAStaleRecord();
    await refuseAccountsSharingAName(this.db);
    await this.refuseUnmigratableRows();
  }

  /**
   * Two copies of the old data, which no run can choose between.
   *
   * Asked before the record is, and whether or not there is a record at all: the
   * advice that follows a stale record is to drop `migrations` and start again,
   * and on this database that would transform the migration-day copy and discard
   * the restore somebody had just performed. So it is a refusal of its own, in
   * the same words `migrate:check` refuses it in.
   */
  private async refuseTwoGenerationsOfOldData(): Promise<void> {
    const found = await twoGenerationsOfOldData(this.db);
    if (found.length > 0) throw new TwoGenerationsOfOldData(found);
  }

  /**
   * The record is not believed on its own, where it claims a step has run.
   *
   * A dump taken before the upgrade and restored into a database this release
   * has already started against comes out looking migrated: a restore drops
   * only the collections the archive carries, so the `migrations` record of the
   * database it landed in survives. Nothing is then pending, nothing is renamed
   * aside, and the server serves accounts in a shape nobody can sign in to.
   *
   * A record of a run that stopped part way survives a restore exactly as a
   * complete one does, and is the more dangerous of the two: a handful of steps
   * count as applied, the rest run over freshly restored old data, and the boot
   * *succeeds* half-migrated. So the question is asked of each recorded step
   * rather than only of a full record - a step that ran has moved the
   * collections it reads aside, and finding one of them still standing under its
   * own name with old rows in it says the record is describing a database that
   * is no longer there. The collections no recorded step has reached yet are
   * exactly where a resumable run leaves them, and are not asked about.
   *
   * A `listCollections` and at most twelve counts, on a boot that would
   * otherwise do nothing at all.
   */
  public async refuseAStaleRecord(): Promise<void> {
    const applied = await this.appliedNames();
    if (applied.size === 0) return;

    const moved = new Set(MIGRATION_STEPS.filter(step => applied.has(step.name)).flatMap(step => [...(step.moves ?? [])]));
    const stale = (await unmigratedCollections(this.db)).filter(name => moved.has(name));
    if (stale.length > 0) throw new StaleMigrationRecord(stale, applied.size, MIGRATION_STEPS.length);
  }

  /** Two rows that claim to be one thing, or a row pointing at one that is not there. */
  private async refuseUnmigratableRows(): Promise<void> {
    const found = await preflight(this.db);
    if (found.problems.length > 0) throw new PreflightFailure(found);
  }

  public async run({
    dryRun,
    allowRejects = false,
    watch,
  }: {
    dryRun: boolean;
    allowRejects?: boolean;
    watch?: RunWatcher;
  }): Promise<MigrationRunReport> {
    const startedAt = Date.now();
    const applied = await this.appliedNames();
    const report: MigrationRunReport = { dryRun, applied: [], alreadyApplied: MIGRATION_STEPS.filter(s => applied.has(s.name)).map(s => s.name) };

    // The database against itself and then the record against the database,
    // before the pending list is acted on and whether or not anything is
    // pending: neither is something a step can recover from afterwards.
    await this.refuseTwoGenerationsOfOldData();
    await this.refuseAStaleRecord();
    // Also where nothing is pending: an earlier version of the server may have run in between and let one in.
    await refuseAccountsSharingAName(this.db);

    if (report.alreadyApplied.length === MIGRATION_STEPS.length) {
      watch?.({ at: 'nothing-to-do', applied: report.alreadyApplied.length });
      return report;
    }

    watch?.({ at: 'checking', pending: MIGRATION_STEPS.filter(s => !applied.has(s.name)).map(s => s.name), applied: report.alreadyApplied });

    // Before the lock and before any step, on a dry run as much as on a real
    // one: a database that holds two rows claiming to be one thing is not one to
    // half-migrate and ask about afterwards. Only where something is still
    // pending - a database every step has run on holds the new shapes, which
    // these checks say nothing about.
    await this.refuseUnmigratableRows();

    // Taken before the pending list is read again: the instance that waited for
    // it has just finished, and what it applied has to count as applied here.
    const lock = dryRun ? null : await MigrationLock.acquire(this.db);
    let reached: string | null = null;
    try {
      const alreadyApplied = dryRun ? applied : await this.appliedNames();
      report.alreadyApplied = MIGRATION_STEPS.filter(step => alreadyApplied.has(step.name)).map(step => step.name);

      const pending = MIGRATION_STEPS.filter(step => !alreadyApplied.has(step.name));
      watch?.({ at: 'starting', pending: pending.map(step => step.name) });

      for (const [index, step] of pending.entries()) {
        reached = step.name;
        watch?.({ at: 'step-starting', name: step.name, index: index + 1, of: pending.length });

        const outcome = await this.apply(step, dryRun, allowRejects);
        report.applied.push(outcome);
        watch?.({ at: 'step-finished', outcome, index: index + 1, of: pending.length });

        // A row a transform could not take is a row that will not be in the new
        // model, and a report nobody has to read is not a safeguard: an entry
        // rule that dropped every diary line anybody had ever written reported
        // each one and finished green. So the run stops here with what this step
        // rejected, and whoever reads it decides - fix the rows and run again,
        // or say with `allowRejects` that leaving them behind is the intention.
        // What was written stays: every copy is an upsert keyed by the document
        // it came from, so the next run carries on rather than starting over.
        //
        // A rehearsal is the exception, and has to be: it is read to find out
        // what the real run will refuse, and a dry run that stopped at the first
        // step with a reject in it never rehearsed the transforms after that one
        // - so the report an operator reads before setting `--allow-rejects`
        // would name the rows of one step and stay silent about every step it
        // never reached.
        if (!dryRun && !allowRejects && outcome.rejectCount > 0) throw new RejectedRows(outcome);
      }

      reached = null;
    } catch (error) {
      // Said before the reason is, so that a log which ends in a crash still
      // names how far the run got - which the report, discarded with the throw,
      // no longer can.
      watch?.({ at: 'stopped', step: reached });
      throw error;
    } finally {
      await lock?.release();
    }

    watch?.({ at: 'finished', applied: report.applied, durationMs: Date.now() - startedAt });
    return report;
  }

  /**
   * What a run ends with, on every boot rather than only after a migration
   * applied something: the keys an earlier version of the server left out, and
   * then the indexes that hold them unique.
   *
   * Public because the command-line run has to end where a boot ends: it
   * registers the same models and leaves the same database behind.
   */
  public async finish(): Promise<void> {
    await keyAccounts(this.db, false);
    await this.buildSeparatedIndexes();
  }

  /**
   * `users` and `devices` are the two collections the migration rewrites under
   * their own name, so the models of them are registered with their index
   * building turned off (`database/models.module.ts`): mongoose starts a
   * model's builds as the model is compiled, which is before this runs, and an
   * unmigrated document carries none of the fields those indexes are unique on.
   *
   * By the time a run has finished, whatever stood under those names has been
   * renamed aside and what is there now is the new model's alone - on a fresh
   * install because there was never anything else. So the builds happen here,
   * on every boot rather than only after a migration applied something: they
   * are idempotent, and a boot that applies nothing is the ordinary one.
   *
   * A failure is logged rather than thrown, as every index build in this server
   * is: a missing index is slow, and refusing to start is worse.
   */
  private async buildSeparatedIndexes(): Promise<void> {
    for (const name of V1_MODELS_MIGRATED_IN_PLACE) {
      const model = this.connection.models[name];
      if (!model) continue;

      try {
        await model.createIndexes();
      } catch (error) {
        logger.error(`Migrations: building the indexes of ${model.collection.collectionName} failed: ${error}`);
      }
    }
  }

  private async apply(step: MigrationStep, dryRun: boolean, allowRejects: boolean): Promise<MigrationOutcome> {
    const startedAt = Date.now();
    const context = new MigrationContext(this.db, dryRun, new Date(), migrationConfig().locale);

    try {
      // The step's own sources, moved out of the way before it reads them. Here
      // rather than in the step, so that what a step has moved is something the
      // stale-record check can read off it without running it.
      for (const collection of step.moves ?? []) await context.renameAside(collection);
      await step.run(context);
      await context.flushAll();
    } catch (error) {
      // A report for whoever fixes the database, not a crash.
      if (error instanceof MigrationRefusal) throw error;
      throw new Error(`Migration ${step.name} failed: ${errorText(error)}`, { cause: error });
    }

    const outcome: MigrationOutcome = {
      name: step.name,
      durationMs: Date.now() - startedAt,
      stats: context.stats,
      rejects: context.rejects,
      rejectCount: context.rejectCount,
    };

    // A step that could not take a row is not recorded as applied unless the run
    // is allowed to leave those rows behind - otherwise the next run would skip
    // it, and a refusal that lasts one run is no refusal at all.
    if (!dryRun && (allowRejects || outcome.rejectCount === 0)) {
      const appliedAt = new Date();
      try {
        await this.db.collection(MIGRATIONS).updateOne(
          { name: step.name },
          {
            $set: { appliedAt, durationMs: outcome.durationMs, stats: outcome.stats, rejects: outcome.rejects, rejectCount: outcome.rejectCount },
            $setOnInsert: { id: derivedId('migration', step.name), createdAt: appliedAt, name: step.name },
          },
          { upsert: true },
        );
      } catch (error) {
        // Named like every other failure inside a step: without this the record
        // being unwritable surfaces as a bare driver error with nothing in it
        // saying which migration the run was on.
        throw new Error(`Migration ${step.name} ran but could not be recorded as applied: ${errorText(error)}`, { cause: error });
      }
    }

    return outcome;
  }

  private async appliedNames(): Promise<Set<string>> {
    const records = await this.db
      .collection(MIGRATIONS)
      .find({}, { projection: { name: 1 } })
      .toArray();
    return new Set(records.map(record => String(record.name)));
  }
}

const describe = (outcome: MigrationOutcome): string => {
  const counts = Object.entries(outcome.stats)
    .filter(([, value]) => value !== 0)
    .map(([key, value]) => `${key}=${value}`);
  return counts.length > 0 ? counts.join(', ') : 'nothing to do';
};
