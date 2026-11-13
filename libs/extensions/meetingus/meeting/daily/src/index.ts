// The room's adapter for Daily (`@daily-co/daily-js`, an optional peer
// dependency): import it only where a real call is wired. daily-js itself
// is loaded with a dynamic import on the first "Check camera" or join, and
// the main entry `@sneat/ext-meeting` never imports it.
export * from './daily-room-adapter';
export * from './daily-mapping';
export { DailyStage, stageColumns } from './daily-stage';
export type { IDailyTile } from './daily-stage';
export * from './provide-daily-room-adapter';
