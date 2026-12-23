// First, before anything slow to load: see the comment there.
// eslint-disable-next-line import/order
import { SIGNALS, exitNow } from './early-exit';

import { LOGGER_PROVIDER } from '@lido-nestjs/logger';
import { LoggerService, VersioningType } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';

import { ConfigService, bootstrapLogger } from 'common/config';

import { AppModule } from './app';

/** Added to the wait for the inspector, so the rest of the shutdown has time to finish. */
const SHUTDOWN_MARGIN_IN_SECONDS = 5;

async function bootstrap() {
  // An idle keep-alive socket left by a scrape otherwise holds close() open until Fastify's
  // keep-alive timeout, long after the shutdown has finished its own work.
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter({ trustProxy: true, forceCloseConnections: true }),
    { bufferLogs: true },
  );

  // config
  const configService: ConfigService = app.get(ConfigService);
  const appPort = configService.get('HTTP_PORT');

  // versions
  app.enableVersioning({ type: VersioningType.URI });

  // logger
  const logger: LoggerService = app.get(LOGGER_PROVIDER);
  app.useLogger(logger);

  // Before the handler below: app.close() waits for the init to end, and that can take minutes while
  // ClickHouse is away. Until then there is nothing to finish, and a signal exits at once.
  await app.init();

  // Not enableShutdownHooks: it exits by re-sending the signal, and PID 1 ignores that.
  // SecretsService and AppService stop the app by sending SIGTERM to it, so they end here too.
  const shutdownTimeout = configService.get('SHUTDOWN_TIMEOUT_IN_SECONDS') + SHUTDOWN_MARGIN_IN_SECONDS;
  let shuttingDown = false;
  const shutdown = async (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.log(`Shutting down: ${signal}`);

    const deadline = setTimeout(() => {
      logger.error(`Shutdown did not finish within ${shutdownTimeout}s, exiting anyway`);
      process.exit(1);
    }, shutdownTimeout * 1000);

    let exitCode = 0;
    try {
      await app.close();
    } catch (error) {
      logger.error(error);
      exitCode = 1;
    }
    clearTimeout(deadline);
    process.exit(exitCode);
  };

  for (const signal of SIGNALS) {
    process.off(signal, exitNow);
    process.on(signal, () => void shutdown(signal));
  }

  // app
  await app.listen(appPort, '0.0.0.0');
}
// A startup failure ends the process either way; caught, it ends with one line saying so instead of
// an unhandled rejection's stack trace.
bootstrap().catch((error) => {
  bootstrapLogger().error('Startup failed', error instanceof Error ? error.stack : String(error));
  process.exit(1);
});
