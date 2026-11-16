/** Names a meeting room; the server decides everything else. */
export interface MeetingusRoomRef {
  product: string;
  spaceID: string;
  meetingID: string;
}

/** What a person sees while entering a room. Never carries the token. */
export type MeetingusRoomState =
  | { kind: 'entering' }
  // retry class (rate_limited, checking_devices) or pending admission
  | { kind: 'waiting'; retryAfterMs: number; reason: string }
  | { kind: 'joined' }
  | { kind: 'refused'; reason: string; class: 'policy' | 'service' }
  | { kind: 'left' };

/** room_enter body (wire shape of sneat-work api4meetingus). */
export interface IRoomEnterRequest extends MeetingusRoomRef {
  requestID: string;
  role: 'participant';
}

/** room_enter_status body. */
export interface IRoomEnterStatusRequest extends MeetingusRoomRef {
  requestID: string;
}

/** room_enter response. `token` is present only when outcome is admitted. */
export interface IRoomEnterResponse {
  outcome: 'admitted' | 'refused' | 'in_progress' | 'already_issued';
  attempt?: string;
  admission?: string;
  reason?: string;
  class?: string;
  token?: string;
  roomURL?: string;
  tokenExpiresAt?: string;
  opensAt?: string;
  startsAt?: string;
  closesAt?: string;
  /** Whole seconds, set for a retry-class refusal. */
  retryAfter?: number;
}

/** room_enter_status response. */
export interface IRoomEnterStatusResponse {
  attempt?: string;
  admission?: string;
  reason?: string;
  class?: string;
  opensAt?: string;
}
