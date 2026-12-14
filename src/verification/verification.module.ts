import { Module } from '@nestjs/common';
import { UserModule } from '../user/user.module.js';
import { VerificationController } from './verification.controller.js';
import { VerificationService } from './verification.service.js';

@Module({
  imports: [UserModule],
  controllers: [VerificationController],
  providers: [VerificationService],
})
export class VerificationModule {}
