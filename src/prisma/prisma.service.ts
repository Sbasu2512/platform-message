import { Injectable, OnModuleDestroy } from '@nestjs/common';

import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';

@Injectable()
//Instead of creating a separate Prisma client every time we need database access, we extend it into a NestJS injectable service.
// Disconnects Prisma cleanly when NestJS shuts down.
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  // Retrieves the database connection string from the environment.
  constructor(configService: ConfigService) {
    const connectionString = configService.getOrThrow<string>('DATABASE_URL');
    // Creates the PostgreSQL driver adapter.
    const adapter = new PrismaPg({
      connectionString,
    });

    super({ adapter });
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
