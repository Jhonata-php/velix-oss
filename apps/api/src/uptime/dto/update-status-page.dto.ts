import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsOptional, IsString, MaxLength, ValidateIf, ValidateNested } from 'class-validator';

export class StatusLayoutGroupDto {
  /** Id da pasta no banco, ou vazio pra pasta nova. */
  @IsOptional()
  @IsString()
  id?: string;

  /** Chave estável no editor (id, ou um temporário pra pasta nova). */
  @IsString()
  @MaxLength(64)
  key!: string;

  @IsString()
  @MaxLength(60)
  name!: string;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(160)
  description?: string | null;

  @IsOptional()
  @IsBoolean()
  expanded?: boolean;
}

export class StatusLayoutDomainDto {
  @IsString()
  id!: string;

  @IsBoolean()
  show!: boolean;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(60)
  name?: string | null;

  /** Mostrar o endereço embaixo do nome na página. */
  @IsOptional()
  @IsBoolean()
  showHost?: boolean;

  /** `key` da pasta (null = solto). */
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(64)
  groupKey?: string | null;
}

export class StatusLayoutDto {
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => StatusLayoutGroupDto)
  groups!: StatusLayoutGroupDto[];

  /** Na ordem em que aparecem (dentro de cada pasta e entre os soltos). */
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => StatusLayoutDomainDto)
  domains!: StatusLayoutDomainDto[];
}

export class UpdateStatusPageDto {
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  title?: string;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(300)
  description?: string | null;


  /** Layout completo do editor (pastas, ordem, nomes, quem aparece). */
  @IsOptional()
  @ValidateNested()
  @Type(() => StatusLayoutDto)
  layout?: StatusLayoutDto;
}
