import migration_000000_summary from './migration_000000_summary';
import migration_000001_indexes from './migration_000001_indexes';
import migration_000002_rewards from './migration_000002_rewards';
import migration_000003_epoch_meta from './migration_000003_epoch_meta';
import migration_000004_epoch_processing from './migration_000004_epoch_processing';
import migration_000005_withdrawals from './migration_000005_withdrawals';
import migration_000006_stuck_validators from './migration_000006_stuck_validators';
import migration_000007_module_id from './migration_000007_module_id';
import migration_000008_last_not_missed_slot from './migration_000008_last_not_missed_slot';
import migration_000009_pending_consolidations from './migration_000009_pending_consolidations';
import migration_000010_block_payload from './migration_000010_block_payload';

/** Plain SQL, or SQL that still needs the table engine the config picked. */
export type Migration = string | ((engine: string) => string);

/**
 * Every migration, in the order they run: string keys are iterated in the order they are written, and they carry
 * the name each migration is reported under. A new migration belongs here and nowhere else — the service runs
 * this list and the tests read it, so there is no second list for one to be missing from.
 */
export const MIGRATIONS: Readonly<Record<string, Migration>> = {
  migration_000000_summary,
  migration_000001_indexes,
  migration_000002_rewards,
  migration_000003_epoch_meta,
  migration_000004_epoch_processing,
  migration_000005_withdrawals,
  migration_000006_stuck_validators,
  migration_000007_module_id,
  migration_000008_last_not_missed_slot,
  migration_000009_pending_consolidations,
  migration_000010_block_payload,
};

/** The migrations as the server gets them, in the order they run. */
export const migrationsSql = (engine: string): string[] =>
  Object.values(MIGRATIONS).map((migration) => (typeof migration === 'function' ? migration(engine) : migration));
