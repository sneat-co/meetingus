// The room's adapter for Daily (`@daily-co/daily-js`, an optional peer
// dependency): import it only where a real call is wired. daily-js itself
// is loaded with a dynamic import on the first "Check camera" or join, and
// the main entry `@sneat/extension-meetingus-ui` never imports it.
//
// Deliberately small: the adapter, its provider and the types of their
// options. The Daily mappings and the stage are internal (tested by path).
export { DailyRoomAdapter } from './daily-room-adapter';
export type {
  DailyApi,
  DailyCallPort,
  DailyRoomAdapterOptions,
} from './daily-room-adapter';
export type {
  DailyNameFn,
  IDailyNameRequest,
  IDailyRoomMessages,
} from './daily-mapping';
export { provideDailyRoomAdapter } from './provide-daily-room-adapter';
