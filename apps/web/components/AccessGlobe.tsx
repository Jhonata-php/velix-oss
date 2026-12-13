'use client';

import createGlobe, { type Marker } from 'cobe';
import { useEffect, useRef } from 'react';

export interface GlobePoint {
  lat: number;
  lon: number;
  hits: number;
  /** Conexão direta ao servidor (SSH, banco...) em âmbar; sem isto, visita ao site em roxo. */
  direct?: boolean;
}

const AMBER: [number, number, number] = [1, 0.68, 0.2];

function toMarkers(points: GlobePoint[]): Marker[] {
  const max = Math.max(1, ...points.map((p) => p.hits));
  return points.map((p) => ({
    location: [p.lat, p.lon],
    size: 0.025 + 0.05 * Math.sqrt(p.hits / max),
    ...(p.direct ? { color: AMBER } : {}),
  }));
}

/** Globo 3D dos acessos (cobe): gira sozinho, arrasta com o dedo/mouse; cada ponto cresce com os acessos. */
export function AccessGlobe({ points, className = '' }: { points: GlobePoint[]; className?: string }) {
  const host = useRef<HTMLDivElement>(null);
  const markers = useRef<Marker[] | null>(toMarkers(points));
  // os pontos entram no próximo quadro via update(): recriar o globo a cada atualização piscava a tela
  useEffect(() => {
    markers.current = toMarkers(points);
  }, [points]);

  useEffect(() => {
    const box = host.current;
    if (!box) return;
    // o cobe v2 embrulha o canvas numa div própria: criado fora do React, senão ele tenta
    // remover um nó que mudou de lugar ('removeChild' ao sair da tela)
    const el = document.createElement('canvas');
    el.className = 'block h-full w-full cursor-grab touch-pan-y';
    box.append(el);
    let phi = 4.2; // começa virado pro Brasil
    let drag: number | null = null;
    const size = Math.max(el.offsetWidth, 300) * 2;
    const globe = createGlobe(el, {
      devicePixelRatio: 2,
      width: size,
      height: size,
      phi,
      theta: 0.28,
      dark: 1,
      diffuse: 1.6,
      mapSamples: 20000,
      mapBrightness: 7,
      mapBaseBrightness: 0.04,
      baseColor: [0.16, 0.17, 0.32],
      markerColor: [0.62, 0.52, 1],
      glowColor: [0.3, 0.26, 0.62],
      markerElevation: 0.01,
      markers: markers.current ?? [],
    });
    let raf = 0;
    const tick = () => {
      if (drag === null) phi += 0.0025;
      const m = markers.current;
      markers.current = null;
      globe.update(m ? { phi, markers: m } : { phi });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    const down = (e: PointerEvent) => {
      drag = e.clientX;
      el.style.cursor = 'grabbing';
    };
    const up = () => {
      drag = null;
      el.style.cursor = 'grab';
    };
    const move = (e: PointerEvent) => {
      if (drag === null) return;
      phi += (e.clientX - drag) / 150;
      drag = e.clientX;
    };
    el.addEventListener('pointerdown', down);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointermove', move);
    return () => {
      cancelAnimationFrame(raf);
      globe.destroy();
      el.removeEventListener('pointerdown', down);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointermove', move);
      box.replaceChildren();
    };
  }, []);

  return <div ref={host} className={`aspect-square ${className}`} />;
}
