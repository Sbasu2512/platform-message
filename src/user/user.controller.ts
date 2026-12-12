import { Controller, Get, Param } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { APIResponse } from '../common/types.js';
import { UserService } from './users.service.js';

@ApiTags('User')
@Controller('user')
export class UserController {
  constructor(private readonly users: UserService) {}

  @Get(':id')
  @ApiOperation({
    summary: 'Get user by ID',
    description: 'Retrieves a user by their unique UUID.',
  })
  @ApiResponse({
    status: 200,
    description: 'User retrieved successfully.',
  })
  @ApiResponse({
    status: 404,
    description: 'User not found.',
  })
  async getUserById(@Param('id') userId: string): Promise<APIResponse> {
    const result = await this.users.getUserById(userId);

    return {
      ...result,
      status_code: result.success ? 200 : 404,
      service: 'platform-message-api-user',
      timestamp: new Date().toISOString(),
    };
  }
}