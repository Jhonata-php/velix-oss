'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { useAutoRefresh } from '@/lib/useAutoRefresh';
import { fmtDateTime } from '@/lib/time';
import { relativeTime } from '@/lib/relativeTime';
import { Alert } from './Alert';
import { IconWrench, IconCheckCircle, IconAlertTriangle, IconClock } from './icons';
import { SettingsEmpty, SettingsRow, SettingsSection, Switch } from './SettingsSection';

type RuleMode = 'fix' | 'notify' | 'off';

interface Settings {
  enabled: boolean;
  window: { start: string; end: string };
  maxAttempts: number;
  rules: Record<string, RuleMode>;
}

interface RuleInfo {
  key: string;
  label: string;
  fix: string;
  risk: 'safe' | 'maintenance';
}

interface Problem {
  key: string;
  rule: string;
  title: string;
  detail: string;
  firstSeenAt: string;
  attempts: number;
  nextAttemptAt: string | null;
  gaveUpAt: string | null;
  lastError: string | null;
  waiting: string | null;
  alert: boolean;
}

interface HealEvent {
  id: string;
  at: string;
  rule: string;
  title: string;
  outcome: 'fixed' | 'failed' | 'gave-up' | 'detected';
  detail: string;
  attempt: number;
  trigger: 'auto' | 'manual';
  serverName: string | null;
}

interface Overview {
  settings: Settings;
  rules: RuleInfo[];
  problems: Problem[];
  events: HealEvent[];
}

const MODES: { key: RuleMode; label: string }[] = [
  { key: 'fix', label: 'Consertar' },
  { key: 'notify', label: 'Só avisar' },
  { key: 'off', label: 'Desligado' },
];

const OUTCOME: Record<HealEvent['outcome'], { label: string; tone: string; icon: typeof IconCheckCircle }> = {
  fixed: { label: 'Consertou', tone: 'text-emerald-600 dark:text-emerald-400', icon: IconCheckCircle },
  failed: { label: 'Tentativa falhou', tone: 'text-amber-600 dark:text-amber-400', icon: IconAlertTriangle },
  'gave-up': { label: 'Desistiu — alerta aberto', tone: 'text-red-600 dark:text-red-400', icon: IconAlertTriangle },
  detected: { label: 'Avisou', tone: 'text-sky-600 dark:text-sky-400', icon: IconClock },
};

const hhmm = (iso: string) => fmtDateTime(iso, { hour: '2-digit', minute: '2-digit' });
const dayTime = (iso: string) => fmtDateTime(iso, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

/**
 * Configurações → Auto-correção. O painel já detecta estes problemas (checklist
 * "Pronto para failover?", conferência da cópia, rotas...); aqui se escolhe o
 * que ele conserta sozinho, o que só avisa, e quando pode mexer no que para
 * algo (janela de manutenção). Embaixo, o que ele fez.
 */
export function AutoHealCard() {
  const [data, setData] = useState<Overview | null>(null);
  const [draft, setDraft] = useState<Settings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [fixing, setFixing] = useState<string | null>(null);

  function load() {
    apiFetch<Overview>('/auto-heal?limit=60')
      .then((d) => {
        setData(d);
        setDraft((cur) => cur ?? d.settings);
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Falha ao carregar'));
  }
  useEffect(load, []);
  useAutoRefresh(load, 30_000);

  const dirty = !!data && !!draft && JSON.stringify(draft) !== JSON.stringify(data.settings);

  async function save() {
    if (!draft) return;
    setSaving(true);
    setError(null);
    try {
      const s = await apiFetch<Settings>('/auto-heal/settings', { method: 'PUT', body: JSON.stringify(draft) });
      setDraft(s);
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao salvar');
    } finally {
      setSaving(false);
    }
  }

  async function fixNow(p: Problem) {
    setFixing(p.key);
    setError(null);
    try {
      // ajuste de banco e deploy levam minutos
      const r = await apiFetch<{ ok: boolean; error?: string }>(`/auto-heal/problems/${encodeURIComponent(p.key)}/fix`, { method: 'POST' }, 1_800_000);
      if (!r.ok) setError(`Não resolveu: ${r.error ?? 'veja a linha do tempo'}`);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao consertar');
    } finally {
      setFixing(null);
    }
  }

  const ruleLabel = (k: string) => data?.rules.find((r) => r.key === k)?.label ?? k;

  return (
    <>
      <SettingsSection
        icon={IconWrench}
        tone="emerald"
        title="Consertos automáticos"
        description={
          <>
            Quando o Velix detecta um problema que tem conserto seguro e conhecido, ele conserta sozinho, confere, registra e avisa. No máximo{' '}
            {draft?.maxAttempts ?? 3} tentativas por problema, com intervalo crescente — depois para e abre o alerta normal. Não mexe em servidor com
            operação em andamento nem durante uma troca do cluster.
          </>
        }
        footer={
          <>
            {saved && <span className="text-xs text-emerald-600 dark:text-emerald-400">Salvo</span>}
            <button onClick={save} disabled={saving || !dirty} className="btn-primary px-4 py-2 text-sm">
              {saving ? 'Salvando...' : 'Salvar'}
            </button>
          </>
        }
      >
        {error && <Alert variant="error">{error}</Alert>}
        {draft && data ? (
          <>
            <div className="list-box">
              <SettingsRow title="Auto-correção" description={draft.enabled ? 'Ligada — cada regra abaixo diz o que fazer' : 'Desligada — o Velix só detecta, sem consertar nem avisar por aqui'}>
                <Switch on={draft.enabled} onChange={(v) => setDraft({ ...draft, enabled: v })} label="Auto-correção" />
              </SettingsRow>
              <SettingsRow
                stack
                title="Janela de manutenção"
                description="O que para algo ou mexe em dado (ex.: ajustar um banco) só roda nesse horário, no fuso do painel — fora dele, só com Consertar agora."
              >
                <input
                  type="time"
                  value={draft.window.start}
                  onChange={(e) => setDraft({ ...draft, window: { ...draft.window, start: e.target.value } })}
                  aria-label="Início da janela de manutenção"
                  className="input h-9 w-28"
                />
                <span className="text-xs text-slate-400">até</span>
                <input
                  type="time"
                  value={draft.window.end}
                  onChange={(e) => setDraft({ ...draft, window: { ...draft.window, end: e.target.value } })}
                  aria-label="Fim da janela de manutenção"
                  className="input h-9 w-28"
                />
              </SettingsRow>
              <SettingsRow title="Tentativas por problema" description="Depois disso o Velix para e deixa o alerta aberto">
                <select
                  value={draft.maxAttempts}
                  onChange={(e) => setDraft({ ...draft, maxAttempts: Number(e.target.value) })}
                  aria-label="Tentativas por problema"
                  className="input h-9 w-20"
                >
                  {[1, 2, 3, 4, 5].map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </SettingsRow>
            </div>

            <div className="list-box">
              {data.rules.map((r) => (
                <SettingsRow
                  key={r.key}
                  stack
                  title={
                    <span className="flex flex-wrap items-center gap-2">
                      {r.label}
                      {r.risk === 'maintenance' && (
                        <span className="rounded-full bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-400">
                          na janela {draft.window.start}–{draft.window.end}
                        </span>
                      )}
                    </span>
                  }
                  description={r.fix}
                >
                  <div role="radiogroup" aria-label={r.label} className={`inline-flex rounded-lg bg-slate-100 p-0.5 dark:bg-slate-800 ${draft.enabled ? '' : 'opacity-50'}`}>
                    {MODES.map((m) => {
                      const on = draft.rules[r.key] === m.key;
                      return (
                        <button
                          key={m.key}
                          type="button"
                          role="radio"
                          aria-checked={on}
                          disabled={!draft.enabled}
                          onClick={() => setDraft({ ...draft, rules: { ...draft.rules, [r.key]: m.key } })}
                          className={`focus-ring whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition ${
                            on ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-950 dark:text-white' : 'text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200'
                          }`}
                        >
                          {m.label}
                        </button>
                      );
                    })}
                  </div>
                </SettingsRow>
              ))}
            </div>
          </>
        ) : (
          !error && <p className="text-sm text-slate-400">Carregando...</p>
        )}
      </SettingsSection>

      {data && data.problems.length > 0 && (
        <SettingsSection icon={IconAlertTriangle} tone="amber" title="Acompanhando agora" description="Problemas detectados que ainda não foram resolvidos.">
          <ul className="divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200 dark:divide-slate-800 dark:border-slate-700">
            {data.problems.map((p) => (
              <li key={p.key} className="flex flex-col gap-2 px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0 text-xs">
                  <p className="text-sm font-medium text-slate-800 dark:text-slate-100">{p.title}</p>
                  <p className="mt-0.5 break-words text-slate-500 dark:text-slate-400">{p.detail}</p>
                  <p className={`mt-0.5 ${p.gaveUpAt ? 'text-red-500' : 'text-slate-400'}`}>
                    {[p.waiting, p.attempts ? `${p.attempts} tentativa(s)` : null, p.lastError ? `último erro: ${p.lastError}` : null, `visto ${relativeTime(p.firstSeenAt)}`]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                </div>
                <button onClick={() => fixNow(p)} disabled={fixing !== null} className="btn-secondary shrink-0 px-3 py-2 text-xs">
                  {fixing === p.key ? 'Consertando...' : 'Consertar agora'}
                </button>
              </li>
            ))}
          </ul>
        </SettingsSection>
      )}

      <SettingsSection icon={IconClock} tone="slate" title="O que o Velix consertou" description="Linha do tempo dos últimos 30 dias — também no Histórico, nas notificações e no MCP.">
        {!data ? null : data.events.length === 0 ? (
          <SettingsEmpty icon={IconWrench} title="Nada consertado ainda" description="Quando o Velix consertar algo sozinho, aparece aqui com o horário." />
        ) : (
          <ol className="relative space-y-3 border-l border-slate-200 pl-4 dark:border-slate-700">
            {data.events.map((e) => {
              const o = OUTCOME[e.outcome] ?? OUTCOME.detected;
              return (
                <li key={e.id} className="relative text-xs">
                  <span className={`absolute -left-[23px] top-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-white dark:bg-slate-950 ${o.tone}`}>
                    <o.icon className="h-3.5 w-3.5" />
                  </span>
                  <p className="text-sm text-slate-800 dark:text-slate-100">
                    <span className={`font-medium ${o.tone}`}>{e.outcome === 'fixed' ? `O Velix consertou às ${hhmm(e.at)}` : `${o.label} às ${hhmm(e.at)}`}</span>
                    {' · '}
                    {e.title}
                  </p>
                  <p className="mt-0.5 break-words text-slate-500 dark:text-slate-400">
                    {[dayTime(e.at), ruleLabel(e.rule), e.detail || null, e.attempt > 1 ? `tentativa ${e.attempt}` : null, e.trigger === 'manual' ? 'pedido na tela' : null]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                </li>
              );
            })}
          </ol>
        )}
      </SettingsSection>
    </>
  );
}
