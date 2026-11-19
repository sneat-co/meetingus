import { IMemberBrief } from '@sneat/extension-contactus-contract';
import { ITimerState } from './timer';

export type IMeetingMember = IMemberBrief;

export interface IMeeting {
  timer?: ITimerState;
  readonly userIDs: string[];
  // members is a denormalised participant list. Backends built on the meetingus
  // module persist participants as the `contacts` map instead (keyed by contact
  // ID); consumers should reconcile the two (see meetingMembers()).
  readonly members?: IMeetingMember[];
  readonly contacts?: Readonly<Record<string, IMeetingMember>>;
}

// meetingMembers reconciles the two shapes a meeting can carry its participants
// in: the denormalised `members` array (used by older/UI code) and the canonical
// `contacts` map written by the meetingus backend. Each returned member carries
// its map key as `id` so callers can render/track it. When both are present the
// explicit `members` array wins.
export function meetingMembers(
  meeting: IMeeting | undefined,
): readonly (IMeetingMember & { readonly id?: string })[] {
  if (!meeting) {
    return [];
  }
  if (meeting.members?.length) {
    return meeting.members;
  }
  const contacts = meeting.contacts;
  if (!contacts) {
    return [];
  }
  return Object.entries(contacts).map(([id, member]) => ({ ...member, id }));
}
