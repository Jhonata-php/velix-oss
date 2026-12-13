import { IsString, MinLength } from 'class-validator';

/** Só o nome de exibição — `containerName` já está fixado desde a criação
 * (ver DatabaseInstance no schema), então renomear aqui nunca precisa tocar
 * no container rodando. */
export class UpdateInstanceDto {
  @IsString()
  @MinLength(1)
  name!: string;
}
