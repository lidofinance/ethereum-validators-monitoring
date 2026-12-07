import { ValStatus } from 'common/types/types';
import { ValidatorDutySummary } from 'duty/summary';

import { INDEX_COLUMNS, SUMMARY_COLUMNS, indexRow, summaryRow, tsvEscape } from './clickhouse.rows';
import migration_000000_summary from './migrations/migration_000000_summary';
import migration_000002_rewards from './migrations/migration_000002_rewards';
import migration_000005_withdrawals from './migrations/migration_000005_withdrawals';
import migration_000006_stuck_validators from './migrations/migration_000006_stuck_validators';
import migration_000007_module_id from './migrations/migration_000007_module_id';
import migration_000010_block_payload from './migrations/migration_000010_block_payload';

/** A row read back as the column list names it. */
const fields = (row: string, columns: readonly string[]): Record<string, string> => {
  expect(row.endsWith('\n')).toBe(true);
  const values = row.slice(0, -1).split('\t');
  expect(values).toHaveLength(columns.length);
  return Object.fromEntries(columns.map((column, i) => [column, values[i]]));
};

describe('summaryRow', () => {
  it('puts every field under the column the query names', () => {
    const validator: ValidatorDutySummary = {
      epoch: 400000,
      val_id: 1234567,
      val_pubkey: '0xabc',
      val_nos_module_id: 2,
      val_nos_id: 41,
      val_nos_name: 'Operator One',
      val_slashed: true,
      val_status: ValStatus.ActiveOngoing,
      val_balance: 32000000001n,
      val_balance_withdrawn: 17n,
      val_stuck: true,
      val_effective_balance: 32000000000n,
      is_proposer: true,
      block_to_propose: 12800001,
      propose_earned_reward: 42000001n,
      propose_missed_reward: 42000002n,
      propose_penalty: 42000003n,
      block_proposed: true,
      block_payload_applied: false,
      is_sync: true,
      sync_percent: 98.5,
      sync_earned_reward: 1201,
      sync_missed_reward: 1202,
      sync_penalty: 1203,
      att_happened: true,
      att_inc_delay: 3,
      att_valid_head: false,
      att_valid_target: true,
      att_valid_source: false,
      att_earned_reward: 14001,
      att_missed_reward: 14002,
      att_penalty: 14003,
    } as ValidatorDutySummary;

    expect(fields(summaryRow(validator), SUMMARY_COLUMNS)).toEqual({
      epoch: '400000',
      val_id: '1234567',
      val_nos_module_id: '2',
      val_nos_id: '41',
      val_nos_name: 'Operator One',
      val_slashed: '1',
      val_status: ValStatus.ActiveOngoing,
      val_balance: '32000000001',
      val_balance_withdrawn: '17',
      val_stuck: '1',
      val_effective_balance: '32000000000',
      is_proposer: '1',
      block_to_propose: '12800001',
      propose_earned_reward: '42000001',
      propose_missed_reward: '42000002',
      propose_penalty: '42000003',
      block_proposed: '1',
      block_payload_applied: '0',
      is_sync: '1',
      sync_percent: '98.5',
      sync_earned_reward: '1201',
      sync_missed_reward: '1202',
      sync_penalty: '1203',
      att_happened: '1',
      att_inc_delay: '3',
      att_valid_head: '0',
      att_valid_target: '1',
      att_valid_source: '0',
      att_earned_reward: '14001',
      att_missed_reward: '14002',
      att_penalty: '14003',
    });
  });

  it('writes the table default for a column that is not Nullable and \\N for one that is', () => {
    // What a validator with no duty beyond the state looks like
    const validator = {
      epoch: 400000,
      val_id: 7,
      val_status: ValStatus.WithdrawalDone,
      val_balance: 0n,
    } as ValidatorDutySummary;

    const row = fields(summaryRow(validator), SUMMARY_COLUMNS);
    // Defaults the table declares, the same values a JSONEachRow row without these keys used to store
    expect(row.val_nos_module_id).toBe('1');
    expect(row.val_slashed).toBe('0');
    expect(row.val_stuck).toBe('0');
    expect(row.is_proposer).toBe('0');
    expect(row.is_sync).toBe('0');
    // Nullable columns
    expect(row.val_nos_id).toBe('\\N');
    expect(row.val_nos_name).toBe('\\N');
    expect(row.val_effective_balance).toBe('\\N');
    expect(row.att_happened).toBe('\\N');
    expect(row.sync_percent).toBe('\\N');
    expect(row.propose_penalty).toBe('\\N');
  });

  it('escapes an operator name that would otherwise end the field or the row', () => {
    const validator = {
      epoch: 1,
      val_id: 2,
      val_balance: 0n,
      val_status: ValStatus.ActiveOngoing,
      val_nos_name: 'a\tb\nc\\d\re',
    } as ValidatorDutySummary;

    const row = fields(summaryRow(validator), SUMMARY_COLUMNS);
    expect(row.val_nos_name).toBe('a\\tb\\nc\\\\d\\re');
    expect(row.att_penalty).toBe('\\N'); // the row still has the right number of fields
  });

  it('stores a non-finite sync percent as NULL, as JSON.stringify did', () => {
    const validator = {
      epoch: 1,
      val_id: 2,
      val_balance: 0n,
      val_status: ValStatus.ActiveOngoing,
      sync_percent: NaN,
    } as ValidatorDutySummary;
    expect(fields(summaryRow(validator), SUMMARY_COLUMNS).sync_percent).toBe('\\N');
  });

  it('never leaves a summary field out of the column list', () => {
    // The columns every migration leaves on the table, so a migration that adds one fails here until it is written
    const sql = [
      migration_000000_summary('ReplacingMergeTree()'),
      migration_000002_rewards,
      migration_000005_withdrawals,
      migration_000006_stuck_validators,
      migration_000007_module_id,
      migration_000010_block_payload,
    ].join('\n');
    const created = [...sql.matchAll(/^\s*"(\w+)"\s+\w/gm)].map((m) => m[1]);
    const added = [...sql.matchAll(/ADD COLUMN IF NOT EXISTS (\w+)/g)].map((m) => m[1]);

    expect([...created, ...added].sort()).toEqual([...SUMMARY_COLUMNS].sort());
  });
});

describe('indexRow', () => {
  it('writes the index and its pubkey', () => {
    const row = fields(indexRow({ val_id: 9, val_pubkey: '0xdead' } as ValidatorDutySummary), INDEX_COLUMNS);
    expect(row).toEqual({ val_id: '9', val_pubkey: '0xdead' });
  });
});

describe('tsvEscape', () => {
  it('leaves a value that needs nothing alone', () => {
    const value = 'Lido Node Operator';
    expect(tsvEscape(value)).toBe(value);
  });

  it('escapes the backslash before the characters it introduces', () => {
    expect(tsvEscape('\\t')).toBe('\\\\t');
  });
});
