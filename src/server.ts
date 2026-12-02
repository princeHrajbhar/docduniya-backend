import 'dotenv/config';
import mongoose from 'mongoose';
import app from './app.js';
import { connectDB } from './config/db.js';
import { logger } from './config/Logger.js';
import { closeEmailProvider, verifyEmailProvider } from './email/email.factory.js';
import {
  startRatingReconciliation,
  stopRatingReconciliation,
} from './modules/doctor/doctor-review/doctorReview.scheduler.js';
import {
  startAppointmentHoldSweeper,
  stopAppointmentHoldSweeper,
} from './modules/doctor/appointment/appointment.scheduler.js';
import {
  startMembershipExpirySweeper,
  stopMembershipExpirySweeper,
} from './modules/doctor/doctor-organization/organizationMembership.scheduler.js';

const PORT = Number(process.env.PORT || 5000);

async function start(): Promise<void> {
  await connectDB();
  if (process.env.VERIFY_SMTP_ON_START?.trim().toLowerCase() === 'true') {
    try {
      await verifyEmailProvider();
    } catch (error) {
      const emailRequired = process.env.EMAIL_REQUIRED_ON_START?.trim().toLowerCase() === 'true';
      logger.error(
        { error, emailRequired },
        emailRequired
          ? 'Email provider verification failed'
          : 'Email provider verification failed; API will continue in degraded email mode',
      );
      if (emailRequired) throw error;
    }
  }

  const server = app.listen(PORT, () => {
    logger.info({ port: PORT }, 'API server started');
  });

  startRatingReconciliation();
  startAppointmentHoldSweeper();
  startMembershipExpirySweeper();

  // Bound idle/header exposure while still allowing large video uploads.
  server.maxHeadersCount = 100;
  server.headersTimeout = 15_000;
  server.keepAliveTimeout = 5_000;
  server.requestTimeout = 15 * 60 * 1000;

  let stopping = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (stopping) return;
    stopping = true;
    logger.info({ signal }, 'Stopping API server');
    stopRatingReconciliation();
    stopAppointmentHoldSweeper();
    stopMembershipExpirySweeper();

    server.close(async () => {
      closeEmailProvider();
      await Promise.allSettled([mongoose.connection.close()]);
      process.exit(0);
    });

    setTimeout(() => process.exit(1), 15_000).unref();
  };

  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  process.once('SIGINT', () => void shutdown('SIGINT'));
}

start().catch((error) => {
  logger.fatal({ error }, 'Failed to start API server');
  process.exit(1);
});
