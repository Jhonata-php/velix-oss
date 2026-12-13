/**
 * Dependências entre projetos do mesmo servidor: um projeto que fala com o
 * container de outro pelo nome (`postgre_db:5432`, `DB_HOST=mysql_db`) só
 * funciona com os dois no MESMO servidor — a rede do Docker não atravessa
 * servidores. Mudar só um deles de servidor quebra o outro (o strix no NS2
 * sem o postgre_db, que ficou no NS1).
 */
export interface AppForDeps {
  id: string;
  /** compose(s), variáveis e segredos — onde o nome do outro container aparece */
  texts: string[];
  containers: string[];
}

function mentions(text: string, name: string): boolean {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^A-Za-z0-9_.-])${esc}([^A-Za-z0-9_-]|$)`).test(text);
}

/** De quem cada projeto depende (id → ids). */
export function directDependencies(apps: AppForDeps[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const a of apps) {
    const deps = new Set<string>();
    const text = a.texts.join('\n');
    for (const b of apps) {
      if (b.id === a.id) continue;
      if (b.containers.some((c) => c && mentions(text, c))) deps.add(b.id);
    }
    out.set(a.id, deps);
  }
  return out;
}

/**
 * Projetos que precisam mudar JUNTO com `id` (ele incluso), em ordem de
 * subida: quem é usado pelos outros (bancos) primeiro.
 */
export function moveGroup(id: string, deps: Map<string, Set<string>>): string[] {
  const linked = new Map<string, Set<string>>();
  const link = (a: string, b: string) => {
    if (!linked.has(a)) linked.set(a, new Set());
    linked.get(a)!.add(b);
  };
  for (const [a, ds] of deps) {
    if (!linked.has(a)) linked.set(a, new Set());
    for (const b of ds) {
      link(a, b);
      link(b, a);
    }
  }
  const group = new Set<string>([id]);
  const stack = [id];
  while (stack.length) {
    for (const n of linked.get(stack.pop()!) ?? []) {
      if (!group.has(n)) {
        group.add(n);
        stack.push(n);
      }
    }
  }
  // ordem: dependências antes de quem depende (ciclo cai na ordem estável)
  const ordered: string[] = [];
  const seen = new Set<string>();
  const visit = (n: string, path: Set<string>) => {
    if (seen.has(n) || path.has(n)) return;
    path.add(n);
    for (const d of deps.get(n) ?? []) if (group.has(d)) visit(d, path);
    path.delete(n);
    seen.add(n);
    ordered.push(n);
  };
  for (const n of Array.from(group).sort()) visit(n, new Set());
  return ordered;
}
