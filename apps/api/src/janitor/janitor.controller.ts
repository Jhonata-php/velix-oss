import { Body, Controller, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { MinRole, RolesGuard } from '../auth/roles.guard';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { JanitorService } from './janitor.service';
import { UpdateJanitorSettingsDto } from './dto/update-janitor-settings.dto';

@Controller('janitor')
@UseGuards(JwtAuthGuard, RolesGuard)
export class JanitorController {
  constructor(private readonly janitor: JanitorService) {}

  @Get()
  info() {
    return this.janitor.info();
  }

  @Patch('config')
  @MinRole('admin')
  updateConfig(@Body() dto: UpdateJanitorSettingsDto) {
    return this.janitor.updateSettings(dto);
  }

  @Post('run')
  @MinRole('admin')
  run() {
    return this.janitor.run('manual');
  }

  /** Uso do Docker neste servidor e o que dá pra liberar. */
  @Get('servers/:serverId/usage')
  usage(@Param('serverId') serverId: string) {
    return this.janitor.usage(serverId);
  }

  /** Limpeza escolhida na aba Docker do servidor. */
  @Post('servers/:serverId/clean')
  @MinRole('admin')
  clean(
    @Param('serverId') serverId: string,
    @Body() body: { images?: boolean; buildCache?: boolean; volumes?: boolean; containers?: boolean },
  ) {
    return this.janitor.cleanSelected(serverId, {
      images: body?.images === true,
      buildCache: body?.buildCache === true,
      volumes: body?.volumes === true,
      containers: body?.containers === true,
    });
  }
}
