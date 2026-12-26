import { CanActivate, ExecutionContext, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { ConfigService } from '../config/config.service';

export type DeviceRequest = FastifyRequest & { deviceId: string };

@Injectable()
export class DeviceAuthGuard implements CanActivate {
  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<DeviceRequest>();
    const id = request.headers['x-machine-id'];
    const auth = request.headers.authorization;
    if (typeof id !== 'string' || !/^WRM-\d{3,6}$/.test(id) || typeof auth !== 'string') {
      throw new UnauthorizedException('Invalid device credentials');
    }
    const presented = /^Bearer ([A-Za-z0-9_-]{32,128})$/i.exec(auth)?.[1];
    const expected = this.config.get('DEVICE_API_KEYS')[id];
    if (!presented || !expected || presented.length !== expected.length ||
      !timingSafeEqual(Buffer.from(presented), Buffer.from(expected))) {
      throw new UnauthorizedException('Invalid device credentials');
    }
    request.deviceId = id;
    return true;
  }
}
