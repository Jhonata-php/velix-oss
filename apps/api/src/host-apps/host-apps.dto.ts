import { IsArray, IsBoolean, IsIn, IsString, MaxLength, MinLength } from 'class-validator';

export class HostDomainDto {
  @IsString()
  @MaxLength(253)
  hostname!: string;
}

export class HostApiKeyDto {
  @IsString()
  @MinLength(16)
  @MaxLength(512)
  apiKey!: string;
}

export class HostControlDto {
  @IsIn(['start', 'stop', 'restart', 'status'])
  action!: 'start' | 'stop' | 'restart' | 'status';
}

export class HostBackupDto {
  @IsBoolean()
  enabled!: boolean;

  @IsArray()
  @IsString({ each: true })
  destinationIds!: string[];
}
