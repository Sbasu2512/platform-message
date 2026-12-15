import { Module } from '@nestjs/common';
import { UserModule } from '../user/user.module.js';
import { CallsController } from './calls.controller.js';
import { ChatService } from './chat.service.js';
import { ChatSettings } from './chat.settings.js';
import { ChatSocketServer } from './chat.socket.js';
import { DeviceAuthGuard } from './device-auth.guard.js';
import { MediaController } from './media.controller.js';
import { MediaStorage } from './media.storage.js';

@Module({
  imports: [UserModule],
  controllers: [MediaController, CallsController],
  providers: [ChatSettings, MediaStorage, ChatService, DeviceAuthGuard, ChatSocketServer],
})
export class ChatModule {}
