/**
 * Entrega o commit implantado pro próprio app: `SOURCE_COMMIT` (mesmo nome do
 * Coolify e afins) vira argumento do build e variável de ambiente da imagem.
 * Fica na imagem — e não no docker-compose — pra valer também no rollback que
 * só reaproveita a imagem `sha-…` daquele commit, sem build nenhum.
 */
const SHA = /^[0-9a-f]{7,40}$/;

/** Sufixo do comando de build: `--build-arg` no Dockerfile, `--env` no Nixpacks. */
export function commitBuildFlag(sha: string | null | undefined, method: 'dockerfile' | 'nixpacks'): string {
  if (!sha || !SHA.test(sha)) return '';
  return method === 'nixpacks' ? ` --env SOURCE_COMMIT=${sha}` : ` --build-arg SOURCE_COMMIT=${sha}`;
}

/**
 * Camada extra (só metadado, segundos) por cima da imagem recém-construída:
 * ENV SOURCE_COMMIT + o label OCI de revisão. Sem SHA válido, nada a fazer.
 */
export function stampCommitCommand(image: string, sha: string | null | undefined): string | null {
  if (!sha || !SHA.test(sha) || !/^[a-z0-9][a-z0-9._\/-]*(:[A-Za-z0-9._-]+)?$/.test(image)) return null;
  return `printf 'FROM %s\\nENV SOURCE_COMMIT=%s\\nLABEL org.opencontainers.image.revision=%s\\n' ${image} ${sha} ${sha} | sudo docker build -q -t ${image} -`;
}
