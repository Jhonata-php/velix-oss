'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { relativeTime } from '@/lib/relativeTime';
import { useAutoRefresh } from '@/lib/useAutoRefresh';
import { Alert } from './Alert';
import { Modal, ConfirmModal } from './Modal';
import { Checkbox } from './Checkbox';
import { IconPlus, IconPlay, IconTrash, IconPencil, IconClock } from './icons';
import { fmtDateTime } from '@/lib/time';

interface Task {
  id: string;
  name: string;
  schedule: string;
  scheduleText: string;
  command: string;
  enabled: boolean;
  timeoutSec: number;
  lastRunAt: string | null;
  lastStatus: 'SUCCESS' | 'ERROR' | 'RUNNING' | null;
  lastExitCode: number | null;
  lastDurationMs: number | null;
  lastOutput: string | null;
  nextRunAt: string | null;
  running: boolean;
}

const PRESETS = [
  { label: 'A cada 5 min', value: '*/5 * * * *' },
  { label: 'De hora em hora', value: '0 * * * *' },
  { label: 'Todo dia 03:00', value: '0 3 * * *' },
  { label: 'Dias úteis 09:00', value: '0 9 * * 1-5' },
  { label: 'Todo domingo 04:00', value: '0 4 * * 0' },
];

function until(iso: string) {
  const min = Math.round((new Date(iso).getTime() - Date.now()) / 60_000);
  if (min <= 0) return 'agora';
  if (min < 60) return `em ${min} min`;
  const h = Math.round(min / 60);
  return h < 24 ? `em ${h} h` : `em ${Math.round(h / 24)} d`;
}

/** Aba "Tarefas": comandos agendados (cron) rodando dentro do container. */
export function ScheduledTasksTab({ applicationId, serviceName }: { applicationId: string; serviceName: string }) {
  const base = `/applications/${applicationId}/services/${encodeURIComponent(serviceName)}/tasks`;
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Task | 'new' | null>(null);
  const [removing, setRemoving] = useState<Task | null>(null);
  const [outputOf, setOutputOf] = useState<Task | null>(null);

  function load() {
    apiFetch<Task[]>(base)
      .then((t) => {
        setTasks(t);
        setError(null);
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Falha ao carregar tarefas'));
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(load, [base]);
  useAutoRefresh(load, tasks?.some((t) => t.running || t.lastStatus === 'RUNNING') ? 3_000 : 20_000);

  async function runNow(t: Task) {
    try {
      await apiFetch(`/scheduled-tasks/${t.id}/run`, { method: 'POST' });
      setTimeout(load, 800);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao rodar');
    }
  }

  async function toggle(t: Task) {
    try {
      await apiFetch(`/scheduled-tasks/${t.id}`, { method: 'PATCH', body: JSON.stringify({ enabled: !t.enabled }) });
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao alterar');
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-slate-500">Comandos que rodam sozinhos dentro deste container, no horário escolhido.</p>
        <button onClick={() => setEditing('new')} className="btn-primary flex items-center gap-1.5 px-3 py-2 text-sm">
          <IconPlus className="h-4 w-4" /> Nova tarefa
        </button>
      </div>

      {error && <Alert variant="error">{error}</Alert>}

      {tasks === null ? (
        <div className="card h-24 animate-pulse" />
      ) : tasks.length === 0 ? (
        <div className="card flex flex-col items-center gap-2 px-4 py-10 text-center">
          <span className="flex h-10 w-10 items-center justify-center rounded-full bg-slate-100 text-slate-400 dark:bg-slate-800">
            <IconClock className="h-5 w-5" />
          </span>
          <p className="text-sm font-medium text-slate-600 dark:text-slate-300">Nenhuma tarefa agendada</p>
          <p className="max-w-sm text-xs text-slate-400">Ex.: limpar cache toda noite, gerar relatório às 8h, rodar <code>php artisan schedule:run</code> a cada minuto.</p>
        </div>
      ) : (
        <div className="card divide-y divide-slate-100 overflow-hidden dark:divide-slate-800">
          {tasks.map((t) => {
            const status = t.running || t.lastStatus === 'RUNNING' ? 'RUNNING' : t.lastStatus;
            return (
              <div key={t.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <span
                  className={`h-2 w-2 shrink-0 rounded-full ${
                    status === 'RUNNING' ? 'animate-pulse bg-sky-400' : status === 'SUCCESS' ? 'bg-emerald-500' : status === 'ERROR' ? 'bg-red-500' : 'bg-slate-300 dark:bg-slate-600'
                  }`}
                />
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 text-sm font-medium text-slate-800 dark:text-slate-100">
                    {t.name}
                    {!t.enabled && <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-normal text-slate-500 dark:bg-slate-800">pausada</span>}
                  </p>
                  <p className="truncate font-mono text-[11px] text-slate-400" title={t.command}>
                    {t.command}
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500">
                    {t.scheduleText}
                    {t.nextRunAt && ` · próxima ${until(t.nextRunAt)}`}
                    {t.lastRunAt && (
                      <>
                        {' · '}
                        <button onClick={() => setOutputOf(t)} className={`underline-offset-2 hover:underline ${status === 'ERROR' ? 'text-red-500' : ''}`}>
                          {status === 'RUNNING' ? 'rodando agora' : `última ${relativeTime(t.lastRunAt)} ${status === 'ERROR' ? '(falhou)' : '(ok)'}`}
                        </button>
                      </>
                    )}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button onClick={() => runNow(t)} disabled={status === 'RUNNING'} className="btn-ghost flex items-center gap-1 px-2 py-1.5 text-xs" title="Rodar agora">
                    <IconPlay className="h-3.5 w-3.5" /> Rodar
                  </button>
                  <button onClick={() => toggle(t)} className="btn-ghost px-2 py-1.5 text-xs">
                    {t.enabled ? 'Pausar' : 'Ativar'}
                  </button>
                  <button onClick={() => setEditing(t)} className="btn-ghost p-1.5" title="Editar">
                    <IconPencil className="h-3.5 w-3.5" />
                  </button>
                  <button onClick={() => setRemoving(t)} className="btn-ghost p-1.5 text-red-500" title="Remover">
                    <IconTrash className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {editing && (
        <TaskForm
          base={base}
          task={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            load();
          }}
        />
      )}

      {removing && (
        <ConfirmModal
          title="Remover tarefa"
          message={`Remover "${removing.name}"? Ela para de rodar na hora.`}
          confirmLabel="Remover"
          danger
          onConfirm={async () => {
            await apiFetch(`/scheduled-tasks/${removing.id}`, { method: 'DELETE' }).catch(() => undefined);
            setRemoving(null);
            load();
          }}
          onCancel={() => setRemoving(null)}
        />
      )}

      {outputOf && (
        <Modal title={`Última execução — ${outputOf.name}`} onClose={() => setOutputOf(null)} maxWidth="max-w-2xl">
          <p className="mb-2 text-xs text-slate-500">
            {outputOf.lastRunAt && fmtDateTime(outputOf.lastRunAt)}
            {outputOf.lastDurationMs != null && ` · ${(outputOf.lastDurationMs / 1000).toFixed(1)} s`}
            {outputOf.lastExitCode != null && ` · código de saída ${outputOf.lastExitCode}`}
          </p>
          <pre className="max-h-[50vh] overflow-auto whitespace-pre-wrap break-all rounded-lg bg-slate-950 p-3 font-mono text-xs text-slate-200">
            {outputOf.lastOutput?.trim() || '(sem saída)'}
          </pre>
        </Modal>
      )}
    </div>
  );
}

function TaskForm({ base, task, onClose, onSaved }: { base: string; task: Task | null; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(task?.name ?? '');
  const [schedule, setSchedule] = useState(task?.schedule ?? '0 3 * * *');
  const [command, setCommand] = useState(task?.command ?? '');
  const [enabled, setEnabled] = useState(task?.enabled ?? true);
  const [timeoutMin, setTimeoutMin] = useState(String(Math.round((task?.timeoutSec ?? 1800) / 60)));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setSaving(true);
    setError(null);
    const body = JSON.stringify({ name, schedule, command, enabled, timeoutSec: Math.max(10, Math.round(Number(timeoutMin) * 60) || 1800) });
    try {
      if (task) await apiFetch(`/scheduled-tasks/${task.id}`, { method: 'PATCH', body });
      else await apiFetch(base, { method: 'POST', body });
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao salvar');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal title={task ? 'Editar tarefa' : 'Nova tarefa agendada'} onClose={onClose} maxWidth="max-w-lg">
      <div className="space-y-3 text-sm">
        {error && <Alert variant="error">{error}</Alert>}
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">Nome</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Limpar cache" className="input" autoFocus />
        </label>
        <div>
          <span className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">Quando</span>
          <div className="mb-2 flex flex-wrap gap-1.5">
            {PRESETS.map((p) => (
              <button
                key={p.value}
                type="button"
                onClick={() => setSchedule(p.value)}
                className={`rounded-full px-2.5 py-1 text-xs transition ${
                  schedule === p.value ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
          <input value={schedule} onChange={(e) => setSchedule(e.target.value)} className="input font-mono text-xs" />
          <p className="mt-1 text-[11px] text-slate-400">Formato cron: minuto hora dia mês dia-da-semana (horário do servidor do painel).</p>
        </div>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">Comando (roda dentro do container)</span>
          <textarea value={command} onChange={(e) => setCommand(e.target.value)} rows={3} placeholder="php artisan cache:clear" className="input resize-none font-mono text-xs" />
        </label>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">Tempo máximo (min)</span>
            <input type="number" min={1} value={timeoutMin} onChange={(e) => setTimeoutMin(e.target.value)} className="input w-28" />
          </label>
          <Checkbox checked={enabled} onChange={setEnabled} label="Ativa" />
        </div>
        <div className="flex justify-end gap-2 pt-1">
          <button onClick={onClose} className="btn-ghost px-4 py-2 text-sm">
            Cancelar
          </button>
          <button onClick={save} disabled={saving || !name.trim() || !command.trim()} className="btn-primary px-4 py-2 text-sm">
            {saving ? 'Salvando...' : 'Salvar'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
