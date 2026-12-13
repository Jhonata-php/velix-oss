/** Funções puras do terminal dentro de um container — sem I/O, testáveis
 * sem rede/SSH. Ver container-shell.util.spec.ts. */
import { shellSingleQuote } from '../database/mysql.util';

/**
 * Cliente de banco certo pra abrir dentro do container, a partir da imagem
 * declarada no manifesto — sem tentar logar sozinho (o usuário digita a
 * senha na hora, do jeito que já viu na aba Ambiente): detectar o cliente
 * certo já poupa o usuário de saber o nome do binário, e evitar login
 * automático evita guardar/derivar senha de bancos de terceiros que nem
 * sempre usam a mesma variável de ambiente entre manifestos.
 */
export function dbConsoleCommand(image: string): string | null {
  const img = image.toLowerCase();
  if (img.includes('postgres')) return 'psql -U postgres';
  if (img.includes('mysql') || img.includes('mariadb')) return 'mysql -u root -p';
  if (img.includes('mongo')) return 'mongosh';
  if (img.includes('redis')) return 'redis-cli';
  return null;
}

/** Qual chave, dentro do `secretsEnc` da implantação, guarda a senha de root
 * — só os manifestos oficiais de Postgres/MySQL/MariaDB (`secrets: [{key:
 * ...}]` em cada um) têm esse nome garantido; Mongo/Redis ficam de fora
 * (formatos de dump diferentes, fora do escopo de "importar .sql"). */
export function dbImportSecretKey(image: string): string | null {
  const img = image.toLowerCase();
  if (img.includes('postgres')) return 'POSTGRES_PASSWORD';
  if (img.includes('mysql') || img.includes('mariadb')) return 'ROOT_PASSWORD';
  return null;
}

/** Comando do cliente (já com senha e banco resolvidos) + flags extras de
 * `docker exec` que ele precisa (só Postgres: a senha vai por variável de
 * ambiente do processo, não por flag de linha de comando). Quem chama monta
 * o `docker exec` em volta e o `< arquivo` — aqui é só a parte específica do
 * motor de banco. */
export function dbImportCommand(image: string, password: string, dbName: string): { execFlags: string; command: string } | null {
  const img = image.toLowerCase();
  if (img.includes('postgres')) {
    return { execFlags: `-e PGPASSWORD=${shellSingleQuote(password)}`, command: `psql -U postgres -d ${shellSingleQuote(dbName)}` };
  }
  if (img.includes('mysql') || img.includes('mariadb')) {
    return { execFlags: '', command: `mysql -uroot -p${shellSingleQuote(password)} ${shellSingleQuote(dbName)}` };
  }
  return null;
}

/**
 * Restaura um dump `pg_dump -Fc` com o `pg_restore` de uma imagem postgres:17
 * descartável, compartilhando a rede do container do banco (`localhost:5432`
 * é o próprio banco). O `pg_restore` do container só lê dump de versão igual
 * ou mais velha — ex.: banco 16 recusa dump gerado pelo 17 ("unsupported
 * version (1.16)"); o cliente 17 lê qualquer um e restaura em servidor mais
 * velho. Quem chama acrescenta `< arquivo`.
 */
export function pgRestoreViaClientImage(containerName: string, password: string, dbName: string): string {
  // pg_restore 17 emite `SET transaction_timeout` mesmo restaurando num servidor
  // 16, que não conhece o parâmetro e aborta — então o dump vira script SQL, sem
  // essa linha, e entra pelo psql numa transação só (falhou = nada pela metade).
  const inner =
    `set -o pipefail; pg_restore --no-owner --no-privileges -f - | sed '/^SET transaction_timeout/d' | ` +
    `psql -q -h 127.0.0.1 -U postgres -d ${shellSingleQuote(dbName)} -v ON_ERROR_STOP=1 --single-transaction`;
  return (
    `sudo docker run --rm -i --network container:${shellSingleQuote(containerName)} -e PGPASSWORD=${shellSingleQuote(password)} ` +
    `postgres:17 bash -c ${shellSingleQuote(inner)}`
  );
}

/** `pg_dump -Fc` começa com a assinatura "PGDMP". */
export function isPgCustomDump(header: Buffer): boolean {
  return header.subarray(0, 5).toString('latin1') === 'PGDMP';
}

/**
 * Comando (sem I/O ainda, roda antes do `docker exec` de import) que apaga
 * a(s) linha(s) `SET @@GLOBAL.GTID_PURGED=...` de um dump MySQL/MariaDB —
 * esse valor descreve o estado de replicação do servidor ONDE o dump foi
 * gerado, não faz sentido aplicar no destino, e o container já roda com
 * algum GTID próprio executado desde o bootstrap. Tentar sobrescrever com
 * um set que não é superconjunto do já executado estoura
 * `ERROR 3546 (HY000)`, então a linha é descartada — igual a maioria das
 * ferramentas de migração faz com dumps de origem desconhecida.
 */
export function stripGtidPurgedCommand(filePath: string): string {
  return `sudo sed -i '/^SET @@GLOBAL\\.GTID_PURGED/d' ${shellSingleQuote(filePath)}`;
}
