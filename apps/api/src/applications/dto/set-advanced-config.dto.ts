import { IsArray, IsBoolean, IsInt, IsNumber, IsObject, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';

export class SetAdvancedConfigDto {
  /** `init: true` no compose (tini como PID 1). */
  @IsOptional()
  @IsBoolean()
  init?: boolean;

  /** Sobrescreve o CMD da imagem — forma shell crua. */
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  command?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  capAdd?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  capDrop?: string[];

  @IsOptional()
  @IsObject()
  sysctls?: Record<string, string>;

  /** Limite de memória em MB (32 MB a 256 GB). */
  @IsOptional()
  @IsInt({ message: 'Limite de memória precisa ser um número inteiro de MB.' })
  @Min(32, { message: 'Limite de memória mínimo é 32 MB.' })
  @Max(262_144)
  memoryMb?: number;

  /** Limite de CPU em núcleos (0.05 a 256). */
  @IsOptional()
  @IsNumber({}, { message: 'Limite de CPU precisa ser um número (ex.: 0.5 ou 2).' })
  @Min(0.05, { message: 'Limite de CPU mínimo é 0,05 núcleo.' })
  @Max(256)
  cpus?: number;

  /** `service:<nome>` — usa a rede de outro serviço do mesmo projeto. */
  @IsOptional()
  @IsString()
  @Matches(/^service:[a-zA-Z0-9][a-zA-Z0-9_.-]*$/, { message: 'Modo de rede precisa ser "service:<nome-do-serviço>".' })
  networkMode?: string;
}
