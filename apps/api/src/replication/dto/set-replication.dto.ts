import { IsBoolean } from 'class-validator';

export class SetReplicationDto {
  @IsBoolean()
  enabled: boolean;
}
