'use client';

import { useEffect, useState } from 'react';
import { apiFetch, getUser } from '@/lib/api';
import { isNativeApp, postToNative } from '@/lib/nativeApp';
import { fmtDateTime } from '@/lib/time';
import { relativeTime } from '@/lib/relativeTime';
import { Alert } from './Alert';
import { ConfirmModal } from './Modal';
import { IconCheck, IconCopy, IconExternalLink, IconKey, IconLink, IconPlus, IconShare, IconTrash, IconZap } from './icons';
import { SettingsEmpty, SettingsSection, SettingsSkeleton } from './SettingsSection';

interface ApiToken {
  id: string;
  name: string;
  prefix: string;
  scope: 'read' | 'write';
  createdAt: string;
  lastUsedAt: string | null;
  /** "oauth" = conectado pelo login no navegador; "manual" = token criado aqui. */
  via?: 'oauth' | 'manual';
}

function mcpUrl() {
  return typeof window === 'undefined' ? '/api/mcp' : `${window.location.origin}/api/mcp`;
}

/** Deeplink de instalação de MCP do Cursor: config em base64 (só a URL — o login vem depois). */
function cursorInstallLink(url: string) {
  return `cursor://anysphere.cursor-deeplink/mcp/install?name=velix&config=${encodeURIComponent(btoa(JSON.stringify({ url })))}`;
}

/** Copiar que funciona também em http sem domínio e no WebView do app (sem navigator.clipboard). */
async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* cai no plano B */
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  area.setSelectionRange(0, text.length);
  const ok = document.execCommand('copy');
  area.remove();
  return ok;
}

function CopyButton({ text, label = 'Copiar', className = 'btn-ghost px-2 py-1 text-xs' }: { text: string; label?: string; className?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        void copyText(text).then((ok) => {
          if (!ok) return;
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        });
      }}
      className={`flex shrink-0 items-center justify-center gap-1 ${className}`}
    >
      {done ? <IconCheck className="h-3.5 w-3.5" aria-hidden /> : <IconCopy className="h-3.5 w-3.5" aria-hidden />}
      {done ? 'Copiado' : label}
    </button>
  );
}

/** Web Share API quando existe; no app do Velix, a folha de compartilhar nativa. Sem nenhum dos dois, some. */
function ShareButton({ text, title }: { text: string; title: string }) {
  const [mode, setMode] = useState<'web' | 'native' | null>(null);
  useEffect(() => {
    if (typeof navigator.share === 'function') setMode('web');
    else if (isNativeApp()) setMode('native');
  }, []);
  if (!mode) return null;
  return (
    <button
      type="button"
      onClick={() => {
        if (mode === 'web') void navigator.share({ title, text }).catch(() => undefined);
        else postToNative({ type: 'share', text });
      }}
      className="btn-secondary flex shrink-0 items-center justify-center gap-1.5 px-3 py-2 text-xs"
    >
      <IconShare className="h-3.5 w-3.5" aria-hidden />
      Compartilhar
    </button>
  );
}

function Code({ code }: { code: string }) {
  return (
    <div className="relative">
      <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-xl bg-slate-950 p-3.5 pr-20 font-mono text-[12px] leading-relaxed text-slate-100">{code}</pre>
      <div className="absolute right-1.5 top-1.5 [&_button]:text-slate-300 [&_button:hover]:bg-white/10">
        <CopyButton text={code} />
      </div>
    </div>
  );
}

function Steps({ items }: { items: React.ReactNode[] }) {
  return (
    <ol className="space-y-1.5 text-[13px] leading-relaxed text-slate-600 dark:text-slate-300">
      {items.map((item, i) => (
        <li key={i} className="flex gap-2.5">
          <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-indigo-500/10 text-[11px] font-semibold text-indigo-600 dark:text-indigo-300">
            {i + 1}
          </span>
          <span className="min-w-0">{item}</span>
        </li>
      ))}
    </ol>
  );
}

const B = ({ children }: { children: React.ReactNode }) => <strong className="font-medium text-slate-800 dark:text-slate-100">{children}</strong>;

/** Como conectar cada cliente só com a URL — o login (OAuth) o próprio cliente abre no navegador. */
function ConnectGuides({ url }: { url: string }) {
  const guides = [
    {
      key: 'claude',
      label: 'Claude',
      body: (
        <>
          <Steps
            items={[
              <>
                No <B>claude.ai</B> (vale o navegador do celular) ou no <B>Claude Desktop</B>: <B>Configurações → Conectores</B>.
              </>,
              <>
                <B>Adicionar conector personalizado</B>, nome “Velix”, e cole o endereço acima.
              </>,
              <>
                Toque em <B>Conectar</B>: abre esta tela de login do Velix, você escolhe a permissão e pronto.
              </>,
            ]}
          />
          <p className="field-hint">Conectado no claude.ai, ele aparece também no app do Claude no celular. Conectores personalizados dependem do plano do Claude.</p>
        </>
      ),
    },
    {
      key: 'code',
      label: 'Claude Code',
      body: (
        <>
          <Code code={`claude mcp add --transport http velix ${url}`} />
          <p className="field-hint">
            Depois, dentro do Claude Code, rode <code className="font-mono">/mcp</code>, escolha <B>velix</B> e <B>Autenticar</B> — o navegador abre no login do
            Velix.
          </p>
        </>
      ),
    },
    {
      key: 'codex',
      label: 'Codex',
      body: (
        <>
          <Code code={`codex mcp add velix --url ${url}\ncodex mcp login velix`} />
          <p className="field-hint">O segundo comando abre o navegador no login do Velix.</p>
        </>
      ),
    },
    {
      key: 'cursor',
      label: 'Cursor',
      body: (
        <>
          <a href={cursorInstallLink(url)} className="btn-primary inline-flex w-full items-center justify-center gap-1.5 px-3.5 py-2.5 text-sm sm:w-auto">
            <IconExternalLink className="h-4 w-4" aria-hidden />
            Conectar com o Cursor
          </a>
          <p className="field-hint">
            Abre o Cursor (no computador onde ele está instalado) já com o Velix; clique em <B>Install</B> e depois em <B>Connect</B> para entrar. Ou cole no
            <code className="font-mono"> mcp.json</code>:
          </p>
          <Code code={JSON.stringify({ mcpServers: { velix: { url } } }, null, 2)} />
        </>
      ),
    },
  ];
  const [tab, setTab] = useState(guides[0].key);
  const current = guides.find((g) => g.key === tab) ?? guides[0];
  return (
    <div className="space-y-3">
      <div className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-0.5" role="tablist">
        {guides.map((g) => (
          <button
            key={g.key}
            type="button"
            role="tab"
            aria-selected={g.key === tab}
            onClick={() => setTab(g.key)}
            className={`shrink-0 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              g.key === tab
                ? 'bg-indigo-500/10 text-indigo-700 dark:text-indigo-300'
                : 'text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800'
            }`}
          >
            {g.label}
          </button>
        ))}
      </div>
      <div className="space-y-2.5">{current.body}</div>
    </div>
  );
}

/** Pra cliente sem login pelo navegador: o mesmo endereço com o token no cabeçalho. */
function tokenSnippets(token: string) {
  const url = mcpUrl();
  return [
    { key: 'claude', label: 'Claude Code', code: `claude mcp add --transport http velix ${url} --header "Authorization: Bearer ${token}"` },
    { key: 'codex', label: 'Codex', code: `export VELIX_TOKEN=${token}\ncodex mcp add velix --url ${url} --bearer-token-env-var VELIX_TOKEN` },
    { key: 'json', label: 'Outros (JSON)', code: JSON.stringify({ mcpServers: { velix: { url, headers: { Authorization: `Bearer ${token}` } } } }, null, 2) },
  ];
}

function TokenInstructions({ token }: { token: string }) {
  const list = tokenSnippets(token);
  const [tab, setTab] = useState(list[0].key);
  const current = list.find((s) => s.key === tab) ?? list[0];
  return (
    <div className="space-y-2">
      <div className="-mx-1 flex gap-1 overflow-x-auto px-1" role="tablist">
        {list.map((s) => (
          <button
            key={s.key}
            type="button"
            role="tab"
            aria-selected={s.key === tab}
            onClick={() => setTab(s.key)}
            className={`shrink-0 rounded-lg px-2.5 py-1 text-xs font-medium transition ${
              s.key === tab
                ? 'bg-indigo-500/10 text-indigo-700 dark:text-indigo-300'
                : 'text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800'
            }`}
          >
            {s.label}
          </button>
        ))}
      </div>
      <Code code={current.code} />
    </div>
  );
}

/**
 * Assistentes de IA (Claude, Codex, Cursor) usando o Velix pelo MCP (/api/mcp).
 * O jeito normal é só colar a URL: o assistente abre o navegador, a pessoa
 * entra no painel e escolhe a permissão (OAuth — app/oauth/authorize). Token
 * manual continua aqui pra cliente sem login pelo navegador. Conexões e
 * tokens ficam na mesma lista: agem com o papel atual da pessoa, só valem no
 * MCP e tudo que fazem vai pro histórico com o nome da conexão.
 */
export function ApiTokensCard() {
  const [tokens, setTokens] = useState<ApiToken[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [saving, setSaving] = useState(false);
  const [revoking, setRevoking] = useState<ApiToken | null>(null);
  const [name, setName] = useState('');
  const [scope, setScope] = useState<'read' | 'write'>('read');
  const [created, setCreated] = useState<(ApiToken & { token: string }) | null>(null);
  const [url, setUrl] = useState('/api/mcp');
  const canWrite = (getUser()?.role ?? 'viewer') !== 'viewer';

  function load() {
    apiFetch<ApiToken[]>('/api-tokens')
      .then(setTokens)
      .catch((e) => setError(e instanceof Error ? e.message : 'Falha ao carregar'));
  }

  useEffect(load, []);
  useEffect(() => setUrl(mcpUrl()), []);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const row = await apiFetch<ApiToken & { token: string }>('/api-tokens', { method: 'POST', body: JSON.stringify({ name: name.trim(), scope }) });
      setCreated(row);
      setAdding(false);
      setName('');
      setScope('read');
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao criar o token');
    } finally {
      setSaving(false);
    }
  }

  async function handleRevoke() {
    if (!revoking) return;
    try {
      await apiFetch(`/api-tokens/${revoking.id}`, { method: 'DELETE' });
      if (created?.id === revoking.id) setCreated(null);
      setRevoking(null);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao revogar');
    }
  }

  return (
    <>
      <SettingsSection
        icon={IconLink}
        tone="indigo"
        title="Conectar um assistente"
        description="Cole este endereço no Claude, no Codex ou no Cursor. Ele abre o navegador, você entra no Velix e escolhe o que o assistente pode fazer — sem copiar token."
      >
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <code className="min-w-0 flex-1 select-all break-all rounded-xl border border-slate-200 bg-white px-3 py-2.5 font-mono text-[13px] text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
            {url}
          </code>
          <div className="flex gap-2">
            <CopyButton text={url} className="btn-secondary flex-1 px-3 py-2 text-xs sm:flex-none" />
            <ShareButton text={url} title="Endereço do MCP do Velix" />
          </div>
        </div>
        <ConnectGuides url={url} />
        <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
          Depois de conectar, peça algo como “quais servidores estão com disco alto?” ou “por que o deploy da loja falhou?”. As ações pedem confirmação no
          próprio assistente e aparecem na Atividade como “Via IA (nome da conexão)”.
        </p>
      </SettingsSection>

      <SettingsSection
        icon={IconZap}
        tone="slate"
        title="Conexões e tokens"
        description="Quem tem acesso pelo MCP. Cada conexão age com o seu perfil; revogar corta o acesso na hora."
        actions={
          !adding && (
            <button onClick={() => setAdding(true)} className="btn-secondary flex items-center justify-center gap-1.5 px-3 py-2 text-xs">
              <IconPlus className="h-3.5 w-3.5" aria-hidden />
              Token manual
            </button>
          )
        }
      >
        {error && <Alert variant="error">{error}</Alert>}

        {created && (
          <div className="form-box space-y-3">
            <Alert variant="success">
              Token <strong>{created.name}</strong> criado. Copie agora — ele não aparece de novo.
            </Alert>
            <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-900">
              <code className="min-w-0 flex-1 break-all font-mono text-[12px] text-slate-800 dark:text-slate-100">{created.token}</code>
              <CopyButton text={created.token} />
            </div>
            <p className="text-sm font-medium text-slate-800 dark:text-slate-100">Usar o token</p>
            <TokenInstructions token={created.token} />
            <div className="flex justify-end">
              <button type="button" onClick={() => setCreated(null)} className="btn-ghost px-3 py-2 text-xs">
                Já copiei
              </button>
            </div>
          </div>
        )}

        {adding && (
          <form onSubmit={handleCreate} className="form-box space-y-3">
            <div>
              <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">Novo token manual</p>
              <p className="text-xs text-slate-500 dark:text-slate-400">Só pra cliente que não abre o login pelo navegador — os outros conectam só com o endereço acima.</p>
            </div>
            <label className="block">
              <span className="field-label">Nome</span>
              <input required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} className="input" placeholder="Script de monitoramento" />
              <span className="field-hint">Aparece no histórico em tudo que for feito com este token.</span>
            </label>
            <fieldset className="space-y-2">
              <span className="field-label">Permissão</span>
              <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
                <input type="radio" name="scope" checked={scope === 'read'} onChange={() => setScope('read')} className="mt-0.5" />
                <span>
                  <span className="block text-sm font-medium text-slate-800 dark:text-slate-100">Só leitura</span>
                  <span className="block text-xs text-slate-500 dark:text-slate-400">Servidores, projetos, logs, alertas, cluster, deploys e versão.</span>
                </span>
              </label>
              <label
                className={`flex items-start gap-2.5 rounded-xl border border-slate-200 p-3 dark:border-slate-700 ${canWrite ? 'cursor-pointer' : 'cursor-not-allowed opacity-50'}`}
              >
                <input type="radio" name="scope" disabled={!canWrite} checked={scope === 'write'} onChange={() => setScope('write')} className="mt-0.5" />
                <span>
                  <span className="block text-sm font-medium text-slate-800 dark:text-slate-100">Leitura e ações</span>
                  <span className="block text-xs text-slate-500 dark:text-slate-400">
                    Também reinicia serviço, faz redeploy, roda backup e pede atualização do Velix. Nada de terminal ou SSH.
                    {!canWrite && ' Seu perfil é só de leitura.'}
                  </span>
                </span>
              </label>
            </fieldset>
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button type="button" onClick={() => setAdding(false)} className="btn-ghost px-3 py-2.5 text-xs sm:py-2">
                Cancelar
              </button>
              <button type="submit" disabled={saving} className="btn-primary px-3.5 py-2.5 text-xs sm:py-2">
                {saving ? 'Criando...' : 'Criar token'}
              </button>
            </div>
          </form>
        )}

        {!tokens && !error && <SettingsSkeleton rows={2} />}

        {tokens && tokens.length > 0 && (
          <div className="list-box">
            {tokens.map((t) => (
              <div key={t.id} className="flex items-center gap-3 px-3.5 py-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-400">
                  {t.via === 'oauth' ? <IconLink className="h-4 w-4" aria-hidden /> : <IconKey className="h-4 w-4" aria-hidden />}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-slate-800 dark:text-slate-100">{t.name}</p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                    <span
                      className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                        t.scope === 'write' ? 'bg-amber-500/10 text-amber-700 dark:text-amber-400' : 'bg-slate-500/10 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {t.scope === 'write' ? 'leitura e ações' : 'só leitura'}
                    </span>
                    <span>{t.via === 'oauth' ? 'login no navegador' : <span className="font-mono">{t.prefix}…</span>}</span>
                    <span aria-hidden>·</span>
                    <span>{fmtDateTime(t.createdAt, { dateStyle: 'short' })}</span>
                    <span aria-hidden>·</span>
                    <span>{t.lastUsedAt ? `usado ${relativeTime(t.lastUsedAt)}` : 'nunca usado'}</span>
                  </p>
                </div>
                <button onClick={() => setRevoking(t)} aria-label={`Revogar ${t.name}`} className="icon-btn-danger">
                  <IconTrash className="h-4 w-4" aria-hidden />
                </button>
              </div>
            ))}
          </div>
        )}

        {tokens && tokens.length === 0 && !adding && !created && (
          <SettingsEmpty icon={IconZap} title="Nenhuma conexão" description="Cole o endereço acima num assistente — a conexão aparece aqui depois do login." />
        )}

        {revoking && (
          <ConfirmModal
            title={revoking.via === 'oauth' ? 'Desconectar' : 'Revogar token'}
            message={`Revogar "${revoking.name}"? O assistente perde o acesso na hora${revoking.via === 'oauth' ? ' e precisa entrar de novo pelo navegador' : ''}.`}
            confirmLabel="Revogar"
            danger
            onConfirm={handleRevoke}
            onCancel={() => setRevoking(null)}
          />
        )}
      </SettingsSection>
    </>
  );
}
