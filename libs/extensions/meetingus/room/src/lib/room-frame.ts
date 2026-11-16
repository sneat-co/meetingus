import { InjectionToken } from '@angular/core';

/** The slice of a Daily call frame the room client uses. */
export interface MeetingusRoomFrame {
  join(o: { url: string; token: string }): Promise<unknown>;
  leave(): Promise<unknown>;
  destroy(): Promise<unknown>;
  on(event: 'left-meeting', cb: () => void): unknown;
}

export type MeetingusRoomFrameFactory = (
  parent: HTMLElement,
) => Promise<MeetingusRoomFrame>;

/** Default: a Daily iframe, with the options CommittedMe's call page used. */
export const defaultRoomFrameFactory: MeetingusRoomFrameFactory = async (
  parent,
) => {
  const { default: Daily } = await import('@daily-co/daily-js');
  return Daily.createFrame(parent, {
    iframeStyle: { width: '100%', height: '100%', border: '0' },
    showLeaveButton: true,
    showFullscreenButton: true,
    showUserNameChangeUI: false,
  }) as unknown as MeetingusRoomFrame;
};

export const MEETINGUS_ROOM_FRAME_FACTORY =
  new InjectionToken<MeetingusRoomFrameFactory>(
    'MEETINGUS_ROOM_FRAME_FACTORY',
    { providedIn: 'root', factory: () => defaultRoomFrameFactory },
  );
