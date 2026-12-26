import { Body, Controller, Header, HttpCode, Inject, Post, Req, UseGuards } from '@nestjs/common';
import { HeartbeatV1Schema, parseHeartbeatPayload } from '@wrm/contracts';
import { DeviceAuthGuard, DeviceRequest } from '../../../platform/security/device-auth.guard';
import { Public } from '../../../platform/security/public.decorator';
import { ValidationError } from '../../../shared-kernel';
import { MachinePresenceService, MachinesService } from '../application';

@Public()
@UseGuards(DeviceAuthGuard)
@Controller('v1/device')
export class DeviceHeartbeatController {
  constructor(
    @Inject(MachinePresenceService) private readonly presence: MachinePresenceService,
    @Inject(MachinesService) private readonly machines: MachinesService,
  ) {}

  @Post('heartbeat')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async heartbeat(@Req() request: DeviceRequest, @Body() body: unknown) {
    const payload = HeartbeatV1Schema.safeParse(body);
    if (!payload.success) throw new ValidationError('Invalid heartbeat', payload.error.flatten());
    const parsed = parseHeartbeatPayload(payload.data);
    if (!parsed.success) throw new ValidationError('Invalid heartbeat', parsed.error.flatten());

    const machineId = request.deviceId;
    const config = await this.machines.getConfig(machineId);
    await this.presence.recordHeartbeat(machineId, parsed.data, payload.data);
    return { v: 1, config };
  }
}
