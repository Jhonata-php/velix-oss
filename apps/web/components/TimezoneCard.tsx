'use client';

import { useEffect, useMemo, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { setPanelTimeZone } from '@/lib/time';
import { Alert } from './Alert';
import { IconClock } from './icons';
import { SettingsSection } from './SettingsSection';

const BRASIL = ['America/Sao_Paulo', 'America/Manaus', 'America/Cuiaba', 'America/Belem', 'America/Fortaleza', 'America/Recife', 'America/Bahia', 'America/Rio_Branco', 'America/Noronha'];

function label(tz: string) {
  const off = new Intl.DateTimeFormat('pt-BR', { timeZone: tz, timeZoneName: 'shortOffset' }).formatToParts().find((p) => p.type === 'timeZoneName')?.value ?? '';
  return `${tz.replace(/_/g, ' ')} (${off.replace('GMT', 'UTC')})`;
}

/** Fuso horário do painel: horas na tela, nos avisos e nos agendamentos (backup, limpeza, tarefas). */
export function TimezoneCard() {
  const [tz, setTz] = useState('America/Sao_Paulo');
  const [saved, setSaved] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const all = useMemo(() => (Intl as unknown as { supportedValuesOf(k: string): string[] }).supportedValuesOf('timeZone').filter((z) => !BRASIL.includes(z)), []);

  useEffect(() => {
    apiFetch<{ timeZone: string }>('/settings/timezone')
      .then((r) => {
        setTz(r.timeZone);
        setSaved(r.timeZone);
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Falha ao carregar'));
  }, []);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const r = await apiFetch<{ timeZone: string }>('/settings/timezone', { method: 'PUT', body: JSON.stringify({ timeZone: tz }) });
      setPanelTimeZone(r.timeZone);
      setSaved(r.timeZone);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao salvar');
    } finally {
      setSaving(false);
    }
  }

  const now = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: tz });

  return (
    <SettingsSection
      icon={IconClock}
      tone="sky"
      title="Fuso horário"
      description="Usado nos horários da tela, nas notificações e nos agendamentos (backups, limpeza e tarefas)."
      badge={<span className="rounded-full bg-slate-100 px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums text-slate-600 dark:bg-slate-800 dark:text-slate-300">agora {now}</span>}
      footer={
        <button onClick={save} disabled={saving || tz === saved} className="btn-primary px-4 py-2 text-sm">
          {saving ? 'Salvando…' : 'Salvar'}
        </button>
      }
    >
      {error && <Alert variant="error">{error}</Alert>}
      <label className="block">
        <span className="field-label">Fuso do painel</span>
        <select value={tz} onChange={(e) => setTz(e.target.value)} className="input">
          <optgroup label="Brasil">
            {BRASIL.map((z) => (
              <option key={z} value={z}>
                {label(z)}
              </option>
            ))}
          </optgroup>
          <optgroup label="Outros">
            {all.map((z) => (
              <option key={z} value={z}>
                {label(z)}
              </option>
            ))}
          </optgroup>
        </select>
      </label>
    </SettingsSection>
  );
}
