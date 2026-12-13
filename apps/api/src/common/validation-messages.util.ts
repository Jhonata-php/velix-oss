import type { ValidationError } from 'class-validator';

/** Nome dos campos mais comuns como a pessoa vê na tela. */
const FIELD_LABELS: Record<string, string> = {
  email: 'E-mail',
  password: 'Senha',
  currentPassword: 'Senha atual',
  newPassword: 'Nova senha',
  name: 'Nome',
  displayName: 'Nome de exibição',
  hostname: 'Domínio',
  domain: 'Domínio',
  publicIp: 'IP público',
  privateIp: 'IP privado',
  sshPort: 'Porta SSH',
  sshUser: 'Usuário SSH',
  port: 'Porta',
  code: 'Código',
  role: 'Perfil',
  description: 'Descrição',
  targetServerId: 'Servidor de destino',
  imageSizeGb: 'Tamanho da imagem',
  snapshotIntervalSec: 'Intervalo',
  containerPath: 'Caminho no container',
  gitRef: 'Branch',
  repoUrl: 'Repositório',
};

function label(property: string): string {
  return FIELD_LABELS[property] ?? property;
}

const num = (msg: string) => msg.match(/(-?\d+(?:\.\d+)?)/)?.[1] ?? '';

/**
 * class-validator responde em inglês ("password must be longer than or equal
 * to 6 characters") e isso chegava cru na tela de login e nos formulários.
 * Traduz as mensagens PADRÃO; mensagem customizada no decorator (já em
 * português) passa intacta.
 */
export function translateConstraint(key: string, message: string, property: string): string {
  const f = label(property);
  // mensagem customizada (não é o padrão em inglês do class-validator)
  if (!/\b(must|should|has to)\b/.test(message)) return message;
  switch (key) {
    case 'isNotEmpty':
    case 'isDefined':
      return `${f} é obrigatório.`;
    case 'isString':
      return `${f} precisa ser um texto.`;
    case 'isInt':
      return `${f} precisa ser um número inteiro.`;
    case 'isNumber':
      return `${f} precisa ser um número.`;
    case 'isBoolean':
      return `${f} precisa ser verdadeiro ou falso.`;
    case 'isEmail':
      return `${f} precisa ser um e-mail válido.`;
    case 'minLength':
      return `${f} precisa ter pelo menos ${num(message)} caracteres.`;
    case 'maxLength':
      return `${f} pode ter no máximo ${num(message)} caracteres.`;
    case 'min':
      return `${f} precisa ser no mínimo ${num(message)}.`;
    case 'max':
      return `${f} pode ser no máximo ${num(message)}.`;
    case 'isIn': {
      const values = message.split(':').slice(1).join(':').trim();
      return values ? `${f} precisa ser um destes valores: ${values}.` : `${f} tem um valor inválido.`;
    }
    case 'matches':
      return `${f} está em um formato inválido.`;
    case 'isArray':
      return `${f} precisa ser uma lista.`;
    case 'isObject':
      return `${f} precisa ser um objeto.`;
    case 'isUrl':
      return `${f} precisa ser uma URL válida.`;
    case 'isUuid':
      return `${f} precisa ser um identificador válido.`;
    case 'whitelistValidation':
      return `O campo "${property}" não é aceito aqui.`;
    default:
      return `${f} é inválido.`;
  }
}

export function flattenValidationErrors(errors: ValidationError[], parent = ''): string[] {
  const out: string[] = [];
  for (const e of errors) {
    const property = e.property;
    for (const [key, msg] of Object.entries(e.constraints ?? {})) {
      const t = translateConstraint(key, msg, property);
      out.push(parent && !t.startsWith(parent) ? `${parent}.${t}` : t);
    }
    if (e.children?.length) out.push(...flattenValidationErrors(e.children, parent ? `${parent}.${property}` : property));
  }
  return Array.from(new Set(out));
}
