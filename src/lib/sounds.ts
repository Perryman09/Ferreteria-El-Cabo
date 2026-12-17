/**
 * Sonidos cortos para los avisos del sistema (Web Audio API, sin archivos externos).
 * ok = dos tonos ascendentes, warn = doble tono medio, danger = tono grave descendente, info = blip suave.
 */
export type NoticeSoundTone = 'info' | 'ok' | 'warn' | 'danger';

const SOUND_KEY = 'pos.notice-sounds';

let ctx: AudioContext | null = null;

function audioCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!ctx) ctx = new Ctor();
  if (ctx.state === 'suspended') void ctx.resume();
  return ctx;
}

export function noticeSoundsEnabled(): boolean {
  return localStorage.getItem(SOUND_KEY) !== 'off';
}

export function setNoticeSoundsEnabled(enabled: boolean): void {
  localStorage.setItem(SOUND_KEY, enabled ? 'on' : 'off');
}

function beep(ac: AudioContext, freqFrom: number, freqTo: number, start: number, duration: number, type: OscillatorType, volume: number) {
  const osc = ac.createOscillator();
  const gain = ac.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freqFrom, start);
  osc.frequency.linearRampToValueAtTime(freqTo, start + duration);
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(volume, start + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
  osc.connect(gain).connect(ac.destination);
  osc.start(start);
  osc.stop(start + duration + 0.02);
}

export function playNoticeSound(tone: NoticeSoundTone): void {
  try {
    if (!noticeSoundsEnabled()) return;
    const ac = audioCtx();
    if (!ac) return;
    const t = ac.currentTime + 0.01;
    switch (tone) {
      case 'ok':
        beep(ac, 660, 660, t, 0.11, 'sine', 0.18);
        beep(ac, 990, 990, t + 0.11, 0.16, 'sine', 0.18);
        break;
      case 'warn':
        beep(ac, 520, 520, t, 0.12, 'triangle', 0.22);
        beep(ac, 520, 520, t + 0.18, 0.12, 'triangle', 0.22);
        break;
      case 'danger':
        beep(ac, 330, 220, t, 0.32, 'sawtooth', 0.12);
        break;
      default:
        beep(ac, 880, 880, t, 0.09, 'sine', 0.12);
    }
  } catch {
    /* sin audio disponible: se ignora */
  }
}
