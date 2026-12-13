/**
 * Caminhos e nomes da replicação e do vigia nos servidores, num lugar só.
 *
 * `VELIX_REPL_NS` (só para testes) troca TODOS por uma variante isolada —
 * outra imagem btrfs, outros scripts, outras units systemd — pra exercitar o
 * código de verdade em servidores de produção sem encostar na replicação nem
 * no vigia reais. Em produção fica vazio e os nomes são os de sempre.
 */
const NS = (process.env.VELIX_REPL_NS ?? '').replace(/[^a-z0-9]/g, '');
const sfx = NS ? `-${NS}` : '';

export const REPL_NAMESPACE = NS;
export const REPL_MOUNT = `/var/lib/velix/repl${sfx}`;
export const REPL_IMAGE = `/var/lib/velix/repl${sfx}.img`;
export const REPL_LIVE_ROOT = `${REPL_MOUNT}/@live`;
export const REPL_KEY = `${REPL_MOUNT}/.ssh/id_ed25519`;
export const RECEIVE_WRAPPER_PATH = `/usr/local/bin/velix-repl${sfx}-receive`;
export const CYCLE_SCRIPT_PATH = `/usr/local/bin/velix-repl${sfx}-cycle.sh`;
export const REPL_UNIT = `velix-repl${sfx}`;
/** Máquina do tempo (ver time-machine.util.ts). */
export const TM_SCRIPT_PATH = `/usr/local/bin/velix-repl${sfx}-tm.sh`;

/** Vigia do cluster (ver node-agent.template.ts). */
export const NODE_DIR = `/var/lib/velix/node${sfx}`;
export const NODE_AGENT_PATH = `/usr/local/bin/velix-node${sfx}`;
export const NODE_RPC_PATH = `/usr/local/bin/velix-node${sfx}-rpc`;
export const NODE_UNIT = `velix-node${sfx}`;
export const NODE_CONF = `/etc/velix/node${sfx}.env`;
export const NODE_KEY = `${NODE_DIR}/.ssh/id_ed25519`;
