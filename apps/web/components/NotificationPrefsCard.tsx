'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { Alert } from './Alert';
import { SettingsSection, SettingsSkeleton, Switch } from './SettingsSection';
import { IconBell } from './icons';

interface Category {
  key: string;
  label: string;
  group: string;
  enabled: boolean;
}

/**
 * Quais avisos ESTE usuário recebe no celular (app do Velix), no painel
 * instalado e no navegador. Salva na hora, a cada chave.
 */
interface TestResult {
  appDevices: string[];
  appSent: number;
  appVia: 'local' | 'cloud' | null;
  appError: string | null;
  appRemoved?: number;
  browsers: number;
}

export function NotificationPrefsCard() {
  const [cats, setCats] = useState<Category[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [test, setTest] = useState<TestResult | null>(null);

  async function sendTest() {
    setTesting(true);
    setTest(null);
    try {
      setTest(await apiFetch<TestResult>('/push/preferences/test', { method: 'POST' }));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao enviar o teste');
    } finally {
      setTesting(false);
    }
  }

  useEffect(() => {
    apiFetch<{ categories: Category[] }>('/push/preferences')
      .then((r) => setCats(r.categories))
      .catch((e) => setError(e instanceof Error ? e.message : 'Falha ao carregar'));
  }, []);

  async function toggle(key: string, enabled: boolean) {
    setCats((c) => c?.map((x) => (x.key === key ? { ...x, enabled } : x)) ?? null);
    try {
      const r = await apiFetch<{ categories: Category[] }>('/push/preferences', { method: 'PUT', body: JSON.stringify({ enabled: { [key]: enabled } }) });
      setCats(r.categories);
      setError(null);
    } catch (e) {
      setCats((c) => c?.map((x) => (x.key === key ? { ...x, enabled: !enabled } : x)) ?? null);
      setError(e instanceof Error ? e.message : 'Falha ao salvar');
    }
  }

  const groups = cats ? Array.from(new Set(cats.map((c) => c.group))) : [];

  return (
    <SettingsSection
      icon={IconBell}
      tone="amber"
      title="O que você quer receber"
      description="Vale para o app do Velix no celular, o painel instalado e as notificações do navegador — só para a sua conta. Discord, Telegram e webhook continuam recebendo todos os alertas."
      actions={
        <button type="button" onClick={sendTest} disabled={testing} className="btn-secondary px-3 py-2 text-xs">
          {testing ? 'Enviando…' : 'Enviar notificação de teste'}
        </button>
      }
    >
      {error && <Alert variant="error">{error}</Alert>}
      {test && <TestReport result={test} />}
      {!cats ? (
        !error && <SettingsSkeleton rows={3} />
      ) : (
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
          {groups.map((g) => (
            <div key={g}>
              <p className="section-label mb-2 px-1">{g}</p>
              <ul className="list-box">
                {cats
                  .filter((c) => c.group === g)
                  .map((c) => (
                    <li key={c.key} className="flex items-center justify-between gap-3 px-3.5 py-3">
                      <span className="text-sm text-slate-700 dark:text-slate-200">{c.label}</span>
                      <Switch on={c.enabled} onChange={(v) => toggle(c.key, v)} label={c.label} />
                    </li>
                  ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </SettingsSection>
  );
}

/** Explica o resultado do teste em português claro — principalmente o que
 * fazer quando nada chegou. */
function TestReport({ result: r }: { result: TestResult }) {
  const ios = r.appDevices.filter((p) => p === 'ios').length;
  const android = r.appDevices.filter((p) => p === 'android').length;
  const devicesText = [ios ? `${ios} iPhone${ios > 1 ? 's' : ''}` : '', android ? `${android} Android` : ''].filter(Boolean).join(' e ');
  const lines: { ok: boolean; text: string }[] = [];
  if (r.appDevices.length === 0) {
    lines.push({ ok: false, text: 'Nenhum celular com o app do Velix está registrado na sua conta. Abra o app, entre neste painel (QR code em Mais → App móvel) e permita as notificações.' });
  } else if (r.appError) {
    lines.push({ ok: false, text: `App (${devicesText}): não enviado — ${r.appError}` });
  } else {
    lines.push({
      ok: true,
      text: `App: o Firebase aceitou para ${r.appSent} de ${r.appDevices.length} aparelho(s)${r.appVia === 'cloud' ? ', pelo Velix Cloud' : ''}. Deve chegar em alguns segundos.`,
    });
  }
  if (r.appRemoved) {
    lines.push({ ok: true, text: `${r.appRemoved} registro(s) antigo(s) de aparelho (de reinstalações) foram limpos.` });
  }
  lines.push(
    r.browsers > 0
      ? { ok: true, text: `Navegador / painel instalado: enviado para ${r.browsers} ${r.browsers === 1 ? 'aparelho' : 'aparelhos'}.` }
      : { ok: false, text: 'Navegador: nenhum ativado (ative no cartão de cima, se quiser receber também por aqui).' },
  );
  return (
    <ul className="space-y-1.5 rounded-xl border border-slate-200 bg-slate-50/60 p-3.5 text-sm dark:border-slate-700 dark:bg-white/[0.02]">
      {lines.map((l) => (
        <li key={l.text} className="flex gap-2">
          <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${l.ok ? 'bg-emerald-500' : 'bg-amber-500'}`} />
          <span className="text-slate-600 dark:text-slate-300">{l.text}</span>
        </li>
      ))}
    </ul>
  );
}
