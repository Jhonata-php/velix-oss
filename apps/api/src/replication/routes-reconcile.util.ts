import { createHash } from 'crypto';

/** Arquivos de rota de domínio no Traefik se chamam `<id do domínio>.yml`. */
export const ROUTE_FILE_RE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.yml$/;

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/**
 * O que fazer na pasta de rotas de um servidor pra ela bater com o cadastro:
 * grava a rota de cada domínio dos projetos que rodam ali (faltando ou
 * diferente) e apaga as de domínio que sumiu ou cujo projeto roda no outro
 * servidor. Domínios avulsos (sem projeto) deste servidor não são tocados.
 */
export function planRouteReconcile(input: {
  existing: Map<string, string>; // id → sha256 do conteúdo no servidor
  expected: Map<string, string>; // id → conteúdo certo
  standalone: Set<string>; // ids de domínios sem projeto, deste servidor
}): { write: string[]; remove: string[] } {
  const write = [...input.expected].filter(([id, content]) => input.existing.get(id) !== sha256(content)).map(([id]) => id);
  const remove = [...input.existing.keys()].filter((id) => !input.expected.has(id) && !input.standalone.has(id));
  return { write, remove };
}

/** Saída de `for f in *.yml; do echo "$f $(sha256sum < $f)"; done` → id → hash. */
export function parseRouteListing(out: string): Map<string, string> {
  const m = new Map<string, string>();
  for (const line of out.split('\n')) {
    const [file, hash] = line.trim().split(/\s+/);
    const id = file?.match(ROUTE_FILE_RE)?.[1];
    if (id && hash) m.set(id, hash);
  }
  return m;
}
