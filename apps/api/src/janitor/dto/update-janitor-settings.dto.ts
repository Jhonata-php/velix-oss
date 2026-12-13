import { IsBoolean, IsOptional, Matches } from 'class-validator';

export class UpdateJanitorSettingsDto {
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):([0-5]\d)$/, { message: 'Horário inválido (use HH:mm)' })
  scheduledAt?: string;
}
