import { shellSingleQuote } from '../database/mysql.util';

/** known_hosts do root: o ciclo de replicação e o vigia rodam como root (systemd). */
export const ROOT_KNOWN_HOSTS = '/root/.ssh/known_hosts';

/** Lê as host keys do sshd do par — rodado pelo SSH do próprio painel nele. */
export const READ_HOST_KEYS_COMMAND = 'cat /etc/ssh/ssh_host_*_key.pub 2>/dev/null || true';

/** "tipo chave" de cada host key válida (sem o comentário). */
export function parseHostKeys(out: string): string[] {
  const keys = new Set<string>();
  for (const line of out.split('\n')) {
    const m = line.trim().match(/^((?:ssh-|ecdsa-|sk-)[A-Za-z0-9@.-]+) ([A-Za-z0-9+/]+={0,2})(?:\s|$)/);
    if (m) keys.add(`${m[1]} ${m[2]}`);
  }
  return Array.from(keys).sort();
}

/**
 * Troca no known_hosts do nó a host key guardada pro par pela atual. Os ssh
 * entre nós usam `StrictHostKeyChecking=accept-new`: servidor excluído e
 * recadastrado no mesmo IP (máquina reinstalada) tem host key nova, e a velha
 * guardada travava replicação e vigia pra sempre ("Host key ... has changed").
 * A chave vem do sshd do par pelo SSH do painel, não de um keyscan às cegas.
 * Sem chave lida não mexe em nada.
 */
export function pinHostKeysCommand(host: string, port: number, keys: string[], file = ROOT_KNOWN_HOSTS): string | null {
  if (!host || keys.length === 0) return null;
  const id = port === 22 ? host : `[${host}]:${port}`;
  const dir = file.replace(/\/[^/]+$/, '');
  return [
    `sudo mkdir -p ${shellSingleQuote(dir)} && sudo chmod 700 ${shellSingleQuote(dir)} && sudo touch ${shellSingleQuote(file)}`,
    `sudo ssh-keygen -R ${shellSingleQuote(id)} -f ${shellSingleQuote(file)} >/dev/null 2>&1; sudo rm -f ${shellSingleQuote(`${file}.old`)}`,
    `printf '%s\\n' ${keys.map((k) => shellSingleQuote(`${id} ${k}`)).join(' ')} | sudo tee -a ${shellSingleQuote(file)} >/dev/null`,
  ].join('\n');
}
