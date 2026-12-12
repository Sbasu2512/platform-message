import { Controller, Get } from '@nestjs/common';

import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';

import { PrismaService } from '../prisma/prisma.service.js';
import type { APIResponse } from '../common/types.js';
import { StringUtil } from '../common/utils/string.util.js';

// Groups endpoints under health in Swagger UI
@ApiTags('Health')
// Establishes route prefix
@Controller('health')
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly strings: StringUtil,
  ) {}

  @Get('live')
  // documents what the endpoint does --> These belong to swagger
  @ApiOperation({
    summary: 'Check API liveness',
  })
  // documents the expected HTTP response. --> These belong to swagger
  @ApiResponse({
    status: 200,
    description: 'API is running.',
  })
  getLiveness(): APIResponse {
    return {
      status_code: 200,
      service: 'platform-message-api-health',
      timestamp: new Date().toISOString(),
      success: true,
    };
  }

  @Get('ready')
  @ApiOperation({
    summary: 'Check API readiness',
    description: 'Checks whether the API can access PostgreSQL.',
  })
  @ApiResponse({
    status: 200,
    description: 'API and database are ready.',
  })
  @ApiResponse({
    status: 503,
    description: 'Database is unavailable.',
  })
  async getReadiness(): Promise<APIResponse> {
    try {
      await this.prisma.$queryRaw`SELECT 1`;

      return {
        success: true,
        status_code: 200,
        data: {
          database: StringUtil.get('DATABASE_CONNECTED'),
        },
        service: 'platform-message-api-health',
        timestamp: new Date().toISOString(),
      };
    } catch {
      return {
        success: false,
        status_code: 503,
        data: StringUtil.get('DATABASE_NOT_CONNECTED'),
        timestamp: new Date().toISOString(),
        service: 'platform-message-api-health',
      };
    }
  }
}
