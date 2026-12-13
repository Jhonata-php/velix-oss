import { Injectable } from '@nestjs/common';
import { Client, ClientChannel } from 'ssh2';
import { promises as fs, statSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { randomUUID } from 'crypto';
import type { Duplex } from 'stream';

/**
 * Erro de conexão do ssh2 em português e com o que fazer — antes a tela
 * mostrava "connect ECONNREFUSED 1.2.3.4:22" cru, que pra quem não é de
 * infraestrutura não diz nada.
 */
export function describeSshError(err: Error & { code?: string; level?: string }, options: { host: string; port: number }): string {
  const where = `${options.host}:${options.port}`;
  switch (err.code) {
    case 'ECONNREFUSED':
      return `Conexão SSH recusada em ${where} — o SSH não está rodando nessa porta ou um firewall está bloqueando.`;
    case 'ETIMEDOUT':
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
      return `Sem resposta de ${where} — o servidor está desligado, sem rede, ou um firewall bloqueia a porta SSH.`;
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return `Não foi possível resolver o endereço "${options.host}" — confira o IP/hostname cadastrado.`;
    case 'ECONNRESET':
      return `A conexão SSH com ${where} caiu no meio — tente de novo; se repetir, confira a rede do servidor.`;
  }
  if (err.level === 'client-authentication' || /authentication methods failed/i.test(err.message)) {
    return `Usuário ou senha/chave SSH recusados por ${where} — confira as credenciais do servidor.`;
  }
  if (/timed out while waiting for handshake/i.test(err.message)) {
    return `O servidor ${where} não completou o handshake SSH a tempo — ele pode estar sobrecarregado ou a porta não é SSH.`;
  }
  return `Falha na conexão SSH com ${where}: ${err.message}`;
}

export interface SshConnectOptions {
  host: string;
  port: number;
  username: string;
  password?: string;
  privateKey?: string;
}

export interface SshTestResult {
  ok: boolean;
  message: string;
  osRelease?: string;
}

export interface CommandResult {
  ok: boolean;
  code: number | null;
  stdout: string;
  stderr: string;
  message?: string;
}

@Injectable()
export class SshService {
  /**
   * Abre uma conexão SSH real, roda um comando até o fim e fecha a conexão.
   * Usado tanto pelo teste de conexão quanto por updates/Docker — comandos
   * de instalação podem levar minutos, por isso o timeout é bem generoso.
   *
   * `onData`, se passado, recebe cada pedaço de saída assim que chega — usado
   * pelo canal de log ao vivo (/ops) pra streaming em tempo real. Sem ele, o
   * comportamento é o de sempre (só resolve no final, com tudo bufferizado).
   */
  runCommand(
    options: SshConnectOptions,
    command: string,
    timeoutMs = 120_000,
    onData?: (chunk: string, isError: boolean) => void,
    /** Encerra a conexão antes do fim natural — usado pelo acompanhamento de
     * logs, onde quem decide o término é o usuário fechando a tela. Sem isso o
     * `docker logs -f` continuaria rodando no servidor remoto indefinidamente. */
    abortSignal?: AbortSignal,
  ): Promise<CommandResult> {
    return new Promise((resolve) => {
      const conn = new Client();
      let settled = false;
      const finish = (result: CommandResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        conn.end();
        resolve(result);
      };

      const timer = setTimeout(() => {
        finish({ ok: false, code: null, stdout: '', stderr: '', message: 'Timeout ao executar comando via SSH' });
      }, timeoutMs);

      if (abortSignal) {
        if (abortSignal.aborted) {
          finish({ ok: true, code: 0, stdout: '', stderr: '', message: 'Encerrado pelo cliente' });
          return;
        }
        abortSignal.addEventListener('abort', () =>
          finish({ ok: true, code: 0, stdout: '', stderr: '', message: 'Encerrado pelo cliente' }),
        );
      }

      conn
        .on('ready', () => {
          conn.exec(command, (err, stream) => {
            if (err) {
              finish({ ok: false, code: null, stdout: '', stderr: '', message: `Falha ao executar comando: ${err.message}` });
              return;
            }
            let stdout = '';
            let stderr = '';
            stream
              .on('close', (code: number | null) => {
                finish({ ok: code === 0, code, stdout, stderr });
              })
              .on('data', (data: Buffer) => {
                const text = data.toString();
                stdout += text;
                onData?.(text, false);
              })
              .stderr.on('data', (data: Buffer) => {
                const text = data.toString();
                stderr += text;
                onData?.(text, true);
              });
          });
        })
        .on('error', (err) => {
          finish({ ok: false, code: null, stdout: '', stderr: '', message: describeSshError(err, options) });
        })
        .connect({
          host: options.host,
          port: options.port,
          username: options.username,
          password: options.password,
          privateKey: options.privateKey,
          readyTimeout: Math.min(timeoutMs, 15_000),
        });
    });
  }

  /**
   * Abre um túnel TCP local → destino através da conexão SSH (equivalente a
   * `ssh -L`), sem publicar porta nenhuma no host — usado pelo console de
   * banco de dados pra falar com o driver nativo (mysql2/pg) através da
   * mesma conexão SSH que já autentica em todo o resto da plataforma, já que
   * a API não tem rota de rede direta até a rede Docker `velix-proxy` do
   * servidor gerenciado.
   *
   * A conexão SSH fica viva até quem chamou invocar `close()` — diferente de
   * `runCommand`, que abre e fecha sozinho por chamada.
   */
  openTunnel(
    options: SshConnectOptions,
    destHost: string,
    destPort: number,
    timeoutMs = 15_000,
  ): Promise<{ stream: Duplex; close: () => void }> {
    return new Promise((resolve, reject) => {
      const conn = new Client();
      let settled = false;

      const fail = (message: string) => {
        if (settled) return;
        settled = true;
        conn.end();
        reject(new Error(message));
      };

      conn
        .on('ready', () => {
          let forwardOutTimer: NodeJS.Timeout | undefined;

          forwardOutTimer = setTimeout(() => {
            fail(`Timeout ao abrir túnel SSH até ${destHost}:${destPort}`);
          }, timeoutMs);

          conn.forwardOut('127.0.0.1', 0, destHost, destPort, (err, stream) => {
            if (forwardOutTimer) {
              clearTimeout(forwardOutTimer);
              forwardOutTimer = undefined;
            }

            if (err) {
              fail(`Falha ao abrir túnel SSH até ${destHost}:${destPort}: ${err.message}`);
              return;
            }
            settled = true;
            resolve({ stream, close: () => conn.end() });
          });
        })
        .on('error', (err) => fail(describeSshError(err, options)))
        .connect({
          host: options.host,
          port: options.port,
          username: options.username,
          password: options.password,
          privateKey: options.privateKey,
          readyTimeout: timeoutMs,
          // Sem isso, uma sessão parada (ninguém digitando por um tempo) fica
          // sujeita ao timeout de conexão ociosa de qualquer proxy no caminho
          // (Traefik/Cloudflare) — a sessão cai sozinha no meio do uso, sem
          // nenhum erro real do lado do SSH. Manda um keepalive a cada 15s
          // pra manter o caminho "quente".
          keepaliveInterval: 15_000,
          keepaliveCountMax: 4,
        });
    });
  }

  async testConnection(options: SshConnectOptions, timeoutMs = 10_000): Promise<SshTestResult> {
    const result = await this.runCommand(options, 'cat /etc/os-release', timeoutMs);
    if (!result.ok) {
      return { ok: false, message: result.message ?? `Comando retornou código ${result.code}` };
    }
    return { ok: true, message: 'Conexão SSH validada com sucesso', osRelease: result.stdout };
  }

  private withConnection<T>(
    options: SshConnectOptions,
    handler: (conn: Client, done: (result: T) => void) => void,
    timeoutMs: number,
  ): Promise<T> {
    return new Promise((resolve) => {
      const conn = new Client();
      let settled = false;
      const done = (result: T) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        conn.end();
        resolve(result);
      };
      const timer = setTimeout(() => done({ ok: false, message: 'Timeout na operação SSH/SFTP' } as T), timeoutMs);

      conn
        .on('ready', () => handler(conn, done))
        .on('error', (err) => done({ ok: false, message: describeSshError(err, options) } as T))
        .connect({
          host: options.host,
          port: options.port,
          username: options.username,
          password: options.password,
          privateKey: options.privateKey,
          readyTimeout: Math.min(timeoutMs, 15_000),
        });
    });
  }

  /** Baixa um arquivo remoto via SFTP para o disco local (usado para transferir dumps entre servidores). */
  downloadFile(options: SshConnectOptions, remotePath: string, localPath: string, timeoutMs = 300_000) {
    return this.withConnection<{ ok: boolean; message?: string }>(
      options,
      (conn, done) => {
        conn.sftp((err, sftp) => {
          if (err) return done({ ok: false, message: err.message });
          sftp.fastGet(remotePath, localPath, (err2) => {
            done(err2 ? { ok: false, message: err2.message } : { ok: true });
          });
        });
      },
      timeoutMs,
    );
  }

  /** Envia um arquivo local para o servidor remoto via SFTP e confere o tamanho que chegou. */
  uploadFile(options: SshConnectOptions, localPath: string, remotePath: string, timeoutMs = 300_000) {
    return this.withConnection<{ ok: boolean; message?: string }>(
      options,
      (conn, done) => {
        conn.sftp((err, sftp) => {
          if (err) return done({ ok: false, message: err.message });
          sftp.fastPut(localPath, remotePath, (err2) => {
            if (err2) return done({ ok: false, message: err2.message });
            sftp.stat(remotePath, (err3, st) => {
              const local = statSync(localPath).size;
              if (err3) return done({ ok: false, message: `não deu pra conferir o arquivo enviado: ${err3.message}` });
              done(st.size === local ? { ok: true } : { ok: false, message: `arquivo chegou incompleto (${st.size} de ${local} bytes)` });
            });
          });
        });
      },
      timeoutMs,
    );
  }

  /**
   * Escreve conteúdo num arquivo do servidor remoto de forma seguindo o padrão
   * usado pra qualquer arquivo gerenciado pelo Velix (config do Traefik, compose
   * de aplicação): grava local, envia via SFTP pra /tmp (sempre gravável) e move
   * pro destino final com sudo — evita problemas de permissão/escape de shell e
   * não expõe conteúdo sensível no `ps`. Usado por 2+ módulos (Traefik, Aplicações).
   */
  async writeRemoteFile(options: SshConnectOptions, remotePath: string, content: string, mode = '644', timeoutMs = 60_000) {
    const localTmp = join(tmpdir(), `velix-${randomUUID()}`);
    const remoteTmp = `/tmp/velix-${randomUUID()}`;
    await fs.writeFile(localTmp, content, { mode: 0o600 });
    try {
      const up = await this.uploadFile(options, localTmp, remoteTmp, timeoutMs);
      if (!up.ok) return { ok: false, message: `Falha ao enviar arquivo ao servidor: ${up.message}` };
      const dir = remotePath.slice(0, remotePath.lastIndexOf('/'));
      const mv = await this.runCommand(
        options,
        `sudo mkdir -p ${dir} && sudo mv ${remoteTmp} ${remotePath} && sudo chmod ${mode} ${remotePath}`,
        20_000,
      );
      if (!mv.ok) return { ok: false, message: `Falha ao gravar ${remotePath}: ${mv.stderr || mv.message}` };
      return { ok: true as const };
    } finally {
      await fs.unlink(localTmp).catch(() => undefined);
    }
  }

  /**
   * Roda UM comando com PTY interativo, sem abrir um shell de login primeiro
   * — usado por todo terminal web (SSH do servidor, console de banco,
   * terminal de container): um shell de login de verdade faz o sshd imprimir
   * o banner de boas-vindas do host (MOTD, updates disponíveis etc.), e no
   * caso do terminal de container ainda deixaria, ao sair do container, cair
   * de volta num shell do host por trás dele. Passar o comando já pronto (que
   * pode ser só `bash -l`) evita os dois problemas.
   */
  execPty(options: SshConnectOptions, command: string, timeoutMs = 15_000): Promise<{ conn: Client; stream: ClientChannel }> {
    return new Promise((resolve, reject) => {
      const conn = new Client();
      let settled = false;
      conn
        .on('ready', () => {
          conn.exec(command, { pty: { term: 'xterm-256color' } }, (err, stream) => {
            if (err) {
              settled = true;
              conn.end();
              reject(err);
              return;
            }
            settled = true;
            resolve({ conn, stream });
          });
        })
        .on('error', (err) => {
          if (!settled) reject(err);
        })
        .connect({
          host: options.host,
          port: options.port,
          username: options.username,
          password: options.password,
          privateKey: options.privateKey,
          readyTimeout: timeoutMs,
          // Sem isso, uma sessão parada (ninguém digitando por um tempo) fica
          // sujeita ao timeout de conexão ociosa de qualquer proxy no caminho
          // (Traefik/Cloudflare) — a sessão cai sozinha no meio do uso, sem
          // nenhum erro real do lado do SSH. Manda um keepalive a cada 15s
          // pra manter o caminho "quente".
          keepaliveInterval: 15_000,
          keepaliveCountMax: 4,
        });
    });
  }
}
