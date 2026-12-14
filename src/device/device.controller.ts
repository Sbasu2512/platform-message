import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Res } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { reply as replyWith } from '../common/api-response.js';
import type { APIResponse, FunctionReturns } from '../common/types.js';
import { RegisterDeviceDto, RevokeDeviceDto } from './dto/device.dto.js';
import { DeviceService } from './device.service.js';

const SERVICE = 'platform-message-api-device';
const reply = (res: Response, result: FunctionReturns, okStatus = 200) =>
  replyWith(res, SERVICE, result, okStatus);

@ApiTags('Device')
@Controller('user')
export class DeviceController {
  constructor(private readonly devices: DeviceService) {}

  @Post(':id/devices')
  @ApiOperation({
    summary: 'Register a device key bundle',
    description:
      'A phone registers with the registrationToken returned when the user was created. A desktop registers with a linkProof signed by the active phone.',
  })
  @ApiResponse({ status: 201, description: 'Device registered.' })
  @ApiResponse({ status: 400, description: 'Invalid bundle.' })
  @ApiResponse({ status: 403, description: 'Bad registration token or link proof.' })
  @ApiResponse({
    status: 409,
    description: 'Phone already registered, key already used, or desktop limit reached.',
  })
  async register(
    @Param('id', new ParseUUIDPipe()) userId: string,
    @Body() body: RegisterDeviceDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<APIResponse> {
    return reply(res, await this.devices.registerDevice(userId, body), 201);
  }

  @Get(':id/devices')
  @ApiOperation({ summary: 'Active devices (public key bundles) of a user' })
  async list(
    @Param('id', new ParseUUIDPipe()) userId: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<APIResponse> {
    return reply(res, await this.devices.listDevices(userId));
  }

  @Get('username/:username/devices')
  @ApiOperation({ summary: 'Active devices (public key bundles) of a user, by username' })
  async listByUsername(
    @Param('username') username: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<APIResponse> {
    return reply(res, await this.devices.listDevicesByUsername(username));
  }

  @Delete(':id/devices/:deviceId')
  @ApiOperation({
    summary: 'Revoke a device',
    description:
      "Signed by the user's phone or by the device itself. Revoking a phone revokes its desktops too.",
  })
  async revoke(
    @Param('id', new ParseUUIDPipe()) userId: string,
    @Param('deviceId', new ParseUUIDPipe()) deviceId: string,
    @Body() body: RevokeDeviceDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<APIResponse> {
    return reply(res, await this.devices.revokeDevice(userId, deviceId, body));
  }
}
