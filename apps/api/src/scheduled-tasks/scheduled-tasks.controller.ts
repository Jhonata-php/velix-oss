import { Body, Controller, Delete, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { MinRole, RolesGuard } from '../auth/roles.guard';
import { ScheduledTasksService } from './scheduled-tasks.service';
import { CreateScheduledTaskDto, UpdateScheduledTaskDto } from './scheduled-tasks.dto';

@Controller()
@UseGuards(JwtAuthGuard, RolesGuard)
export class ScheduledTasksController {
  constructor(private readonly tasks: ScheduledTasksService) {}

  @Get('applications/:appId/services/:name/tasks')
  list(@Param('appId') appId: string, @Param('name') name: string) {
    return this.tasks.list(appId, name);
  }

  @Post('applications/:appId/services/:name/tasks')
  @MinRole('operator')
  create(@Param('appId') appId: string, @Param('name') name: string, @Body() dto: CreateScheduledTaskDto) {
    return this.tasks.create(appId, name, dto);
  }

  @Patch('scheduled-tasks/:id')
  @MinRole('operator')
  update(@Param('id') id: string, @Body() dto: UpdateScheduledTaskDto) {
    return this.tasks.update(id, dto);
  }

  @Delete('scheduled-tasks/:id')
  @MinRole('operator')
  remove(@Param('id') id: string) {
    return this.tasks.remove(id);
  }

  @Post('scheduled-tasks/:id/run')
  @MinRole('operator')
  run(@Param('id') id: string) {
    return this.tasks.runNow(id);
  }
}
