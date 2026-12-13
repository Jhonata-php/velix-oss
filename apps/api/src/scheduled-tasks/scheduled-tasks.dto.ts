import { IsBoolean, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';

export class CreateScheduledTaskDto {
  @IsString()
  @MinLength(1, { message: 'Dê um nome para a tarefa.' })
  @MaxLength(80)
  name: string;

  @IsString()
  @Matches(/^\S+(\s+\S+){4}$/, { message: 'Agendamento precisa ter 5 campos (minuto hora dia mês dia-da-semana), ex.: 0 3 * * *' })
  schedule: string;

  @IsString()
  @MinLength(1, { message: 'Informe o comando.' })
  @MaxLength(4000)
  command: string;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsInt()
  @Min(10)
  @Max(6 * 3600)
  timeoutSec?: number;
}

export class UpdateScheduledTaskDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\S+(\s+\S+){4}$/, { message: 'Agendamento precisa ter 5 campos (minuto hora dia mês dia-da-semana), ex.: 0 3 * * *' })
  schedule?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(4000)
  command?: string;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsInt()
  @Min(10)
  @Max(6 * 3600)
  timeoutSec?: number;
}
