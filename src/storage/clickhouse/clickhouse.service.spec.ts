import { Readable } from 'stream';

import { ValStatus } from 'common/types/types';

import { INDEX_COLUMNS, SUMMARY_COLUMNS } from './clickhouse.rows';
import { ClickhouseService } from './clickhouse.service';

type Rows = Record<string, string[]>;

const validator = (val_id: number) => ({
  epoch: 1,
  val_id,
  val_pubkey: `0x${val_id}`,
  val_status: ValStatus.ActiveOngoing,
  val_balance: 32n,
  val_effective_balance: 32n,
});

const makeService = (stored: { rows: number; max: number }, failOn?: string) => {
  const inserted: Rows = {};
  const columns: Record<string, string> = {};
  const db = {
    query: jest.fn(async () => ({ json: async () => [{ rows: String(stored.rows), max: String(stored.max) }] })),
    insert: jest.fn(async ({ table, values, format }: { table: string; values: Readable; format: string }) => {
      expect(format).toBe('TabSeparated');
      const [, name, columnList] = table.match(/^(\w+) \((.+)\)$/) ?? [];
      columns[name] = columnList;
      let body = '';
      for await (const chunk of values) body += chunk;
      if (name === failOn) throw new Error(`insert into ${name} failed`);
      inserted[name] = (inserted[name] ?? []).concat(body.split('\n').filter(Boolean));
    }),
  };
  const service = Object.assign(Object.create(ClickhouseService.prototype), {
    db,
    retry: (fn: () => Promise<any>) => fn(),
    logger: { debug: jest.fn(), error: jest.fn() },
    prometheus: { taskDuration: { startTimer: () => () => 0 }, taskCount: { inc: jest.fn() } },
  }) as ClickhouseService;
  return { service, db, inserted, columns };
};

/** The val_id of every row, read out of the field the table's column list puts it in. */
const ids = (rows: string[] = [], columns: readonly string[] = INDEX_COLUMNS) =>
  rows.map((row) => Number(row.split('\t')[columns.indexOf('val_id')]));

describe('ClickhouseService.writeSummary', () => {
  it('writes every index into an empty table, then only the new ones', async () => {
    const { service, db, inserted } = makeService({ rows: 0, max: 0 });

    await service.writeSummary([0, 1, 2].map(validator).values());
    expect(ids(inserted.validators_index)).toEqual([0, 1, 2]);

    await service.writeSummary([0, 1, 2, 3].map(validator).values());
    expect(ids(inserted.validators_index)).toEqual([0, 1, 2, 3]);
    // The stored maximum is read once, not per epoch
    expect(db.query).toHaveBeenCalledTimes(1);
  });

  it('skips indexes the table already holds but writes the whole summary', async () => {
    const { service, inserted } = makeService({ rows: 3, max: 2 });

    await service.writeSummary([0, 1, 2, 3, 4].map(validator).values());

    expect(ids(inserted.validators_index)).toEqual([3, 4]);
    expect(inserted.validators_index[0]).toBe('3\t0x3');
    expect(ids(inserted.validators_summary, SUMMARY_COLUMNS)).toEqual([0, 1, 2, 3, 4]);
  });

  it('names the columns of both tables, since TabSeparated carries no field names', async () => {
    const { service, columns } = makeService({ rows: 0, max: 0 });

    await service.writeSummary([0].map(validator).values());

    expect(columns.validators_summary).toBe(SUMMARY_COLUMNS.join(', '));
    expect(columns.validators_index).toBe(INDEX_COLUMNS.join(', '));
  });

  it('writes a summary row for every validator, with as many fields as there are columns', async () => {
    const { service, inserted } = makeService({ rows: 5, max: 4 });

    await service.writeSummary([0, 1, 2].map(validator).values());

    expect(inserted.validators_summary).toHaveLength(3);
    for (const row of inserted.validators_summary) expect(row.split('\t')).toHaveLength(SUMMARY_COLUMNS.length);
  });

  it('writes the same indexes again after a failed epoch', async () => {
    const { service, db, inserted } = makeService({ rows: 1, max: 0 }, 'validators_index');

    await expect(service.writeSummary([0, 1, 2].map(validator).values())).rejects.toThrow();

    db.insert.mockImplementation(async ({ table, values }: { table: string; values: Readable }) => {
      const [, name] = table.match(/^(\w+) \(/) ?? [];
      let body = '';
      for await (const chunk of values) body += chunk;
      inserted[name] = (inserted[name] ?? []).concat(body.split('\n').filter(Boolean));
    });
    await service.writeSummary([0, 1, 2].map(validator).values());

    expect(ids(inserted.validators_index)).toEqual([1, 2]);
  });

  it('stops the write when an insert fails before the rows are through', async () => {
    const { service, db } = makeService({ rows: 0, max: 0 });
    db.insert.mockImplementation(async ({ table }: { table: string }) => {
      if (table.startsWith('validators_summary')) throw new Error('summary insert failed');
      await new Promise(() => undefined); // the other request never finishes on its own
    });

    const many = Array.from({ length: 5000 }, (_, i) => validator(i));
    await expect(service.writeSummary(many.values())).rejects.toThrow('summary insert failed');
  });
});
