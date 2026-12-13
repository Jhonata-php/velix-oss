import { IsString, Matches } from 'class-validator';

export class SetPanelDomainDto {
  // hostname simples (ex.: painel.meudominio.com) — sem esquema nem caminho.
  @IsString()
  @Matches(/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i, {
    message: 'Informe um domínio válido (ex.: painel.seudominio.com)',
  })
  hostname!: string;
}
