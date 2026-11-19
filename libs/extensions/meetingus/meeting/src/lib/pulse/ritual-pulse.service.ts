import { Injectable, inject } from '@angular/core';
import { SneatApiService } from '@sneat/api';
import { Observable } from 'rxjs';
import { IMoodAggregate, MoodValue } from './mood-scale';

// RitualPulseService wraps the four trackus HTTP endpoints that back the
// Moodometer pulse step. The three-mode behaviour (disabled/optional/required)
// is decided by the backend config (get_ritual_pulse_config) and enforced at the
// shared trackus facade — this client only reads the mode and obeys it; it does
// NOT re-implement mode logic (REQ config-enforced-at-shared-layer).
//
// All calls are POST via SneatApiService (spaceID + auth are attached by the
// service, exactly like RetrospectiveService). `sessionID` is the ritual meeting
// id (the retro meeting id); `ritualType` is 'retro' for the retro surface.

// RitualType selects which per-space pulse config applies. Only 'retro' is wired
// on the web surface today; 'standup' is here for contract completeness.
export type RitualType = 'retro' | 'standup';

// PulseMode is the per-space, per-ritual three-mode config value.
export type PulseMode = 'disabled' | 'optional' | 'required';

// --- config-get ---

export interface IGetRitualPulseConfigRequest {
  readonly spaceID: string;
}

// IRitualPulseConfigResponse mirrors get_ritual_pulse_config: a map of ritual
// type -> mode. A ritual type absent from the map defaults to 'disabled'.
export interface IRitualPulseConfigResponse {
  readonly modes: Readonly<Record<string, PulseMode>>;
}

// --- pulse-submit ---

export interface ISubmitMoodPulseRequest {
  readonly spaceID: string;
  readonly ritualType: RitualType;
  readonly sessionID: string;
  readonly moodValue: MoodValue;
}

export interface ISubmitMoodPulseResponse {
  readonly moodValue: MoodValue;
  readonly submitted: boolean;
}

// --- aggregate-read / my-pulse-read share this session-scoped request ---

export interface IRitualPulseSessionRequest {
  readonly spaceID: string;
  readonly ritualType: RitualType;
  readonly sessionID: string;
}

// IMyMoodPulseResponse mirrors get_my_mood_pulse: whether the CALLER submitted
// and, if so, their value. Used only to enforce the individual "required" gate
// (REQ required-gates-individual-only) — never to expose others' pulses.
export interface IMyMoodPulseResponse {
  readonly submitted: boolean;
  readonly moodValue?: MoodValue;
}

// pulseModeFor reads the mode for a ritual type out of the config response,
// defaulting to 'disabled' (the spec's sane non-intrusive default) when the
// ritual type is not configured. Pure so it is unit-testable.
export function pulseModeFor(
  config: IRitualPulseConfigResponse | undefined,
  ritualType: RitualType,
): PulseMode {
  return config?.modes?.[ritualType] ?? 'disabled';
}

@Injectable({ providedIn: 'root' })
export class RitualPulseService {
  private readonly sneatApiService = inject(SneatApiService);

  // getConfig reads the per-space three-mode pulse config for all ritual types.
  public getConfig(spaceID: string): Observable<IRitualPulseConfigResponse> {
    return this.sneatApiService.post<IRitualPulseConfigResponse>(
      'trackus/get_ritual_pulse_config',
      { spaceID } satisfies IGetRitualPulseConfigRequest,
    );
  }

  // submitPulse records the caller's mood for the session (upsert — one pulse per
  // participant per session). The backend returns 400 if the mode is disabled.
  public submitPulse(
    request: ISubmitMoodPulseRequest,
  ): Observable<ISubmitMoodPulseResponse> {
    return this.sneatApiService.post<ISubmitMoodPulseResponse>(
      'trackus/submit_mood_pulse',
      request,
    );
  }

  // getAggregate reads the ANONYMOUS session roll-up (distribution/average/count)
  // — never any individual identity (REQ aggregate-anonymous-read).
  public getAggregate(
    request: IRitualPulseSessionRequest,
  ): Observable<IMoodAggregate> {
    return this.sneatApiService.post<IMoodAggregate>(
      'trackus/get_mood_pulse_aggregate',
      request,
    );
  }

  // getMyPulse reads whether the CALLER has already submitted for this session
  // (and their value). Drives the individual "required" gate only.
  public getMyPulse(
    request: IRitualPulseSessionRequest,
  ): Observable<IMyMoodPulseResponse> {
    return this.sneatApiService.post<IMyMoodPulseResponse>(
      'trackus/get_my_mood_pulse',
      request,
    );
  }
}
