import { LOGGER_PROVIDER } from '@lido-nestjs/logger';
import { BeforeApplicationShutdown, Inject, Injectable, LoggerService, OnModuleDestroy, OnModuleInit } from '@nestjs/common';

import { CriticalAlertsService } from 'common/alertmanager';
import { ConfigService, WorkingMode } from 'common/config';
import { BlockHeaderResponse, ConsensusProviderService } from 'common/consensus-provider';
import { BlockCacheService } from 'common/consensus-provider/block-cache';
import { sleep } from 'common/functions/sleep';
import { PrometheusService, TrackTask } from 'common/prometheus';
import { Slot } from 'common/types/types';
import { DutyMetrics, DutyService } from 'duty';
import { ClickhouseService } from 'storage';
import { EpochProcessingState } from 'storage/clickhouse';
import { RegistryService } from 'validators-registry';

@Injectable()
export class InspectorService implements OnModuleInit, OnModuleDestroy, BeforeApplicationShutdown {
  /** Set on shutdown; the loop returns instead of starting another epoch. */
  private stopping = false;
  /** The running loop, so shutdown has something to wait for. */
  private loop: Promise<void> | null = null;
  /** The CL version is logged once, on the first cycle that reaches it. */
  private reportedVersion = false;
  private appliedSummaryTtl = false;

  public constructor(
    @Inject(LOGGER_PROVIDER) protected readonly logger: LoggerService,
    protected readonly config: ConfigService,
    protected readonly clClient: ConsensusProviderService,
    protected readonly storage: ClickhouseService,
    protected readonly prometheus: PrometheusService,
    protected readonly criticalAlerts: CriticalAlertsService,
    protected readonly blockCacheService: BlockCacheService,
    protected readonly registryService: RegistryService,

    protected readonly dutyService: DutyService,
    protected readonly dutyMetrics: DutyMetrics,
  ) {}

  public async onModuleInit(): Promise<void> {
    this.logger.log(`Starting epoch [${this.config.get('START_EPOCH')}]`);
    const latestProcessedEpoch = await this.storage.getLastProcessedEpoch();
    this.prometheus.epochTime = await this.clClient.getSlotTime(latestProcessedEpoch.epoch * 32);
    this.prometheus.epochNumber.set(Number(latestProcessedEpoch.epoch));
  }

  public onModuleDestroy(): void {
    // The first hook Nest runs on a signal, which leaves the rest of the shutdown sequence for the
    // loop to notice the flag in.
    this.stopping = true;
    this.logger.log('Stopping the inspector loop on shutdown');
  }

  /**
   * Wait for the epoch in flight, bounded by SHUTDOWN_TIMEOUT_IN_SECONDS.
   *
   * The process exits as soon as app.close() returns, so this is where the exit is delayed. The
   * handler in main.ts gives the whole shutdown a few seconds more than this wait. The bound is lower
   * than an epoch takes: what the wait buys is that no new epoch starts and a write already running
   * finishes, and a cut one is redone on the next start.
   */
  public async beforeApplicationShutdown(): Promise<void> {
    if (!this.loop) return;

    const seconds = this.config.get('SHUTDOWN_TIMEOUT_IN_SECONDS');
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), seconds * 1000);
    });

    const stopped = await Promise.race([this.loop.then(() => true), deadline]);
    if (timer) clearTimeout(timer);

    if (stopped) {
      this.logger.log('Inspector loop stopped');
    } else {
      this.logger.warn(`Inspector loop did not stop within ${seconds}s, exiting anyway`);
    }
  }

  public startLoop(): Promise<void> {
    this.loop = this.runLoop();
    return this.loop;
  }

  protected async runLoop(): Promise<void> {
    while (!this.stopping) {
      try {
        if (!this.reportedVersion) {
          // Read once, but inside the loop, so a failure is retried like any other cycle error.
          this.logger.log(`Beacon chain API info [${await this.clClient.getVersion()}]`);
          this.reportedVersion = true;
        }
        if (!this.appliedSummaryTtl) {
          // Here and not with the migrations: the TTL needs the genesis time from the CL client.
          await this.storage.applySummaryTtl(await this.clClient.getGenesisTime());
          this.appliedSummaryTtl = true;
        }
        const toProcess = await this.getEpochDataToProcess();
        if (toProcess) {
          if (this.config.get('WORKING_MODE') == WorkingMode.Head) {
            this.logger.warn(`Working in HEAD mode. This can cause calculation errors and inaccurate data!`);
          }
          const { epoch, slot, is_stored, is_calculated } = toProcess;
          let possibleHighRewardValidators = [];
          if (!is_stored) {
            possibleHighRewardValidators = await this.dutyService.checkAndWrite({ epoch: epoch, stateSlot: slot });
          }
          if (!is_calculated) {
            if (!this.registryService.isFilled()) {
              const slotTime = await this.clClient.getSlotTime(epoch * this.config.get('FETCH_INTERVAL_SLOTS'));
              await this.registryService.updateKeysRegistry(slotTime);
            }
            await this.dutyMetrics.calculate(epoch, possibleHighRewardValidators);
          }
          await this.criticalAlerts.send(epoch);
        }
      } catch (e) {
        this.logger.error(`Error while processing and writing epoch`);
        this.logger.error(e as any);
        // Remove the cache because there may be an error due to bad node responses
        this.blockCacheService.clear();
        // We should make a gap before running new circle. This will avoid requests and logs spam
        await sleep(this.config.get('CHAIN_SLOT_TIME_SECONDS') * 1000);
      }

      if (this.config.get('DRY_RUN')) {
        await sleep(1000 * 3600 * 24); // wake up every 24 hours
        this.logger.log('DRY RUN enabled, waiting 24 hours for the next loop cycle');
      }
    }
  }

  protected async getEpochDataToProcess(): Promise<EpochProcessingState & { slot: Slot }> {
    const chosen = await this.chooseEpochToProcess();
    const latestSlotHeaderResponse = <BlockHeaderResponse>await this.clClient.getLatestSlotHeader(chosen.epoch);
    const latestBeaconSlot = Number(latestSlotHeaderResponse.header.message.slot);
    this.logger.debug(
      `getEpochDataToProcess: latest slot [${latestBeaconSlot}], chosen epoch [${chosen.epoch}], chosen slot [${chosen.slot}]`,
    );

    let latestEpoch = Math.trunc(latestBeaconSlot / this.config.get('FETCH_INTERVAL_SLOTS'));
    if (latestEpoch * this.config.get('FETCH_INTERVAL_SLOTS') === latestBeaconSlot) {
      // if it's the first slot of epoch, it makes checkpoint for previous epoch
      latestEpoch -= 1;
    }

    if (chosen.slot > latestBeaconSlot) {
      // new latest slot hasn't happened, from which parent we can get information about needed state
      // just wait `CHAIN_SLOT_TIME_SECONDS` until new slot happens
      const sleepTime = this.config.get('CHAIN_SLOT_TIME_SECONDS');
      this.logger.log(`Latest epoch [${latestEpoch}]. Waiting [${sleepTime}] seconds for the end of epoch [${chosen.epoch}]`);

      return new Promise((resolve) => {
        setTimeout(() => resolve(undefined), sleepTime * 1000);
      });
    }

    // new epoch has happened, from which parent we can get information about needed state
    const existingHeaderResponse = await this.clClient.getSlotHeaderOrPreviousIfMissedByParentRootHash(chosen.slot);
    const existingHeaderSlot = Number(existingHeaderResponse.header.message.slot);

    this.logger.log(`Latest epoch [${latestEpoch}]. Next epoch to process [${chosen.epoch}]`);
    if (chosen.slot === existingHeaderSlot) {
      this.logger.log(
        `Epoch [${chosen.epoch}] is chosen to process with state slot [${chosen.slot}] with root [${existingHeaderResponse.header.message.state_root}]`,
      );
    } else {
      const diff = existingHeaderSlot - chosen.slot;
      const message = `Epoch [${chosen.epoch}] is chosen to process with state slot [${existingHeaderSlot}] with root [${existingHeaderResponse.header.message.state_root}] instead of slot [${chosen.slot}]. Difference [${diff}] slots.`;

      if (Math.abs(diff) <= 32) {
        this.logger.log(message);
      } else {
        this.logger.warn(message + ' High distance between chosen and used slots.');
      }
    }

    return {
      ...chosen,
      slot: existingHeaderSlot,
    };
  }

  @TrackTask('choose-epoch-to-process')
  protected async chooseEpochToProcess(): Promise<EpochProcessingState & { slot: Slot }> {
    const step = this.config.get('FETCH_INTERVAL_SLOTS');
    let next: EpochProcessingState = { epoch: this.config.get('START_EPOCH'), is_stored: false, is_calculated: false };

    let lastProcessed = await this.storage.getLastProcessedEpoch();
    const last = await this.storage.getLastEpoch();
    if (last.epoch === 0) {
      // if it's first time, we should get max stored in summary table
      const max = await this.storage.getMaxEpoch();
      lastProcessed = { epoch: max.max, is_stored: true, is_calculated: true };
    }

    this.logger.log(`Last processed epoch [${lastProcessed.epoch}]`);
    if ((last.is_stored && !last.is_calculated) || (!last.is_stored && last.is_calculated)) {
      this.logger.debug(JSON.stringify(last));
      this.logger.warn(`Epoch [${last.epoch}] processing was not completed correctly. Trying to complete`);
      next = last;
    }

    if (lastProcessed.epoch >= next.epoch) {
      next.epoch = lastProcessed.epoch + 1;
    }

    this.logger.log(`Next epoch to process [${next.epoch}]`);
    return { ...next, slot: next.epoch * step + (step - 1) };
  }
}
