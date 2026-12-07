import { Global, Inject, Logger, Module, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import pg from 'pg';

export const PG_POOL = Symbol('PG_POOL');

@Global()
@Module({
  providers: [
    {
      provide: PG_POOL,
      inject: [ConfigService],
      useFactory: (config: ConfigService): pg.Pool => {
        const pool = new pg.Pool({
          connectionString: config.getOrThrow<string>('DATABASE_URL'),
          max: 20,
          // a starved pool must fail a request, not hang every request (BUG-0), so there is always an answer
          connectionTimeoutMillis: 10_000,
        });
        // Postgres closing an IDLE connection (a restart, a failover, the host recycling it) emits 'error' on the pool.
        // Without a listener Node treats it as uncaught and the whole API dies; the pool drops that client and opens a
        // new one on the next query, so logging is all that is needed.
        const log = new Logger('Db');
        pool.on('error', (err) => log.warn(`idle database connection dropped: ${err.message}`));
        return pool;
      },
    },
  ],
  exports: [PG_POOL],
})
export class DbModule implements OnApplicationShutdown {
  constructor(@Inject(PG_POOL) private readonly pool: pg.Pool) {}

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}
