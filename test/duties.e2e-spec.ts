import * as process from 'process';

import { expect, jest } from '@jest/globals';
import { LoggerModule, nullTransport } from '@lido-nestjs/logger';
import { Test } from '@nestjs/testing';

import { ConfigModule } from 'common/config';
import { PrometheusModule } from 'common/prometheus/prometheus.module';
import { ClickhouseService } from 'storage';
import { SUMMARY_COLUMNS } from 'storage/clickhouse/clickhouse.rows';
import { RegistryModule, RegistryService } from 'validators-registry';

import { allSettled } from '../src/common/functions/allSettled';
import { ValStatus } from '../src/common/types/types';
import { DutyModule, DutyService } from '../src/duty';

const testSyncMember = {
  index: 285113,
  pubkey: '0x82750f01239832e15f0706f38cbbe35bed4cdfa4537391c14af00d8c2ae8dd695f1db09a1fbe81956ade016b245a2343',
  registry_index: 0,
  operator_index: 0,
  operator_name: 'test1',
  performance_summary: {
    epoch: Number(process.env['TEST_EPOCH_NUMBER']),
    ///
    val_id: 285113,
    val_pubkey: '0x82750f01239832e15f0706f38cbbe35bed4cdfa4537391c14af00d8c2ae8dd695f1db09a1fbe81956ade016b245a2343',
    val_nos_module_id: 1,
    val_nos_id: 0,
    val_nos_name: 'test1',
    val_slashed: false,
    val_status: ValStatus.ActiveOngoing,
    val_balance: '33085196809',
    val_stuck: false,
    ///
    is_sync: true,
    sync_percent: 78.125,
    ///
    att_happened: true,
    att_inc_delay: 1,
    att_valid_head: true,
    att_valid_target: true,
    att_valid_source: true,
    // rewards
    att_earned_reward: 14263,
    att_missed_reward: 0,
    att_penalty: 0,
    val_effective_balance: '32000000000',
    sync_earned_reward: 362525,
    sync_missed_reward: 101507,
    sync_penalty: 101507,
  },
};

const testProposerMember = {
  index: 389499,
  pubkey: '0x88cb7b40e37964130a2c3b1b2a0a37658ca53bd914881244b836257132132f734613f0450fe59528baa0a3e10bd37dd7',
  registry_index: 0,
  operator_index: 1,
  operator_name: 'test2',
  performance_summary: {
    epoch: Number(process.env['TEST_EPOCH_NUMBER']),
    ///
    val_id: 389499,
    val_pubkey: '0x88cb7b40e37964130a2c3b1b2a0a37658ca53bd914881244b836257132132f734613f0450fe59528baa0a3e10bd37dd7',
    val_nos_module_id: 1,
    val_nos_id: 1,
    val_nos_name: 'test2',
    val_slashed: false,
    val_status: ValStatus.ActiveOngoing,
    val_balance: '32521190450',
    val_stuck: false,
    ///
    is_proposer: true,
    block_to_propose: 4895297,
    block_proposed: true,
    block_payload_applied: true,
    ///
    att_happened: true,
    att_inc_delay: 1,
    att_valid_head: false,
    att_valid_target: true,
    att_valid_source: true,
    // rewards
    att_earned_reward: 10673,
    att_missed_reward: 3590,
    att_penalty: 0,
    val_effective_balance: '32000000000',
    propose_earned_reward: '29021765',
    propose_missed_reward: '0',
    propose_penalty: '0',
  },
};

const testValidators = [testSyncMember, testProposerMember];

describe('Duties', () => {
  jest.setTimeout(360 * 1000);

  let dutyService: DutyService;
  let validatorsRegistryService: RegistryService;
  let clickhouseService: ClickhouseService;

  let epochNumber, stateSlot;
  let summaryToSave = [];
  const inserted: Record<string, string> = {};

  process.env['DB_HOST'] = 'http://localhost'; // stub to avoid lib validator
  const keysMap = new Map();
  const updateKeysRegistryMock = jest.fn<() => any>().mockImplementation(async () => {
    testValidators.forEach((v) =>
      keysMap.set(v.pubkey, {
        index: v.registry_index,
        moduleIndex: 1,
        operatorIndex: v.operator_index,
        operatorName: v.operator_name,
        key: v.pubkey,
      }),
    );
  });
  const getOperatorKeyMock = jest.fn<(key: string) => any>().mockImplementation((key: string) => {
    return keysMap.get(key);
  });
  jest.spyOn(ClickhouseService.prototype, 'writeSummary');

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        LoggerModule.forRoot({
          transports: [nullTransport()],
        }),
        ConfigModule,
        PrometheusModule,
        DutyModule,
        RegistryModule,
      ],
    }).compile();

    dutyService = moduleRef.get(DutyService);
    validatorsRegistryService = moduleRef.get(RegistryService);
    clickhouseService = moduleRef.get(ClickhouseService);
    validatorsRegistryService.updateKeysRegistry = updateKeysRegistryMock;
    validatorsRegistryService.getOperatorKey = getOperatorKeyMock;
    // Stub writing to db. insert resolves and reads the request body to the end, as the client does: the body is
    // a stream now, and a stub that neither returns a promise nor drains it would stall a write of any size.
    Object.defineProperty(clickhouseService, 'db', {
      value: {
        insert: async ({ table, values }) => {
          const name = String(table).split(' ')[0];
          let body = '';
          for await (const chunk of values) body += chunk;
          inserted[name] = (inserted[name] ?? '') + body;
        },
        query: () => {
          return {
            json: () => [],
          };
        },
      },
    });

    stateSlot = Number(process.env['TEST_STATE_SLOT']);
    epochNumber = Number(process.env['TEST_EPOCH_NUMBER']);

    await allSettled([dutyService['prefetch'](epochNumber), dutyService['checkAll'](epochNumber, stateSlot)]);
    summaryToSave = [...dutyService['summary'].epoch(epochNumber).values()].map((v) => {
      return {
        ...v,
        val_balance: v.val_balance.toString(),
        val_effective_balance: v.val_effective_balance.toString(),
        propose_earned_reward: v.propose_earned_reward?.toString(),
        propose_missed_reward: v.propose_missed_reward?.toString(),
        propose_penalty: v.propose_penalty?.toString(),
        sync_meta: undefined,
      };
    });
    await dutyService['writeSummary'](epochNumber);
  });

  describe('should be processes validators info', () => {
    it('saving to summary table should be performed only once', () => {
      expect(clickhouseService.writeSummary).toBeCalledTimes(1);
    });

    it('summary content to save should contains right tested sync validator performance info', () => {
      const toSaveTestedSync = summaryToSave.find((v) => v.val_id == testSyncMember.index && v.val_pubkey == testSyncMember.pubkey);
      expect(toSaveTestedSync).toBeDefined();
      expect(toSaveTestedSync).toEqual(testSyncMember.performance_summary);
    });

    it('summary content to save should contains right tested proposer validator performance info', () => {
      const toSaveTestedProposer = summaryToSave.find(
        (v) => v.val_id == testProposerMember.index && v.val_pubkey == testProposerMember.pubkey,
      );
      expect(toSaveTestedProposer).toBeDefined();
      expect(toSaveTestedProposer).toEqual(testProposerMember.performance_summary);
    });

    it('rows written to the summary table should carry the tested validators performance info', () => {
      const rows = inserted['validators_summary'].split('\n').filter(Boolean);
      expect(rows).toHaveLength(summaryToSave.length);
      // TabSeparated carries no field names, so the value of a column is only right if it sits in the right place.
      const columns = SUMMARY_COLUMNS as readonly string[];
      const tsv = (value: unknown) => (value == null ? '\\N' : typeof value === 'boolean' ? (value ? '1' : '0') : String(value));
      for (const member of testValidators) {
        const fields = rows.map((row) => row.split('\t')).find((row) => row[columns.indexOf('val_id')] == String(member.index));
        expect(fields).toHaveLength(columns.length);
        for (const [column, value] of Object.entries(member.performance_summary)) {
          if (!columns.includes(column)) continue; // val_pubkey is written to validators_index, not here
          expect([column, fields[columns.indexOf(column)]]).toEqual([column, tsv(value)]);
        }
      }
    });
  });
});
