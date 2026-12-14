import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Res } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import type { APIResponse, ErrorCode, FunctionReturns } from '../common/types.js';
import { CreateUserDto } from './dto/create-user.dto.js';
import { UpdateUserDto } from './dto/update-user.dto.js';
import { UserService } from './users.service.js';

const SERVICE = 'platform-message-api-user';
const ERROR_STATUS: Record<ErrorCode, number> = {
  INVALID_USERNAME: 400,
  USERNAME_TAKEN: 409,
  USER_NOT_FOUND: 404,
  INTERNAL_SERVER_ERROR: 500,
};

/** Wraps a service result in the common envelope and sets the real HTTP status, not only the body field. */
function reply(res: Response, result: FunctionReturns, okStatus = 200): APIResponse {
  const status = result.success ? okStatus : ERROR_STATUS[result.code ?? 'INTERNAL_SERVER_ERROR'];
  res.status(status);
  return { ...result, status_code: status, service: SERVICE, timestamp: new Date().toISOString() };
}

@ApiTags('User')
@Controller('user')
export class UserController {
  constructor(private readonly users: UserService) {}

  @Post()
  @ApiOperation({
    summary: 'Create a user',
    description: 'Usernames are case-insensitive and stored in lower case.',
  })
  @ApiResponse({ status: 201, description: 'User created.' })
  @ApiResponse({ status: 400, description: 'Invalid username or display name.' })
  @ApiResponse({
    status: 409,
    description: 'Username taken; free alternatives are returned in data.',
  })
  async createUser(
    @Body() body: CreateUserDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<APIResponse> {
    return reply(res, await this.users.createUser(body.username, body.displayName), 201);
  }

  @Get('username/:username/availability')
  @ApiOperation({ summary: 'Check whether a username is free' })
  @ApiResponse({
    status: 200,
    description: 'data.available says whether it is free; suggestions when it is not.',
  })
  @ApiResponse({ status: 400, description: 'Invalid username.' })
  async checkUsername(
    @Param('username') username: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<APIResponse> {
    return reply(res, await this.users.checkUsername(username));
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Get user by ID',
    description: 'Retrieves a user by their unique UUID.',
  })
  @ApiResponse({ status: 200, description: 'User retrieved successfully.' })
  @ApiResponse({ status: 404, description: 'User not found.' })
  async getUserById(
    @Param('id', new ParseUUIDPipe()) userId: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<APIResponse> {
    return reply(res, await this.users.getUserById(userId));
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Change the display name' })
  @ApiResponse({ status: 200, description: 'User updated.' })
  @ApiResponse({ status: 404, description: 'User not found.' })
  async updateUser(
    @Param('id', new ParseUUIDPipe()) userId: string,
    @Body() body: UpdateUserDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<APIResponse> {
    return reply(res, await this.users.updateDisplayName(userId, body.displayName));
  }
}
