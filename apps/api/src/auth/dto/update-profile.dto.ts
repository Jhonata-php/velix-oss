import { IsEmail, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class UpdateProfileDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name?: string;

  @IsOptional()
  @IsEmail({}, { message: 'E-mail inválido.' })
  @MaxLength(160)
  email?: string;

  /** Obrigatória só pra trocar o e-mail (é o login). */
  @IsOptional()
  @IsString()
  currentPassword?: string;
}
