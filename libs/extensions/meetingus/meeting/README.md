# meeting (`@sneat/ext-meeting`)

Generic building blocks for meetings, shared by every ritual surface
(stand-ups, retrospectives, scheduled calls).

## Meeting clock

`meetingClock(interval, now)` reads any planned stretch of time — a whole
meeting, one member's turn, a retrospective stage — at a given instant:
upcoming, running or over, with whole seconds to the start, elapsed, left and
overtime. `readMeetingClock(clock, mode)` turns that into words and numbers.
Both are pure (no Angular, no timers), so they work in components, on a
server and in tests.

`<sneat-meeting-clock>` shows it. It counts down what is left by default; the
viewer can press it to count up instead, and the host can remember that
choice through the two-way `mode`.

```html
<sneat-meeting-clock [startsAt]="session.startsAt" [plannedSeconds]="session.minutes * 60" [(mode)]="clockMode" />
```

| Input            | Meaning                                                                                                                                                                     |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `startsAt`       | A `Date` or ISO-8601 instant. Give strings an offset or `Z`; without one they are read in the device's time zone.                                                           |
| `plannedSeconds` | Planned length.                                                                                                                                                             |
| `mode`           | `'remaining'` (count down, default) or `'elapsed'` (count up). Two-way.                                                                                                     |
| `switchable`     | `false` fixes the mode. Default `true`.                                                                                                                                     |
| `now`            | The host's clock. Left out, the component ticks on each second in the browser (no timer runs on a server or when `now` is given).                                           |
| `pausedAt`       | Holds the clock still at that instant. A server timer "N seconds elapsed, stopped at T" is `startsAt = T − N s`, `pausedAt = T`.                                            |
| `urgentSeconds`  | How close to the planned end the clock turns urgent. Default 60, never more than a fifth of the plan. Overtime is always urgent.                                            |
| `labels`         | Every word it says: the four labels, "Paused", the two switch hints, the units (`s`, `min`, `h`, `d`) and `phrase(label, value)` for languages that order them differently. |

Style it with `--sneat-meeting-clock-color`, `-accent`, `-urgent`, `-track`,
`-track-height`, `-label-size`, `-value-size` and `-radius`. The urgent colour defaults to an orange that follows the page's
`color-scheme`. It uses plain
Angular and CSS, no UI kit.

This library was generated with [Nx](https://nx.dev).

## Running unit tests

Run `nx test meeting` to execute the unit tests.
