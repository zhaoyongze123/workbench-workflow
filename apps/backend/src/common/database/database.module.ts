import { Global, Inject, Module, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres, { type Sql } from 'postgres';
import * as schema from './schema.js';

export const DATABASE = Symbol('DATABASE');
const DATABASE_CLIENT = Symbol('DATABASE_CLIENT');
export type Database = PostgresJsDatabase<typeof schema>;

const DEFAULT_DATABASE_URL =
  'postgres://workflow:workflow@127.0.0.1:5432/workbench_workflow';

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

@Global()
@Module({
  providers: [
    {
      provide: DATABASE_CLIENT,
      inject: [ConfigService],
      useFactory: (config: ConfigService): Sql | null => {
        const connectionString =
          config.get<string>('DATABASE_URL') ?? DEFAULT_DATABASE_URL;
        const max = parsePositiveInt(
          config.get<string>('DATABASE_POOL_MAX'),
          20,
        );
        const idleTimeout = parsePositiveInt(
          config.get<string>('DATABASE_IDLE_TIMEOUT_SEC'),
          20,
        );
        const connectTimeout = parsePositiveInt(
          config.get<string>('DATABASE_CONNECT_TIMEOUT_SEC'),
          10,
        );
        try {
          return postgres(connectionString, {
            max,
            idle_timeout: idleTimeout,
            max_lifetime: 1800,
            connect_timeout: connectTimeout,
          });
        } catch {
          return null;
        }
      },
    },
    {
      provide: DATABASE,
      inject: [DATABASE_CLIENT],
      useFactory: (client: Sql | null): Database => {
        if (client) {
          return drizzle(client, { schema });
        }
        console.warn(
          '[AI Studio] PostgreSQL not connected — falling back to mock DB handle',
        );
        const noOp = {
          findMany: async () => [],
          findFirst: async () => null,
          findUnique: async () => null,
          create: async (d: { data?: unknown }) => d?.data ?? {},
          update: async (d: { data?: unknown }) => d?.data ?? {},
          delete: async () => ({}),
        };
        return new Proxy(
          {},
          {
            get: (_, prop) =>
              prop === 'query'
                ? new Proxy({}, { get: () => noOp })
                : async () => [],
          },
        ) as unknown as Database;
      },
    },
  ],
  exports: [DATABASE],
})
export class DatabaseModule implements OnModuleDestroy {
  constructor(
    @Inject(DATABASE_CLIENT) private readonly client: Sql | null,
  ) {}

  async onModuleDestroy(): Promise<void> {
    if (this.client) {
      await this.client.end({ timeout: 5 });
    }
  }
}
