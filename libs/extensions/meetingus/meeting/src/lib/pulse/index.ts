// Shared Moodometer pulse building blocks, reused by every ritual surface (retro,
// standup, ...). The load-bearing logic lives here — the 1–5 emoji scale + the
// anonymous-aggregate formatting (mood-scale) and the four trackus HTTP calls +
// mode resolution (ritual-pulse.service) — so no ritual surface re-implements it.
// Each surface keeps only its own thin presentation component over these.
export * from './mood-scale';
export * from './ritual-pulse.service';
