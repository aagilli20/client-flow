/**
 * Límite de uso por clave (uid) con ventanas deslizantes, en memoria.
 *
 * Limitación conocida: en Vercel cada instancia serverless tiene su propia memoria, así que es un
 * freno "de mejor esfuerzo" contra abuso y gastos accidentales, no una cuota exacta. Para una
 * cuota estricta habría que contar en una base compartida (p. ej. Firestore con Admin SDK).
 */

export interface Window {
  max: number;
  windowMs: number;
}

export type LimitResult = { ok: true } | { ok: false; retryAfterSec: number };

export interface Limiter {
  check(key: string, now?: number): LimitResult;
}

export function createLimiter(windows: Window[]): Limiter {
  const hits = new Map<string, number[]>();
  const longest = Math.max(...windows.map((w) => w.windowMs));

  return {
    check(key, now = Date.now()) {
      const times = (hits.get(key) ?? []).filter((t) => now - t < longest);
      let wait = 0;
      for (const w of windows) {
        const inWindow = times.filter((t) => now - t < w.windowMs);
        if (inWindow.length >= w.max) {
          // se libera cuando sale de la ventana el golpe más viejo que ocupa un lugar
          const oldest = inWindow[inWindow.length - w.max]!;
          wait = Math.max(wait, Math.ceil((oldest + w.windowMs - now) / 1000));
        }
      }
      if (wait > 0) {
        hits.set(key, times);
        return { ok: false, retryAfterSec: Math.max(wait, 1) };
      }
      times.push(now);
      hits.set(key, times);
      // evita crecer sin límite si pasan muchas claves distintas
      if (hits.size > 5000) for (const [k, v] of hits) if (v.every((t) => now - t >= longest)) hits.delete(k);
      return { ok: true };
    },
  };
}
