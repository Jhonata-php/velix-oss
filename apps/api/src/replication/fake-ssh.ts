/**
 * Dublê do SshService pros self-checks de replicação — sem framework de mock.
 * Grava cada comando e devolve resultados enfileirados (ou ok:true por padrão).
 */
export interface RecordedCall {
  command: string;
}

export class FakeSsh {
  calls: RecordedCall[] = [];
  /** Conteúdo dos arquivos gravados — `calls` só guarda o caminho. */
  writes: Array<{ path: string; content: string }> = [];
  nextResults: Array<{ ok: boolean; stdout?: string; stderr?: string }> = [];

  async runCommand(_opts: unknown, command: string, _timeoutMs?: number, _onChunk?: (c: string) => void) {
    this.calls.push({ command });
    const r = this.nextResults.shift() ?? { ok: true, stdout: '' };
    return { ok: r.ok, stdout: r.stdout ?? '', stderr: r.stderr ?? '', message: '' };
  }

  async writeRemoteFile(_opts: unknown, remotePath: string, content: string, _mode?: string) {
    this.calls.push({ command: `writeRemoteFile ${remotePath}` });
    this.writes.push({ path: remotePath, content });
    return { ok: true as const };
  }

  cmds(): string[] {
    return this.calls.map((c) => c.command);
  }
}
