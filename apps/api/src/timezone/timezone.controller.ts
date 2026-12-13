import { Body, Controller, Get, Put, UseGuards } from '@nestjs/common';
import { MinRole, RolesGuard } from '../auth/roles.guard';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { TimezoneService } from './timezone.service';

@Controller('settings/timezone')
@UseGuards(JwtAuthGuard, RolesGuard)
export class TimezoneController {
  constructor(private readonly tz: TimezoneService) {}

  @Get()
  get() {
    return this.tz.get();
  }

  @Put()
  @MinRole('admin')
  set(@Body() body: { timeZone: string }) {
    return this.tz.set(body?.timeZone);
  }
}
