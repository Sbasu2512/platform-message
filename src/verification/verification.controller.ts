import {
  Body,
  Controller,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Res,
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { reply as replyWith } from '../common/api-response.js';
import type { APIResponse, FunctionReturns } from '../common/types.js';
import { InboundSmsDto } from './dto/verification.dto.js';
import { VerificationService } from './verification.service.js';

const SERVICE = 'platform-message-api-verification';
const reply = (res: Response, result: FunctionReturns, okStatus = 200) =>
  replyWith(res, SERVICE, result, okStatus);

@ApiTags('Verification')
@Controller()
export class VerificationController {
  constructor(private readonly verification: VerificationService) {}

  @Post('user/:id/verification')
  @ApiOperation({
    summary: 'Start phone verification (reverse OTP)',
    description:
      "Returns a code to send by SMS from the user's own phone to the verification number.",
  })
  @ApiResponse({
    status: 201,
    description: 'data.message is the text to send, data.sendTo the number to send it to.',
  })
  @ApiResponse({ status: 409, description: 'Already verified, or no phone registered yet.' })
  @ApiResponse({ status: 503, description: 'Verification is not configured.' })
  async start(
    @Param('id', new ParseUUIDPipe()) userId: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<APIResponse> {
    return reply(res, await this.verification.startChallenge(userId), 201);
  }

  @Post('verification/inbound')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Incoming SMS from the verification phone (webhook)',
    description: 'Called by the SMS forwarder with the X-Webhook-Secret header. Not for the apps.',
  })
  async inbound(
    @Headers('x-webhook-secret') secret: string | undefined,
    @Body() body: InboundSmsDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<APIResponse> {
    return reply(res, await this.verification.handleInboundSms(secret, body.from, body.body));
  }
}
