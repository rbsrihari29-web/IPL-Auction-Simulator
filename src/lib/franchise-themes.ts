/**
 * Franchise visual flag palettes & synthesized Web Audio API stadium theme motifs.
 * Uses native browser Web Audio synthesis (zero external copyrighted audio files).
 */

export interface FranchiseThemeSpec {
  primaryHex: string;
  secondaryHex: string;
  /** Frequency sequence in Hz for a short 2.2s stadium fanfare motif */
  notesHz: number[];
  /** Note durations in seconds */
  durations: number[];
  waveform: OscillatorType;
}

const FRANCHISE_THEMES: Record<string, FranchiseThemeSpec> = {
  CSK: {
    primaryHex: '#FACC15',
    secondaryHex: '#1D4ED8',
    notesHz: [523.25, 659.25, 783.99, 659.25, 783.99, 1046.5],
    durations: [0.16, 0.16, 0.22, 0.16, 0.2, 0.55],
    waveform: 'triangle',
  },
  MI: {
    primaryHex: '#2563EB',
    secondaryHex: '#F59E0B',
    notesHz: [392.0, 493.88, 587.33, 783.99, 659.25, 783.99],
    durations: [0.18, 0.18, 0.2, 0.3, 0.18, 0.55],
    waveform: 'sawtooth',
  },
  RCB: {
    primaryHex: '#DC2626',
    secondaryHex: '#111827',
    notesHz: [440.0, 440.0, 523.25, 659.25, 587.33, 880.0],
    durations: [0.15, 0.15, 0.18, 0.22, 0.18, 0.55],
    waveform: 'sawtooth',
  },
  KKR: {
    primaryHex: '#7C3AED',
    secondaryHex: '#FACC15',
    notesHz: [349.23, 440.0, 523.25, 698.46, 659.25, 698.46],
    durations: [0.18, 0.18, 0.22, 0.28, 0.18, 0.55],
    waveform: 'triangle',
  },
  RR: {
    primaryHex: '#EC4899',
    secondaryHex: '#1E3A8A',
    notesHz: [587.33, 659.25, 739.99, 880.0, 739.99, 1174.66],
    durations: [0.16, 0.16, 0.2, 0.25, 0.18, 0.55],
    waveform: 'triangle',
  },
  DC_DEL: {
    primaryHex: '#2563EB',
    secondaryHex: '#EF4444',
    notesHz: [392.0, 523.25, 659.25, 587.33, 783.99],
    durations: [0.18, 0.18, 0.22, 0.2, 0.6],
    waveform: 'sawtooth',
  },
  KXIP: {
    primaryHex: '#E11D48',
    secondaryHex: '#E2E8F0',
    notesHz: [493.88, 587.33, 659.25, 739.99, 987.77],
    durations: [0.16, 0.16, 0.2, 0.22, 0.6],
    waveform: 'triangle',
  },
  SRH: {
    primaryHex: '#F97316',
    secondaryHex: '#18181B',
    notesHz: [329.63, 415.3, 493.88, 659.25, 830.61],
    durations: [0.18, 0.18, 0.22, 0.24, 0.6],
    waveform: 'sawtooth',
  },
  GT: {
    primaryHex: '#0F172A',
    secondaryHex: '#38BDF8',
    notesHz: [392.0, 493.88, 659.25, 783.99, 987.77],
    durations: [0.18, 0.18, 0.22, 0.24, 0.6],
    waveform: 'triangle',
  },
  LSG: {
    primaryHex: '#0D9488',
    secondaryHex: '#F97316',
    notesHz: [440.0, 554.37, 659.25, 880.0, 659.25, 880.0],
    durations: [0.16, 0.16, 0.2, 0.22, 0.18, 0.55],
    waveform: 'triangle',
  },
  DC_HYD: {
    primaryHex: '#64748B',
    secondaryHex: '#F59E0B',
    notesHz: [349.23, 440.0, 587.33, 698.46],
    durations: [0.2, 0.2, 0.25, 0.6],
    waveform: 'triangle',
  },
  KTK: {
    primaryHex: '#F97316',
    secondaryHex: '#7C3AED',
    notesHz: [392.0, 523.25, 659.25, 783.99],
    durations: [0.18, 0.18, 0.22, 0.55],
    waveform: 'triangle',
  },
  PWI: {
    primaryHex: '#06B6D4',
    secondaryHex: '#1E293B',
    notesHz: [440.0, 523.25, 659.25, 880.0],
    durations: [0.18, 0.18, 0.22, 0.55],
    waveform: 'triangle',
  },
  RPS: {
    primaryHex: '#A855F7',
    secondaryHex: '#F43F5E',
    notesHz: [493.88, 622.25, 739.99, 987.77],
    durations: [0.18, 0.18, 0.22, 0.55],
    waveform: 'triangle',
  },
  GL: {
    primaryHex: '#F59E0B',
    secondaryHex: '#2563EB',
    notesHz: [440.0, 554.37, 659.25, 880.0],
    durations: [0.18, 0.18, 0.22, 0.55],
    waveform: 'sawtooth',
  },
};

export function getFranchiseTheme(franchiseId: string): FranchiseThemeSpec {
  return (
    FRANCHISE_THEMES[franchiseId] ?? {
      primaryHex: '#F59E0B',
      secondaryHex: '#1E293B',
      notesHz: [440, 554.37, 659.25, 880],
      durations: [0.18, 0.18, 0.22, 0.5],
      waveform: 'triangle',
    }
  );
}

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  if (!sharedAudioCtx) {
    sharedAudioCtx = new Ctx();
  }
  return sharedAudioCtx;
}

export function unlockAudioContext(): void {
  try {
    const ctx = getAudioContext();
    if (ctx && ctx.state === 'suspended') {
      void ctx.resume();
    }
  } catch {
    // Ignore autoplay restriction errors
  }
}

export function playFranchiseTheme(franchiseId: string, muted: boolean): void {
  if (muted) return;
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }

    const theme = getFranchiseTheme(franchiseId);
    const masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(0.14, ctx.currentTime);
    masterGain.connect(ctx.destination);

    let cursor = ctx.currentTime + 0.02;

    theme.notesHz.forEach((freq, idx) => {
      const dur = theme.durations[idx] ?? 0.2;

      // Lead synth oscillator
      const osc = ctx.createOscillator();
      const noteGain = ctx.createGain();
      osc.type = theme.waveform;
      osc.frequency.setValueAtTime(freq, cursor);

      noteGain.gain.setValueAtTime(0.001, cursor);
      noteGain.gain.exponentialRampToValueAtTime(0.9, cursor + 0.025);
      noteGain.gain.exponentialRampToValueAtTime(0.01, cursor + dur);

      osc.connect(noteGain);
      noteGain.connect(masterGain);

      osc.start(cursor);
      osc.stop(cursor + dur + 0.02);

      // Warm sub-octave bass support on downbeats
      if (idx === 0 || idx === theme.notesHz.length - 1) {
        const sub = ctx.createOscillator();
        const subGain = ctx.createGain();
        sub.type = 'sine';
        sub.frequency.setValueAtTime(freq / 2, cursor);
        subGain.gain.setValueAtTime(0.001, cursor);
        subGain.gain.exponentialRampToValueAtTime(0.6, cursor + 0.03);
        subGain.gain.exponentialRampToValueAtTime(0.01, cursor + dur);
        sub.connect(subGain);
        subGain.connect(masterGain);
        sub.start(cursor);
        sub.stop(cursor + dur + 0.02);
      }

      cursor += dur * 0.88;
    });
  } catch {
    // Fail silently if browser blocks audio
  }
}
