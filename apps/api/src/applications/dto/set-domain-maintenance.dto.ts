import { IsArray, IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';

export class SetDomainMaintenanceDto {
  @IsBoolean()
  enabled!: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  /** IPs (ou CIDRs) que continuam vendo o site real mesmo com manutenção
   * ligada — lista vazia é válida e significa "ninguém fica de fora". */
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  allowedIps?: string[];
}
