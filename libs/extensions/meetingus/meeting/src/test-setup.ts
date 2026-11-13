// Zoneless Angular test environment for @sneat/ext-meeting, with the global
// providers sneat-apps' @sneat/core/testing gave every spec (that helper is
// a sneat-apps workspace library, not a published package). Specs that
// create a fixture await fixture.whenStable(); there is no zone.js.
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
