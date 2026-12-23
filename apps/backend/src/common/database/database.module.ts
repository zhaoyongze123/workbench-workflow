import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema.js';

export const DATABASE = Symbol('DATABASE');
export type Database = PostgresJsDatabase<typeof schema>;

const DEFAULT_DATABASE_URL =
  'postgres://workflow:workflow@127.0.0.1:5432/workbench_workflow';

@Global()
@Module({
  providers: [
    {
      provide: DATABASE,
      inject: [ConfigService],
      useFactory: (config: ConfigService): Database => {
        const connectionString =
          config.get<string>('DATABASE_URL') ?? DEFAULT_DATABASE_URL;
        const client = postgres(connectionString, { max: 10 });
        return drizzle(client, { schema });
      },
    },
  ],
  exports: [DATABASE],
})
export class DatabaseModule {}
