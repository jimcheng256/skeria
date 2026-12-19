# TextDecoder corrupts valid text after a truncated UTF-8 sequence

## Summary

When a multibyte UTF-8 sequence is cut short after at least two valid bytes, `TextDecoder` decodes the valid characters after it incorrectly. With `{ stream: true }`, the damage carries over into later `decode()` calls, so one truncated character can corrupt the non-ASCII text in the rest of the stream.

## Environment

- txiki.js v26.11.0
- macOS 26.7.4, x86_64

`src/text-coding.c` is identical on `master` as of 2026-12-19. I have not built or run `master`.

## Minimal case

The input is `e2 82 c3 a9`. `e2 82` is the start of a three-byte character that was cut short. `c3 a9` is a valid `é`.

| Decoder              | Result              |
| -------------------- | ------------------- |
| Expected             | `U+FFFD U+00E9`     |
| Node.js 22.22.1      | `U+FFFD U+00E9`     |
| Python 3.15.0        | `U+FFFD U+00E9`     |
| Perl 5.34.1          | `U+FFFD U+00E9`     |
| **txiki.js 26.11.0** | **`U+FFFD U+FFFD`** |

### txiki.js and Node.js

Save this as `repro.js`:

```js
const bytes = new Uint8Array([0xe2, 0x82, 0xc3, 0xa9]);
const text = new TextDecoder().decode(bytes);
console.log(
  Array.from(
    text,
    (c) => "U+" + c.codePointAt(0).toString(16).toUpperCase().padStart(4, "0"),
  ).join(" "),
);
```

Run it with txiki.js, which prints `U+FFFD U+FFFD`:

```sh
tjs run repro.js
```

Run it with Node.js, which prints `U+FFFD U+00E9`:

```sh
node repro.js
```

### Python

Prints `U+FFFD U+00E9`:

```sh
python3 -c 'print(" ".join(f"U+{ord(c):04X}" for c in b"\xe2\x82\xc3\xa9".decode("utf-8", "replace")))'
```

### Perl

Prints `U+FFFD U+00E9`:

```sh
perl -MEncode -e 'print join(" ", map { sprintf "U+%04X", ord } split //, decode("UTF-8", "\xe2\x82\xc3\xa9")), "\n"'
```

## Effect on a stream

Save this as `stream.js`. Everything after the first chunk is valid:

```js
const encoder = new TextEncoder();
const decoder = new TextDecoder();
let text = decoder.decode(new Uint8Array([0xe2, 0x82]), { stream: true });
for (const chunk of ["X", " café", " naïve", " €", " 😀", " end"])
  text += decoder.decode(encoder.encode(chunk), { stream: true });
console.log(text);
```

| Command             | Output                   |
| ------------------- | ------------------------ |
| `node stream.js`    | `�X café naïve € 😀 end` |
| `tjs run stream.js` | `�X caf� na�ve � � end`  |

## Likely cause

In `tjs_utf8_decoder_handler()` in `src/text-coding.c`, the branch for an unexpected byte resets `bytes_needed` but not `bytes_seen`:

```c
} else if (byte < d->lower_bound || byte > d->upper_bound) {
    d->bytes_needed = 0;
    d->lower_bound = 0x80;
    d->upper_bound = 0xbf;
    (*data)--;  // rewind one
    return TJS_TEXT_CODING_RESULT_ERROR;
}
```

The leftover `bytes_seen` makes the later check `bytes_seen != bytes_needed` wrong for the next multibyte character. The [Encoding Standard's UTF-8 decoder](https://encoding.spec.whatwg.org/#utf-8-decoder) resets its code point, bytes needed and bytes seen at this step.

## Possible fix

```diff
     } else if (byte < d->lower_bound || byte > d->upper_bound) {
         d->bytes_needed = 0;
+        d->bytes_seen = 0;
         d->lower_bound = 0x80;
```

I have not built txiki.js with this change. I modeled the function in JavaScript and ran 65,536 four-byte sequences through it. Without the reset, the model matched txiki.js on all of them. With it, the model matched Node.js on all of them.

## Existing reports

I searched open and closed issues and pull requests and found no report of this. #447 mentions a different difference in how replacement characters are counted.
