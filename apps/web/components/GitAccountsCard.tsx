'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { Alert } from './Alert';
import { ConfirmModal } from './Modal';
import { IconGithub, IconPlus, IconTrash } from './icons';
import { SettingsEmpty, SettingsSection, SettingsSkeleton } from './SettingsSection';

interface GitAccount {
  id: string;
  label: string;
  host: string;
  username: string | null;
  authMethod: string;
  tokenHint: string | null;
  githubAppSlug: string | null;
}

const HOSTS = ['github.com', 'gitlab.com', 'bitbucket.org', 'codeberg.org'];

/** Monta e submete um form escondido — é assim que o GitHub exige receber
 * o manifest de um App novo (POST de verdade, o JSON não cabe numa query
 * string). Navega a aba inteira pra fora do Velix. */
function submitManifestForm(targetUrl: string, manifest: unknown) {
  const form = document.createElement('form');
  form.method = 'POST';
  form.action = targetUrl;
  const input = document.createElement('input');
  input.type = 'hidden';
  input.name = 'manifest';
  input.value = JSON.stringify(manifest);
  form.appendChild(input);
  document.body.appendChild(form);
  form.submit();
}

/**
 * Contas de forja usadas para clonar repositórios privados.
 *
 * Duas formas de conectar: colar um token de acesso (qualquer serviço) ou,
 * só para o GitHub, "Conectar com GitHub" — o Velix registra um GitHub App
 * novo (fluxo de manifest) e o usuário só aprova do lado do GitHub, sem
 * gerar token nenhum à mão. O token/credencial real nunca volta em nenhuma
 * resposta da API — contas de token mostram só os 4 últimos caracteres,
 * contas de App mostram o nome do App. Não há edição por isso mesmo: para
 * trocar, remove-se a conta e reconecta-se.
 */
export function GitAccountsCard() {
  const [accounts, setAccounts] = useState<GitAccount[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [saving, setSaving] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [removing, setRemoving] = useState<GitAccount | null>(null);

  const [label, setLabel] = useState('');
  const [host, setHost] = useState('github.com');
  const [username, setUsername] = useState('');
  const [token, setToken] = useState('');

  function load() {
    apiFetch<GitAccount[]>('/git-accounts')
      .then(setAccounts)
      .catch((e) => setError(e instanceof Error ? e.message : 'Falha ao carregar'));
  }

  useEffect(load, []);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await apiFetch('/git-accounts', {
        method: 'POST',
        body: JSON.stringify({ label: label.trim(), host, username: username.trim() || undefined, token: token.trim() }),
      });
      setAdding(false);
      setLabel('');
      setUsername('');
      setToken('');
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao salvar a conta');
    } finally {
      setSaving(false);
    }
  }

  async function handleConnectGitHub() {
    if (!label.trim()) {
      setError('Dê um nome para identificar esta conta antes de conectar');
      return;
    }
    setConnecting(true);
    setError(null);
    try {
      const { manifest, targetUrl } = await apiFetch<{ manifest: unknown; targetUrl: string }>('/git-accounts/github/manifest', {
        method: 'POST',
        body: JSON.stringify({ label: label.trim() }),
      });
      submitManifestForm(targetUrl, manifest);
      // A partir daqui o navegador já está saindo pro GitHub — não há mais
      // nada pra fazer nesta aba.
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao iniciar a conexão com o GitHub');
      setConnecting(false);
    }
  }

  async function handleRemove() {
    if (!removing) return;
    try {
      await apiFetch(`/git-accounts/${removing.id}`, { method: 'DELETE' });
      setRemoving(null);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao remover');
    }
  }

  const isGitHub = host === 'github.com';

  return (
    <SettingsSection
      icon={IconGithub}
      tone="violet"
      title="Contas de repositório"
      description="Usadas para clonar repositórios privados ao implantar do GitHub, GitLab, Bitbucket ou Codeberg."
      actions={
        !adding && (
          <button onClick={() => setAdding(true)} className="btn-secondary flex items-center justify-center gap-1.5 px-3 py-2 text-xs">
            <IconPlus className="h-3.5 w-3.5" aria-hidden />
            Adicionar conta
          </button>
        )
      }
    >
      {error && <Alert variant="error">{error}</Alert>}

      {adding && (
        <div className="form-box">
          <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">Nova conta</p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="field-label">Nome</span>
              <input required value={label} onChange={(e) => setLabel(e.target.value)} className="input" placeholder="Minha conta pessoal" />
            </label>
            <label className="block">
              <span className="field-label">Serviço</span>
              <select value={host} onChange={(e) => setHost(e.target.value)} className="input">
                {HOSTS.map((h) => (
                  <option key={h} value={h}>
                    {h}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {isGitHub ? (
            <div>
              <p className="mb-3 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                O Velix registra um GitHub App só pra essa conexão — você aprova do lado do GitHub e escolhe quais
                repositórios liberar, sem gerar token nenhum à mão. Entre na sua conta do GitHub neste navegador antes de
                clicar: se o GitHub pedir login no meio do caminho, o formulário chega vazio — é só voltar aqui e clicar de novo.
              </p>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setAdding(false)}
                  className="btn-ghost px-3 py-2 text-xs"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={handleConnectGitHub}
                  disabled={connecting}
                  className="btn-primary flex items-center gap-1.5 px-3.5 py-2 text-xs"
                >
                  <IconGithub className="h-3.5 w-3.5" aria-hidden />
                  {connecting ? 'Redirecionando...' : 'Conectar com GitHub'}
                </button>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSave} className="space-y-3">
              <label className="block">
                <span className="field-label">Usuário (opcional)</span>
                <input value={username} onChange={(e) => setUsername(e.target.value)} className="input" placeholder="seu-usuario" />
              </label>

              <label className="block">
                <span className="field-label">Token de acesso</span>
                <input required type="password" value={token} onChange={(e) => setToken(e.target.value)} className="input" placeholder="ghp_..." />
                <span className="field-hint">
                  Crie um token com permissão apenas de <strong>leitura de repositórios</strong>. Ele é guardado cifrado, nunca
                  volta em nenhuma resposta da API e é removido dos logs de implantação.
                </span>
              </label>

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setAdding(false)}
                  className="btn-ghost px-3 py-2 text-xs"
                >
                  Cancelar
                </button>
                <button type="submit" disabled={saving} className="btn-primary px-3.5 py-2 text-xs">
                  {saving ? 'Salvando...' : 'Salvar conta'}
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {!accounts && !error && <SettingsSkeleton rows={2} />}

      {accounts && accounts.length > 0 && (
        <div className="list-box">
          {accounts.map((a) => (
            <div key={a.id} className="flex items-center gap-3 px-3.5 py-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-slate-900 text-white dark:bg-white dark:text-slate-900">
                <IconGithub className="h-4 w-4" aria-hidden />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-slate-800 dark:text-slate-100">{a.label}</p>
                <p className="truncate text-xs text-slate-500 dark:text-slate-400">
                  {a.host}
                  {a.username ? ` · ${a.username}` : ''}
                  {a.authMethod === 'github_app' ? ` · App conectado${a.githubAppSlug ? ` (${a.githubAppSlug})` : ''}` : ` · token ····${a.tokenHint}`}
                </p>
              </div>
              <button onClick={() => setRemoving(a)} aria-label={`Remover ${a.label}`} className="icon-btn-danger">
                <IconTrash className="h-4 w-4" aria-hidden />
              </button>
            </div>
          ))}
        </div>
      )}

      {accounts && accounts.length === 0 && !adding && (
        <SettingsEmpty icon={IconGithub} title="Nenhuma conta salva" description="Repositórios públicos não precisam de token. Conecte uma conta para implantar repositórios privados." />
      )}

      {removing && (
        <ConfirmModal
          title="Remover conta"
          message={`Remover "${removing.label}"? As aplicações que usam esta conta continuam rodando, mas param de conseguir clonar o repositório em novas implantações.`}
          confirmLabel="Remover"
          danger
          onConfirm={handleRemove}
          onCancel={() => setRemoving(null)}
        />
      )}
    </SettingsSection>
  );
}
