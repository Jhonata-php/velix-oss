/** Funções puras do painel de saúde — ver overview.util.spec.ts. */

export type Severity = 'critical' | 'warning';

export interface AttentionItem {
  severity: Severity;
  kind: 'server' | 'disk' | 'project' | 'domain' | 'replication' | 'backup' | 'deploy';
  title: string;
  detail: string | null;
  href: string;
  at: string | null;
}

export interface OverviewInput {
  servers: { id: string; name: string; status: string; metrics: { diskPercent?: string | null } | null }[];
  projects: { id: string; name: string; status: string; lastError: string | null }[];
  domains: {
    hostname: string;
    status: string;
    lastError: string | null;
    applicationId: string | null;
    probeFailures?: number;
    lastProbeError?: string | null;
    downSince?: Date | null;
    /** Dias até o certificado HTTPS vencer (negativo = já venceu). */
    certDaysLeft?: number | null;
  }[];
  mirrors: { sourceServerId: string; sourceName: string; targetName: string; health: string; lastSyncError: string | null; lastSyncAt: Date | null }[];
  failedBackups: { label: string; error: string | null; at: Date; href: string }[];
  failedDeploys: { applicationId: string; projectName: string; error: string | null; at: Date }[];
}

export function diskNumber(p: string | null | undefined): number | null {
  const n = Number(String(p ?? '').replace('%', ''));
  return p != null && Number.isFinite(n) ? n : null;
}

/**
 * Lista do "precisa de atenção", críticos primeiro. Cada item aponta pra tela
 * onde se resolve — o dashboard antigo só dizia "3 precisam de atenção" sem
 * dizer quais nem por quê.
 */
export function buildAttention(input: OverviewInput): AttentionItem[] {
  const out: AttentionItem[] = [];
  for (const s of input.servers) {
    if (s.status === 'OFFLINE' || s.status === 'ERROR') {
      out.push({ severity: 'critical', kind: 'server', title: `${s.name} está ${s.status === 'OFFLINE' ? 'offline' : 'com erro'}`, detail: 'O painel não consegue falar com este servidor por SSH.', href: `/servers/${s.id}`, at: null });
      continue;
    }
    const disk = diskNumber(s.metrics?.diskPercent);
    if (disk !== null && disk >= 85) {
      out.push({ severity: disk >= 95 ? 'critical' : 'warning', kind: 'disk', title: `Disco de ${s.name} em ${disk}%`, detail: 'Rode a limpeza de disco ou aumente o volume.', href: `/servers/${s.id}`, at: null });
    }
  }
  for (const m of input.mirrors) {
    if (m.health === 'ERROR' || m.health === 'DEGRADED') {
      out.push({
        severity: m.health === 'ERROR' ? 'critical' : 'warning',
        kind: 'replication',
        title: `Replicação ${m.sourceName} → ${m.targetName} ${m.health === 'ERROR' ? 'com erro' : 'com falhas'}`,
        detail: m.lastSyncError,
        href: `/servers/${m.sourceServerId}`,
        at: m.lastSyncAt?.toISOString() ?? null,
      });
    }
  }
  for (const p of input.projects) {
    if (p.status === 'ERROR') out.push({ severity: 'critical', kind: 'project', title: `Projeto ${p.name} com erro`, detail: p.lastError, href: `/projects/${p.id}`, at: null });
  }
  for (const d of input.failedDeploys) {
    out.push({ severity: 'warning', kind: 'deploy', title: `Deploy de ${d.projectName} falhou`, detail: d.error, href: `/projects/${d.applicationId}`, at: d.at.toISOString() });
  }
  for (const d of input.domains) {
    if ((d.probeFailures ?? 0) >= 3) {
      out.push({
        severity: 'critical',
        kind: 'domain',
        title: `Site fora do ar: ${d.hostname}`,
        detail: d.lastProbeError ?? 'sem resposta',
        href: d.applicationId ? `/projects/${d.applicationId}` : '/servers',
        at: d.downSince?.toISOString() ?? null,
      });
      continue;
    }
    if (d.status === 'ERROR') out.push({ severity: 'warning', kind: 'domain', title: `Domínio ${d.hostname} com problema`, detail: d.lastError, href: d.applicationId ? `/projects/${d.applicationId}` : '/servers', at: null });
    if (d.certDaysLeft != null && d.certDaysLeft < 14) {
      out.push({
        severity: d.certDaysLeft < 0 ? 'critical' : 'warning',
        kind: 'domain',
        title: d.certDaysLeft < 0 ? `Certificado HTTPS vencido: ${d.hostname}` : `Certificado HTTPS vence em ${d.certDaysLeft} dia(s): ${d.hostname}`,
        detail: 'A renovação automática do Let\'s Encrypt não está funcionando — confira se o DNS ainda aponta para o servidor.',
        href: d.applicationId ? `/projects/${d.applicationId}` : '/servers',
        at: null,
      });
    }
  }
  for (const b of input.failedBackups) {
    out.push({ severity: 'warning', kind: 'backup', title: `Backup falhou: ${b.label}`, detail: b.error, href: b.href, at: b.at.toISOString() });
  }
  return out.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'critical' ? -1 : 1));
}

/** Nota geral de saúde: 'ok' sem pendências, senão a pior severidade. */
export function overallHealth(items: AttentionItem[]): 'ok' | Severity {
  if (items.some((i) => i.severity === 'critical')) return 'critical';
  return items.length > 0 ? 'warning' : 'ok';
}

const OP_LABELS: Record<string, string> = {
  'docker-install': 'Instalou o Docker',
  'docker-uninstall': 'Removeu o Docker',
  'traefik-install': 'Instalou o Traefik',
  'traefik-uninstall': 'Removeu o Traefik',
  'server-prepare': 'Preparou o servidor',
  'service-deploy': 'Implantou serviço do catálogo',
  'service-deploy-git': 'Implantou do repositório',
  'service-redeploy-git': 'Reimplantou do repositório',
  'service-rollback-git': 'Voltou para uma versão anterior (rollback)',
  'service-add': 'Adicionou serviço',
  'service-move': 'Moveu serviço entre projetos',
  'service-db-import': 'Importou banco de dados',
  'database-backup-run': 'Rodou backup de banco',
  'volume-backup-run': 'Rodou backup de volume',
  'updates-install': 'Instalou atualizações do sistema',
  'mysql-install': 'Instalou MySQL',
  'service-replication-migrate': 'Alterou a replicação de um serviço',
  'server-mirror-enable': 'Ativou a replicação do servidor',
  'server-mirror-sync': 'Sincronizou a replicação',
  'server-optimize-databases': 'Ajustou os bancos do cluster',
  'replication-restore': 'Restaurou um projeto pela máquina do tempo',
  'panel-standby-prepare': 'Preparou o painel reserva',
  'server-mirror-promote': 'Promoveu o standby (failover)',
  'cluster-move-app': 'Mudou um projeto de servidor',
  'cluster-enable': 'Ativou o cluster',
};

export function opLabel(op: string): string {
  return OP_LABELS[op] ?? op;
}

const AUTH_LABELS: Record<string, string> = {
  LOGIN_SUCCESS: 'Entrou no painel',
  LOGIN_FAILED: 'Tentativa de login falhou',
  PASSWORD_CHANGED: 'Trocou a senha',
  PROFILE_UPDATED: 'Editou o perfil',
  PASSWORD_RESET_COMPLETED: 'Redefiniu a senha',
  PASSWORD_RECOVERY_REQUESTED: 'Pediu recuperação de senha',
  LOGOUT: 'Saiu do painel',
  LOGOUT_ALL: 'Encerrou todas as sessões',
  SESSION_REVOKED: 'Encerrou uma sessão',
  TOTP_ENABLED: 'Ativou a verificação em duas etapas',
  TOTP_DISABLED: 'Desativou a verificação em duas etapas',
  TOTP_RECOVERY_USED: 'Usou um código de recuperação',
  ACCOUNT_LOCKED: 'Conta bloqueada por tentativas',
  RATE_LIMIT_BLOCKED: 'Bloqueado por excesso de tentativas',
  USER_CREATED: 'Criou um usuário',
  USER_ROLE_CHANGED: 'Mudou o perfil de um usuário',
  USER_REMOVED: 'Removeu um usuário',
  API_TOKEN_CREATED: 'Criou um token de IA',
  API_TOKEN_REVOKED: 'Revogou um token de IA',
  OAUTH_AUTHORIZED: 'Conectou um assistente de IA',
};

export function auditLabel(event: string, metadata: Record<string, unknown> | null): string {
  if (event === 'OPERATION' && typeof metadata?.op === 'string') return opLabel(metadata.op);
  if (event === 'ACTION' && typeof metadata?.label === 'string') return metadata.label;
  return AUTH_LABELS[event] ?? event;
}
