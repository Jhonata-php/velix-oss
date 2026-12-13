import { IsInt, IsOptional, Max, Min } from 'class-validator';

export class UpdateMirrorDto {
  /** Intervalo do ciclo de snapshots, em segundos (30 s a 24 h). */
  @IsInt()
  @IsOptional()
  @Min(30)
  @Max(86_400)
  snapshotIntervalSec?: number;
}
