import { InjectionToken } from '@angular/core';

/**
 * Plays the setup check's test sound on the chosen speaker (its device id, or
 * the default output when `undefined`) and resolves when it has finished.
 * Rejects only when no sound can be played at all.
 */
export type MeetingTestSound = (speakerId: string | undefined) => Promise<void>;

type SinkContext = AudioContext & { setSinkId?(id: string): Promise<void> };

/** A short, calm three-note chime (about 1.2 s), made in the browser: no file is fetched. */
export const playMeetingChime: MeetingTestSound = async (speakerId) => {
  const Ctx =
    typeof AudioContext === 'undefined'
      ? (globalThis as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext
      : AudioContext;
  if (!Ctx) throw new Error('no audio output');
  const ctx = new Ctx() as SinkContext;
  try {
    // Chrome and Edge route to the chosen speaker; elsewhere the default one.
    if (speakerId && ctx.setSinkId) {
      await ctx.setSinkId(speakerId).catch(() => undefined);
    }
    if (ctx.state === 'suspended') await ctx.resume();
    const out = ctx.createGain();
    out.gain.value = 0.22;
    out.connect(ctx.destination);
    const t0 = ctx.currentTime + 0.03;
    // C5, E5, G5: rising, friendly, never shrill.
    [523.25, 659.25, 783.99].forEach((hz, i) => {
      const osc = ctx.createOscillator();
      const env = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = hz;
      const at = t0 + i * 0.18;
      env.gain.setValueAtTime(0.0001, at);
      env.gain.exponentialRampToValueAtTime(1, at + 0.02);
      env.gain.exponentialRampToValueAtTime(0.0001, at + 0.8);
      osc.connect(env).connect(out);
      osc.start(at);
      osc.stop(at + 0.85);
    });
    await new Promise((r) => setTimeout(r, 1250));
  } finally {
    void ctx.close().catch(() => undefined);
  }
};

/**
 * The test sound of the setup check. Default: `playMeetingChime`. A host may
 * provide its own (a sound of its brand, say); tests provide a fake.
 */
export const MEETING_TEST_SOUND = new InjectionToken<MeetingTestSound>(
  'MEETING_TEST_SOUND',
  { providedIn: 'root', factory: () => playMeetingChime },
);
