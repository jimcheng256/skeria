# Why an activity ended, for programs

**Status:** Agreed, 2026-12-27. Increment 1 is done (`5bcca43`), for review. Increment 2 is next.

## Goal

A client can tell from `activity-ended` why an activity ended and which event led to that, both live and in the history. Today it can only read the `summary` and the `reason`, which are sentences for people.

The use is a client that decides what to do next: it starts something that another client provides, and has to know how that went.

## What there is

| Event | `causedBy` | `reason` | `data` |
| --- | --- | --- | --- |
| `input` | yes | | |
| `activity` | yes | | |
| `activity-stop` | | yes | |
| `activity-ended` | | yes | |
| `call-ended` | | | yes |

## Proposed

Two optional fields of `end-activity`, which `activity-ended` keeps:

| Field | Meaning |
| --- | --- |
| `causedBy` | The `seq` of the event that led directly to the end. As elsewhere, the kernel only checks that it is not in the future |
| `data` | Any JSON for programs, as in the reply to a call. Up to 4 KiB, as for a status |

```json
{"v":1,"id":"e","op":"end-activity","activity":63101,"outcome":"stopped","causedBy":63290,"summary":"stopped with 3 steps left","reason":"there is a web on the way east","data":{"code":"trap-spotted"}}
```

- **The kernel gives `data` no meaning.** Codes such as the one above are up to the client, and so is documenting them.
- **`ske play` stays as it is.** It already shows the summary and the reason, and would not show the new fields.
- **An end by the kernel,** when the owner leaves, has neither field.
- **The owner learns the event of a request to stop.** `activity-stop` and `revoked` reach it as messages without a `seq`, so it could not name `/stop` or Ctrl-T as the cause. Both messages get the `seq` of their event.
- **It is compatible.** An older kernel ignores fields that it does not know, so a client can always send them, and only loses the information. No capability is needed. Older clients have to ignore what they do not know, which the protocol already asks of them.

## Where

- `src/service/messages.ts`: read and check the fields.
- `src/service/client.ts`: the check that `causedBy` is not in the future, as for `start-activity`.
- `src/service/activities.ts`, `src/session/event.ts`: keep them in the event.
- `src/service/activities.ts`, `src/session/control.ts`: the `seq` in `activity-stop` and `revoked`.
- `src/session/journal.ts`: count `data` toward the size of the event.
- `docs/client-protocol.md`: the table, the description of the end, and the example.
- `examples/activity-client.ts`: show both.

`skeria-client-core` then takes them in `ActivityEnd`. That is a change of its own there.

## Tests

- Both fields come back in the live event, in `history` and in the replay of a saved session.
- Without them, the event is exactly as before.
- A `causedBy` in the future, `data` that is too large and wrong types are refused, and the activity goes on.
- An end after the owner has left has neither.
- `activity-stop` and `revoked` name the event that the history has.

## Decisions

By the _user_, 2026-12-27: the `seq` in both messages, and 4 KiB for `data`.

## Increments, each with a review

1. The kernel, its documents and the example.
2. `ActivityEnd` in `skeria-client-core`.

The codes for walks are planned in `skeria-lostsouls`, in `.ai/blackboard/workplan.md`.
