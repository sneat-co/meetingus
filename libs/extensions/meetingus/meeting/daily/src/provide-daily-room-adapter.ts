import { Provider, inject } from '@angular/core';
import { ErrorLogger } from '@sneat/core';
import { MEETING_MEDIA_ADAPTER_FACTORY } from '@sneat/extension-meetingus-ui';
import {
  DailyRoomAdapter,
  DailyRoomAdapterOptions,
} from './daily-room-adapter';

/**
 * Provides the room's adapter factory for Daily: each mounted
 * `<sneat-meeting-room>` gets its own `DailyRoomAdapter`, destroyed with it.
 * Errors go to the app's `ErrorLogger` when one is provided (redacted).
 */
export function provideDailyRoomAdapter(
  options: DailyRoomAdapterOptions = {},
): Provider {
  return {
    provide: MEETING_MEDIA_ADAPTER_FACTORY,
    useFactory: () => {
      const logger =
        options.logger ?? inject(ErrorLogger, { optional: true }) ?? undefined;
      return () => new DailyRoomAdapter({ ...options, logger });
    },
  };
}
