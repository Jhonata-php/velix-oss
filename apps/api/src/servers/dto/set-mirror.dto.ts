import { IsInt, IsOptional, IsString, Min } from 'class-validator';

export class SetMirrorDto {
  @IsString()
  targetServerId: string;

  /** Tamanho da imagem loopback btrfs. Sem isto o ValidationPipe (whitelist)
   * descartaria o campo e o painel ficaria preso nos 20 GB do padrão. */
  @IsInt()
  @IsOptional()
  @Min(1)
  imageSizeGb?: number;
}
