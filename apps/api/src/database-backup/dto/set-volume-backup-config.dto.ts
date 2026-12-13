import { IsIn, IsInt, IsOptional, IsString, Matches, Max, Min } from 'class-validator';

export class SetVolumeBackupConfigDto {
  /** "HH:mm", ou omitido/null pra desligar o agendamento automático. */
  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):([0-5]\d)$/, { message: 'Horário inválido (use HH:mm, ex.: 03:15)' })
  scheduledAt?: string | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(365)
  retentionDays?: number;

  @IsOptional()
  @IsString()
  destinationId?: string | null;

  /** O que entra no `docker run -v`: nome do volume, ou caminho do host se
   * `mountType` for "bind" — vem do resultado de `listVolumes`, o front nunca
   * inventa isso. */
  @IsOptional()
  @IsString()
  mountSource?: string;

  @IsOptional()
  @IsIn(['volume', 'bind'])
  mountType?: 'volume' | 'bind';
}
