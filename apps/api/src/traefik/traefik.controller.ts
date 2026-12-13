import { Body, Controller, Delete, Get, Param, Post, UseGuards } from '@nestjs/common';
import { MinRole, RolesGuard } from '../auth/roles.guard';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { TraefikService } from './traefik.service';
import { CreateDomainDto } from './dto/create-domain.dto';
import { SetPanelDomainDto } from './dto/set-panel-domain.dto';

@Controller()
@UseGuards(JwtAuthGuard, RolesGuard)
export class TraefikController {
  constructor(private readonly traefik: TraefikService) {}

  @Get('servers/:id/traefik/status')
  status(@Param('id') id: string) {
    return this.traefik.traefikStatus(id);
  }

  @Post('servers/:id/traefik/uninstall')
  @MinRole('admin')
  uninstall(@Param('id') id: string) {
    return this.traefik.uninstallTraefik(id);
  }

  @Get('domains')
  listAllDomains() {
    return this.traefik.listAllDomains();
  }

  @Get('servers/:id/domains')
  listDomains(@Param('id') id: string) {
    return this.traefik.listDomains(id);
  }

  @Post('servers/:id/domains')
  @MinRole('operator')
  createDomain(@Param('id') id: string, @Body() dto: CreateDomainDto) {
    return this.traefik.createDomain(id, dto);
  }

  @Get('domains/:domainId/verify')
  verifyDomain(@Param('domainId') domainId: string) {
    return this.traefik.verifyDomain(domainId);
  }

  @Get('domains/:domainId/dns')
  checkDns(@Param('domainId') domainId: string) {
    return this.traefik.checkDomainDns(domainId);
  }

  @Get('domains/:domainId/certificate')
  checkCertificate(@Param('domainId') domainId: string) {
    return this.traefik.checkDomainCertificate(domainId);
  }

  @Delete('domains/:domainId')
  @MinRole('operator')
  deleteDomain(@Param('domainId') domainId: string) {
    return this.traefik.deleteDomain(domainId);
  }

  @Get('settings/panel-domain')
  getPanelDomain() {
    return this.traefik.getPanelDomainInfo();
  }

  @Post('settings/panel-domain/candidate')
  @MinRole('admin')
  addPanelDomainCandidate(@Body() dto: SetPanelDomainDto) {
    return this.traefik.addPanelDomainCandidate(dto.hostname);
  }

  @Delete('settings/panel-domain/candidate')
  @MinRole('admin')
  cancelPanelDomainCandidate() {
    return this.traefik.cancelPanelDomainCandidate();
  }

  @Post('settings/panel-domain/promote')
  @MinRole('admin')
  promotePanelDomain() {
    return this.traefik.promotePanelDomain();
  }
}
