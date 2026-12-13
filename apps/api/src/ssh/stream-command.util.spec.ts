/** Self-check: npx ts-node src/ssh/stream-command.util.spec.ts */
import assert from 'node:assert';
import { spawn } from 'node:child_process';
import { killOnDisconnect, ORPHAN_STREAMS_CLEANUP_COMMAND } from './stream-command.util';

/** Roda o embrulho num bash de verdade, com a entrada padrão fazendo o papel
 * da conexão SSH: fechar a entrada = conexão caiu. */
function run(command: string, closeStdinAfterMs?: number) {
  return new Promise<{ code: number | null; out: string; ms: number }>((resolve) => {
    const started = Date.now();
    const child = spawn('bash', ['-c', command], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    if (closeStdinAfterMs !== undefined) setTimeout(() => child.stdin.end(), closeStdinAfterMs);
    child.on('close', (code) => resolve({ code, out, ms: Date.now() - started }));
  });
}

(async () => {
  const killed = await run(killOnDisconnect('sleep 30; echo nunca'), 300);
  assert.ok(killed.ms < 5_000, `conexão fechou → comando morre (levou ${killed.ms} ms)`);
  assert.ok(!killed.out.includes('nunca'));

  const done = await run(killOnDisconnect("echo 'oi'; exit 3"));
  assert.equal(done.out.trim(), 'oi', 'comando que termina sozinho repassa a saída');
  assert.equal(done.code, 3, 'e o código de saída');

  assert.ok(killOnDisconnect('sleep 1', 7200.9).includes('timeout 7200 bash -c'), 'teto em segundos inteiros');

  for (const piece of ['sudo docker logs --tail 200 -f ', 'sudo docker events --format', '= "1"', 'orphans-killed=']) {
    assert.ok(ORPHAN_STREAMS_CLEANUP_COMMAND.includes(piece), `faxina mira só streams do Velix com pai = PID 1 (${piece})`);
  }
  console.log('stream-command self-check OK');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
