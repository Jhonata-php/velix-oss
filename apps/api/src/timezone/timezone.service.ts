import { BadRequestException, Injectable, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { applyTimeZone, isValidTimeZone, panelTimeZone } from '../common/time.util';

const KEY = 'timezone';

/** Fuso horário do painel (Configurações › Geral). Padrão: Brasília. */
@Injectable()
export class TimezoneService implements OnModuleInit {
  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit() {
    const row = await this.prisma.setting.findUnique({ where: { key: KEY } }).catch(() => null);
    if (row?.value) applyTimeZone(row.value);
  }

  get() {
    return { timeZone: panelTimeZone() };
  }

  async set(timeZone: string) {
    const tz = timeZone?.trim();
    if (!tz || !isValidTimeZone(tz)) throw new BadRequestException('Fuso horário inválido.');
    await this.prisma.setting.upsert({ where: { key: KEY }, create: { key: KEY, value: tz }, update: { value: tz } });
    applyTimeZone(tz);
    return this.get();
  }
}
