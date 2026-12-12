import { Module } from '@nestjs/common';
import { HealthController } from './health.controller.js';
import { StringUtil } from '../common/utils/string.util.js';

@Module({
  controllers: [HealthController],
  providers: [StringUtil],
})
export class HealthModule {}
