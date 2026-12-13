export interface ExtraVolume {
  name: string;
  containerPath: string;
}

/**
 * Lê `ProjectDeployment.extraVolumesJson` de forma defensiva — qualquer coisa
 * fora de `{ [serviço]: { name, containerPath }[] }` vira `{}` ou é descartada
 * item a item, nunca lança. Reaplicado em todo `renderCompose` (catálogo) pra o
 * volume manual sobreviver ao recálculo do compose.
 */
export function parseExtraVolumes(deployment: { extraVolumesJson: string | null }): Record<string, ExtraVolume[]> {
  if (!deployment.extraVolumesJson) return {};
  let raw: unknown;
  try {
    raw = JSON.parse(deployment.extraVolumesJson);
  } catch {
    return {};
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, ExtraVolume[]> = {};
  for (const [service, list] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(list)) continue;
    out[service] = list.filter(
      (v): v is ExtraVolume =>
        !!v && typeof v === 'object' && typeof v.name === 'string' && typeof v.containerPath === 'string',
    );
  }
  return out;
}
