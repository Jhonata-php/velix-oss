'use client';

import { useState } from 'react';
import { apiFetch, getUser, setUser, type StoredUser } from '@/lib/api';
import { Alert } from './Alert';
import { Modal } from './Modal';

/** Avisa o resto da tela (avatar do topo, menu) que o perfil mudou. */
export const PROFILE_UPDATED_EVENT = 'velix-profile-updated';

/**
 * Nome e e-mail da própria conta. Trocar o e-mail (que é o login) pede a senha
 * atual — o campo só aparece quando o e-mail muda.
 */
export function EditProfileModal({ onClose }: { onClose: () => void }) {
  const current = getUser();
  const [name, setName] = useState(current?.name ?? '');
  const [email, setEmail] = useState(current?.email ?? '');
  const [password, setPassword] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const emailChanged = !!current && email.trim().toLowerCase() !== current.email.toLowerCase();

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const me = await apiFetch<StoredUser>('/auth/me', {
        method: 'PATCH',
        body: JSON.stringify({ name: name.trim(), email: email.trim(), ...(emailChanged ? { currentPassword: password } : {}) }),
      });
      setUser(me);
      window.dispatchEvent(new CustomEvent(PROFILE_UPDATED_EVENT, { detail: me }));
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível salvar.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal title="Editar perfil" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <div className="flex items-center gap-3">
          <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-indigo-500 to-violet-600 text-xl font-semibold text-white">
            {(name.trim() || '?').charAt(0).toUpperCase()}
          </span>
          <p className="text-xs text-slate-500 dark:text-slate-400">A inicial do nome vira a sua foto no painel e no app.</p>
        </div>
        {error && <Alert variant="error">{error}</Alert>}
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-slate-500 dark:text-slate-400">Nome</span>
          <input className="input" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} required autoComplete="name" />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-slate-500 dark:text-slate-400">E-mail (é o seu login)</span>
          <input className="input" type="email" value={email} maxLength={160} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
        </label>
        {emailChanged && (
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-500 dark:text-slate-400">Senha atual (para confirmar a troca de e-mail)</span>
            <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="current-password" />
          </label>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className="btn-secondary px-4 py-2 text-sm">
            Cancelar
          </button>
          <button type="submit" disabled={saving || !name.trim()} className="btn-primary px-4 py-2 text-sm">
            {saving ? 'Salvando…' : 'Salvar'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
