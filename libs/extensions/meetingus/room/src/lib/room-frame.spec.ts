import { TestBed } from '@angular/core/testing';
import {
  defaultRoomFrameFactory,
  MEETINGUS_ROOM_FRAME_FACTORY,
} from './room-frame';

const createFrame = vi.fn(() => ({ join: vi.fn() }));
vi.mock('@daily-co/daily-js', () => ({
  default: {
    createFrame: (...a: unknown[]) =>
      (createFrame as (...x: unknown[]) => unknown)(...a),
  },
}));

describe('default room frame factory', () => {
  it('is provided by default', () => {
    expect(TestBed.inject(MEETINGUS_ROOM_FRAME_FACTORY)).toBe(
      defaultRoomFrameFactory,
    );
  });

  it('creates a Daily frame with the CommittedMe options', async () => {
    const parent = document.createElement('div');
    const frame = await defaultRoomFrameFactory(parent);
    expect(frame).toBeDefined();
    expect(createFrame).toHaveBeenCalledWith(parent, {
      iframeStyle: { width: '100%', height: '100%', border: '0' },
      showLeaveButton: true,
      showFullscreenButton: true,
      showUserNameChangeUI: false,
    });
  });
});
