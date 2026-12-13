import { IsString, MinLength } from 'class-validator';

export class RenameApplicationDto {
  @IsString()
  @MinLength(1)
  name!: string;
}
