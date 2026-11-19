import { TestBed } from '@angular/core/testing';
import { SneatApiService } from '@sneat/api';
import { of } from 'rxjs';

import {
  pulseModeFor,
  RitualPulseService,
  IRitualPulseConfigResponse,
} from './ritual-pulse.service';

describe('pulseModeFor', () => {
  const config: IRitualPulseConfigResponse = {
    modes: { standup: 'disabled', retro: 'required' },
  };

  it('reads the mode for the ritual type', () => {
    expect(pulseModeFor(config, 'retro')).toBe('required');
    expect(pulseModeFor(config, 'standup')).toBe('disabled');
  });

  it('defaults to disabled when unconfigured or missing', () => {
    expect(pulseModeFor({ modes: {} }, 'retro')).toBe('disabled');
    expect(pulseModeFor(undefined, 'retro')).toBe('disabled');
  });
});

describe('RitualPulseService', () => {
  let service: RitualPulseService;
  let post: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    post = vi.fn().mockReturnValue(of(undefined));
    TestBed.configureTestingModule({
      providers: [
        RitualPulseService,
        { provide: SneatApiService, useValue: { post } },
      ],
    });
    service = TestBed.inject(RitualPulseService);
  });

  it('getConfig posts spaceID to get_ritual_pulse_config', () => {
    service.getConfig('sp1').subscribe();
    expect(post).toHaveBeenCalledWith('trackus/get_ritual_pulse_config', {
      spaceID: 'sp1',
    });
  });

  it('submitPulse posts the mood value for the session', () => {
    service
      .submitPulse({
        spaceID: 'sp1',
        ritualType: 'retro',
        sessionID: 'm1',
        moodValue: 4,
      })
      .subscribe();
    expect(post).toHaveBeenCalledWith('trackus/submit_mood_pulse', {
      spaceID: 'sp1',
      ritualType: 'retro',
      sessionID: 'm1',
      moodValue: 4,
    });
  });

  it('getAggregate posts the session request to the anonymous aggregate', () => {
    service
      .getAggregate({ spaceID: 'sp1', ritualType: 'retro', sessionID: 'm1' })
      .subscribe();
    expect(post).toHaveBeenCalledWith('trackus/get_mood_pulse_aggregate', {
      spaceID: 'sp1',
      ritualType: 'retro',
      sessionID: 'm1',
    });
  });

  it('getMyPulse posts the session request to the caller-own read', () => {
    service
      .getMyPulse({ spaceID: 'sp1', ritualType: 'retro', sessionID: 'm1' })
      .subscribe();
    expect(post).toHaveBeenCalledWith('trackus/get_my_mood_pulse', {
      spaceID: 'sp1',
      ritualType: 'retro',
      sessionID: 'm1',
    });
  });
});
