import { ValidatorDutySummary } from 'duty/summary';

/**
 * Rows for the two tables an epoch writes per validator, serialized as TabSeparated.
 *
 * TabSeparated carries no field names, so the column list travels with the query and the order here must match it
 * one to one. In exchange a row costs about a third of what the same row costs as JSONEachRow, where all 31 column
 * names are repeated 2.4M times per epoch.
 *
 * Nullable columns take `\N` for a missing value. The columns that are not Nullable take the default the table
 * declares, which is what ClickHouse already stores today for a key omitted from a JSONEachRow row.
 */

/** Columns of `validators_summary`, in the order `summaryRow` writes them. */
export const SUMMARY_COLUMNS = [
  'epoch',
  'val_id',
  'val_nos_module_id',
  'val_nos_id',
  'val_nos_name',
  'val_slashed',
  'val_status',
  'val_balance',
  'val_balance_withdrawn',
  'val_stuck',
  'val_effective_balance',
  'is_proposer',
  'block_to_propose',
  'propose_earned_reward',
  'propose_missed_reward',
  'propose_penalty',
  'block_proposed',
  'block_payload_applied',
  'is_sync',
  'sync_percent',
  'sync_earned_reward',
  'sync_missed_reward',
  'sync_penalty',
  'att_happened',
  'att_inc_delay',
  'att_valid_head',
  'att_valid_target',
  'att_valid_source',
  'att_earned_reward',
  'att_missed_reward',
  'att_penalty',
] as const;

/** Columns of `validators_index`, in the order `indexRow` writes them. */
export const INDEX_COLUMNS = ['val_id', 'val_pubkey'] as const;

const NULL = '\\N';

const SPECIAL = /[\\\t\n\r]/;

/** Only a backslash and the three whitespace characters that end a field or a row carry meaning in TabSeparated. */
export function tsvEscape(value: string): string {
  if (!SPECIAL.test(value)) return value;
  return value.replace(/\\/g, '\\\\').replace(/\t/g, '\\t').replace(/\n/g, '\\n').replace(/\r/g, '\\r');
}

/** Nullable numeric column. */
const num = (value?: number | bigint): string | number | bigint => (value == null ? NULL : value);

/** Nullable(UInt8) column holding a flag. */
const flag = (value?: boolean): string => (value == null ? NULL : value ? '1' : '0');

/** Nullable(Float32) column. JSON.stringify turns a non-finite number into `null`, so `\N` keeps that behaviour. */
const float = (value?: number): string | number => (value == null || !Number.isFinite(value) ? NULL : value);

/** Nullable(String) column. */
const str = (value?: string): string => (value == null ? NULL : tsvEscape(value));

/**
 * A `validators_summary` row.
 *
 * `val_balance` is set for every validator by the state duty; were it ever missing the insert would fail, which is
 * what the previous JSONEachRow path did as well.
 */
export function summaryRow(v: ValidatorDutySummary): string {
  return (
    `${v.epoch}\t${v.val_id}\t${v.val_nos_module_id ?? 1}\t${num(v.val_nos_id)}\t${str(v.val_nos_name)}\t` +
    `${v.val_slashed ? 1 : 0}\t${v.val_status == null ? '' : tsvEscape(v.val_status)}\t${v.val_balance}\t` +
    `${num(v.val_balance_withdrawn)}\t${v.val_stuck ? 1 : 0}\t${num(v.val_effective_balance)}\t` +
    `${v.is_proposer ? 1 : 0}\t${num(v.block_to_propose)}\t${num(v.propose_earned_reward)}\t` +
    `${num(v.propose_missed_reward)}\t${num(v.propose_penalty)}\t${flag(v.block_proposed)}\t` +
    `${flag(v.block_payload_applied)}\t${v.is_sync ? 1 : 0}\t${float(v.sync_percent)}\t` +
    `${num(v.sync_earned_reward)}\t${num(v.sync_missed_reward)}\t${num(v.sync_penalty)}\t` +
    `${flag(v.att_happened)}\t${num(v.att_inc_delay)}\t${flag(v.att_valid_head)}\t${flag(v.att_valid_target)}\t` +
    `${flag(v.att_valid_source)}\t${num(v.att_earned_reward)}\t${num(v.att_missed_reward)}\t${num(v.att_penalty)}\n`
  );
}

/** A `validators_index` row. */
export function indexRow(v: ValidatorDutySummary): string {
  return `${v.val_id}\t${tsvEscape(v.val_pubkey ?? '')}\n`;
}
