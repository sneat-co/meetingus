import type {
  IMeetingConsentDisclosure,
  IMeetingConsentFacts,
  IMeetingConsentRequest,
  IMeetingConsentState,
} from '@sneat/extension-meetingus-ui';

/*
 * Consent requests for tests and demos, shaped like the server's: the
 * disclosure names the draft v1 wording and carries every fact.
 */

/** The facts of a CommittedMe group, as the server would hash them. */
export const CONSENT_FACTS: IMeetingConsentFacts = {
  company: 'Petamatic Limited',
  moderators: 'CommittedMe moderators',
  privacyEmail: 'privacy@committedme.com',
  groupName: 'Morning builders',
  approver: 'creator',
  missedMembersCanWatch: false,
  oneToOne: false,
};

/** A draft v1 disclosure in `locale` (group unless `oneToOne`). */
export function consentDisclosure(
  locale = 'en',
  over: Partial<Omit<IMeetingConsentDisclosure, 'facts'>> & {
    facts?: Partial<IMeetingConsentFacts>;
  } = {},
): IMeetingConsentDisclosure {
  const facts = { ...CONSENT_FACTS, ...over.facts };
  return {
    wordingId: 'cm-recording-consent-v1-draft',
    locale,
    version: 3,
    hash: 'sha256:ab12cd34',
    kind: facts.oneToOne ? 'one_to_one' : 'group',
    ...over,
    facts,
  };
}

/** A request to record (`series` by default), asked by Maria. */
export function consentRequest(
  scope: 'series' | 'call' = 'series',
  disclosure: IMeetingConsentDisclosure = consentDisclosure(),
): IMeetingConsentRequest {
  return {
    requestId: 'ask-1',
    scope,
    askedBy: 'Maria',
    occurrenceId: 'sess-42',
    occurrenceStart: '2026-11-17T19:00:00Z',
    disclosure,
  };
}

/** A consent state: the series request, no answer yet, not recording. */
export function consentState(
  over: Partial<IMeetingConsentState> = {},
): IMeetingConsentState {
  return {
    request: consentRequest(),
    mine: 'needed',
    recording: 'waiting',
    ...over,
  };
}
