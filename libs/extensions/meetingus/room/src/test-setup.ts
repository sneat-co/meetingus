// Zoneless Angular test environment for @sneat/ext-meeting-room. Specs await
// fixtures/promises explicitly; there is no zone.js.
import { NgModule, provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from '@angular/platform-browser/testing';
import {
  AnalyticsService,
  ErrorLogger,
  SNEAT_FIREBASE_APP,
  SNEAT_FIREBASE_AUTH,
} from '@sneat/core';

// As in sneat-apps: a spec that builds a Firestore-backed @sneat/api service
// gets stubs, never the real SDK.
vi.mock('firebase/firestore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('firebase/firestore')>();
  return {
    ...actual,
    getFirestore: vi.fn(() => ({ type: 'firestore-test-stub' })),
    onSnapshot: vi.fn(() => () => void 0),
  };
});

@NgModule({ providers: [provideZonelessChangeDetection()] })
class ZonelessTestModule {}

try {
  TestBed.initTestEnvironment(
    [BrowserTestingModule, ZonelessTestModule],
    platformBrowserTesting(),
  );
} catch {
  // already initialised
}

try {
  TestBed.configureTestingModule({
    providers: [
      {
        provide: ErrorLogger,
        useValue: { logError: vi.fn(), logErrorHandler: () => vi.fn() },
      },
      { provide: SNEAT_FIREBASE_APP, useValue: { name: 'test-app' } },
      {
        provide: SNEAT_FIREBASE_AUTH,
        useValue: {
          onIdTokenChanged: vi.fn(() => () => void 0),
          onAuthStateChanged: vi.fn(() => () => void 0),
        },
      },
      {
        provide: AnalyticsService,
        useValue: {
          logEvent: vi.fn(),
          identify: vi.fn(),
          loggedOut: vi.fn(),
          setCurrentScreen: vi.fn(),
        },
      },
    ],
  });
} catch {
  // ignore
}
