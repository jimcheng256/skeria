# Client protocol

How a program follows a running session. Version 1, read-only for now.

Connect to the Unix socket `NAME.sock`; [Files](usage.md#files) says where it is. Both sides send one JSON object per line, in UTF-8. Every object has `"v":1`. Ignore fields and message types that you do not know.

Try it from a shell:

```sh
(echo '{"v":1,"id":"1","op":"subscribe","after":0}'; sleep 5) |
  nc -U ~/.local/state/skeria/run/demo.sock
```

## Requests

A request needs an `id`, a string of up to 128 characters that comes back in the answer. A request can be up to 64 KiB long.

| `op`          | Fields                                    | Answer                              |
| ------------- | ----------------------------------------- | ----------------------------------- |
| `status`      |                                           | `status`                            |
| `sessions`    |                                           | `sessions`: every saved session     |
| `subscribe`   | `after`, `session`, `kinds`, all optional | `subscribed`, then events           |
| `unsubscribe` |                                           | `unsubscribed`. No events follow it |

- **`after`** is the number of the last event you have handled. Use 0 for everything. Without it, you get only what is new.
- **`session`** is the ID of an earlier session. Without it, you get the running one.
- **`kinds`** is a list of the event kinds you want, such as `["line"]`.

A client can have one subscription at a time.

## Messages

| `type`      | Meaning                                                                                             |
| ----------- | --------------------------------------------------------------------------------------------------- |
| `hello`     | Sent first, with the `session` ID, its `name` and the number of its `latest` event                  |
| `event`     | One `event`. `replay` is true if it happened before you subscribed                                  |
| `gap`       | Events `from` to `to` cannot be returned. `reason` is `not-recorded`, `damaged` or `truncated`      |
| `live`      | The replay is complete. What follows is new                                                         |
| `tail`      | The unfinished line at the end of the output. Replaces the last one                                 |
| `recording` | Whether history is being saved: `state` is `recording` or `degraded`, and `lost` counts lost events |
| `end`       | An earlier session has been sent to its end. You can subscribe again                                |
| `error`     | A request failed, with a `code` and a `message`                                                     |
| `bye`       | Skeria is stopping                                                                                  |

```jsonl
{"v":1,"type":"subscribed","id":"1","session":"01a28d88-…","through":2}
{"v":1,"type":"event","replay":true,"event":{"v":1,"session":"01a28d88-…","seq":2,"time":"2026-12-19T09:00:50.301Z","generation":1,"kind":"line","ending":"newline","text":"North Road"}}
{"v":1,"type":"live"}
{"v":1,"type":"tail","tail":{"session":"01a28d88-…","generation":1,"revision":7,"time":"2026-12-19T09:00:51.020Z","text":"Name: "}}
```

## Events

`session` and `seq` identify an event for good. `seq` counts up from 1 without skipping and alone decides the order. `generation` counts connections to the game.

| `kind`         | Fields                                                                       |
| -------------- | ---------------------------------------------------------------------------- |
| `line`         | `text` and `ending`, with `spans` and `controls` if it has any               |
| `input`        | `text`, or `"omitted":"echo"` if the game had turned off echo                |
| `input-failed` | `input`, the `seq` of the command, and `outcome`: `discarded` or `uncertain` |
| `connection`   | `state`: `open` or `closed`, with `host`, `port` and, when closed, a `cause` |
| `option`       | A Telnet option that changed: `side`, `option` and `enabled`                 |
| `diagnostic`   | `message`: something the game sent that Skeria could not use                 |

A line's `ending` is `newline`, `ga` or `eor` for a marked prompt, `closed` if the connection ended, or `limit` if it was too long and the next line continues it.

A line's `time` is when it began to arrive. It can be earlier than that of the events before it.

## Styles

`text` has no escape sequences. They are kept beside it, with positions counted in UTF-16 units, as in JavaScript strings.

- **`spans`** say how parts of the text look: `start`, `end` (not included) and `style`. A style has any of `bold`, `faint`, `italic`, `blink`, `inverse`, `hidden` and `strike`, all `true`, and `underline`, `foreground` and `background`. A color is a palette number from 0 to 255 or a string such as `"#ff8700"`.
- **`controls`** hold everything that was taken out of the text, exactly as it was sent: `at`, `sequence` and `meaning`. Insert each `sequence` before the character at its position, in order, to rebuild the original line.

| `meaning` | The sequence                                 |
| --------- | -------------------------------------------- |
| `style`   | Is fully described by the spans              |
| `unknown` | Was not understood, or only in part          |
| `broken`  | Never ended. Do not send it to a terminal    |
| `return`  | Is a carriage return at the edge of the line |

## Writing a reliable client

- Save the `session` and `seq` of the last event you handled. After a restart, subscribe with that `seq` as `after`. If `hello` shows another session, that one has ended, so read the rest of it with `session`.
- Read at your own pace. A slow or suspended client misses nothing and delays nobody.
- While catching up, do not act on events with `replay` true, or you will react to the past.
- Act on whole lines. Use a `tail` only to recognize a prompt that the game does not mark.
