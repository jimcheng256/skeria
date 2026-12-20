"""Runs dist/try-it in a pretend terminal. One argument: use, leave or speed."""
import os, re, signal, subprocess, sys, time
from concurrent.futures import ThreadPoolExecutor

import pretend

PROGRAM = os.path.join(os.path.dirname(__file__), "..", "dist", "try-it")


def Run(*args):
    return pretend.Run(PROGRAM, *args, ready="/help for help")


def use_typing():
    run = Run(2000, 200)
    try:
        draft = ""
        for character in "say the quick brown fox, café 市場!" * 2:
            draft += character
            run.type(character)
            run.wait(lambda: run.find(draft.rstrip()), f"draft {draft!r}", 2)
        run.type("\r")
        run.wait(lambda: not any("/help" not in row and row.startswith("say") for row in run.screen.values()), "empty composer")
        return "typing while 200 lines a second arrive"
    finally:
        run.close()


def use_scrolling():
    run = Run(2000, 100)
    try:
        run.type("draft")
        run.type("\x1b[5~\x1b[5~")
        run.wait(lambda: run.find("scrolled back") and run.find("draft"), "scrolled view")
        run.read(0.3)
        top = run.top()
        run.read(1)
        now = run.top()
        assert top == now, f"the view moved: {[(n + 1, *pair) for n, pair in enumerate(zip(top, now)) if pair[0] != pair[1]][:4]}"
        run.type("ing")
        run.wait(lambda: run.find("drafting"), "more of the draft")
        assert top == run.top(), "typing moved the view"
        # Turn the wheel until an entry starts in the first row.
        for _ in range(300):
            if run.top()[0].startswith("#"):
                break
            run.type("\x1b[<64;5;5M")
            run.read(0.05)
        first = run.top()[0].split()[0]
        assert first.startswith("#"), "no entry starts at the top"
        run.size(60, 20)
        run.wait(lambda: len(run.screen) <= 20 and run.find("drafting"), "the new size")
        for _ in range(2):  # At once, and after the rest has been wrapped again
            assert run.top()[0].split()[:1] == [first], f"not {first} after resizing: {run.top()[:3]}"
            run.read(0.6)
        assert run.top()[0].split()[:1] == [first], f"not {first} in the end: {run.top()[:3]}"
        run.type("\x1b[1;5F")
        run.wait(lambda: run.find("at the end"), "the end")
        return "scrolling back, typing there and resizing"
    finally:
        run.close()


def use_pasting():
    run = Run(500, 50)
    try:
        run.type("\x1b[200~one\ntwo\x1b[201~")
        run.wait(lambda: run.find("two"), "pasted text")
        assert not run.find("> one"), "pasting sent it"
        run.type("\r")
        run.wait(lambda: run.find("> one") and run.find("> two"), "both lines")
        big = "\n".join(f"line {n}" for n in range(3000))
        run.type(f"\x1b[200~{big}\x1b[201~")
        run.wait(lambda: run.find("paste #"), "a large paste")
        run.type("\r")
        run.wait(lambda: run.find("> line 2999"), "its last line")
        # Keys cut in two by a slow connection
        run.type("\x1b")
        run.type("[5~")
        run.wait(lambda: run.find("scrolled back"), "a key in two parts")
        return "pasting, and a key in two parts"
    finally:
        run.close()


def use_copying():
    run = Run(0, 0)
    try:
        run.type("hello brave world\r")
        run.wait(lambda: run.find("> hello brave world"), "the line")
        row = next(n for n, text in run.screen.items() if "> hello" in text)
        run.type(f"\x1b[<0;9;{row}M\x1b[<32;13;{row}M\x1b[<0;13;{row}m")
        run.wait(lambda: b"\x1b]52;c;YnJhdmU=" in run.raw or b"\x1b]52;c;" in run.raw, "copied text")
        import base64
        found = re.search(rb"\x1b\]52;c;([^\x07]*)", run.raw)[1]
        copied = base64.b64decode(found).decode()
        assert copied in ("brave", "brav"), f"copied {copied!r}"
        return "selecting and copying"
    finally:
        run.close()


def use_highlighting():
    """What was selected in the composer must not color what moves there."""
    for what, key in [("a letter", "x"), ("sending", "\r"), ("deleting a line", "\x15\x7f"), ("a new line", "\x1b[13;2u")]:
        run = Run(200, 0)
        try:
            run.type("\x1b[200~first line\nsecond line\nthird line\x1b[201~")
            run.wait(lambda: run.find("third line"), "three lines")
            top = next(row for row, text in run.screen.items() if text.startswith("first line"))
            divider = top - 1
            # The second ends on the divider.
            for end in (top, divider):
                run.drag((8, top + 2), (3, end))
                run.wait(lambda: run.highlighted(divider) == list(range(end, top + 3)), f"a selection from row {end}")
            run.type(key)
            run.wait(lambda: run.highlighted(divider) == [], f"an end of the selection after {what}", 2)
        finally:
            run.close()
    return "a selection in the composer ends when its text changes"


def use_label():
    """It must not depend on how wide the terminal draws the text before it."""
    run = Run(400, 0)
    try:
        run.type("\x1b[5~")
        for columns in (100, 81, 60):
            run.size(columns, 30)
            label = " newest below: ctrl+end "
            column = (columns - len(label)) // 2 + 1
            wanted = f"\x1b[{column}G\x1b[7m{label}"
            run.wait(lambda: any(wanted in text for text in run.styled.values()), f"label at column {column} of {columns}", 3)
        return "the label goes to its own column"
    finally:
        run.close()


def use_scrollbar():
    """Like the label, it must not depend on the text before it."""
    run = Run(400, 0)
    try:
        for columns in (100, 61):
            run.size(columns, 30)
            run.wait(lambda: any(len(text) == columns for text in run.screen.values()), "the new size")
            run.type("\x1b[5~")
            run.wait(lambda: any("┃" in text for text in run.styled.values()), "a scrollbar")
            for text in run.styled.values():
                assert text.count("┃") == len(re.findall(rf"\x1b\[{columns}G\x1b\[37m┃", text)), repr(text)
        return "the scrollbar goes to the last column"
    finally:
        run.close()


def leave(how, act, code, message=None):
    def test():
        run = Run(300, 100)
        try:
            run.read(0.2)
            act(run)
            found, after = run.left()
            assert found == code, f"exit status {found}, not {code}"
            assert message is None or message in after, f"no message: {after[-200:]!r}"
            return f"leaving by {how}: exit status {code}, terminal restored"
        except AssertionError as error:
            raise AssertionError(f"leaving by {how}: {error}") from None
        finally:
            run.close()
    return test


send = lambda number: lambda run: os.kill(run.pid, number)
asked = "a failure that was asked for"
tests = {
    "use": [use_typing, use_scrolling, use_pasting, use_copying, use_highlighting, use_label, use_scrollbar],
    "leave": [
        leave("/quit", lambda run: run.type("/quit\r"), 0, "keys"),
        leave("ctrl+c", lambda run: run.type("\x1b[99;5u"), 0, "keys"),
        leave("SIGTERM", send(signal.SIGTERM), 143),
        leave("SIGINT", send(signal.SIGINT), 130),
        leave("SIGHUP", send(signal.SIGHUP), 129),
        *[leave(f"an error in {how}", lambda run, how=how: run.type(f"/fail {how}\r"), 1, asked)
          for how in ("timer", "microtask", "promise", "input")],
    ],
}


def speed(entries, rate, keys=300):
    run = Run(entries, rate)
    try:
        run.read(1.5)
        usage = lambda: subprocess.check_output(
            ["ps", "-o", "time=", "-p", str(run.pid)], text=True).split()
        seconds = lambda text: sum(float(part) * 60 ** n for n, part in enumerate(reversed(text.split(":"))))
        started, cpu = time.time(), seconds(usage()[0])
        run.read(4)
        idle = (seconds(usage()[0]) - cpu) / (time.time() - started)
        delays = []
        draft = ""
        for n in range(keys):
            if len(draft) >= 60:
                run.type("\x1b[99;5u")
                run.wait(lambda: not run.find(draft[:8]), "empty composer")
                draft = ""
            draft += "QZXJKVWB"[(n * 5 + n // 8) % 8]
            begun = time.perf_counter()
            run.type(draft[-1])
            while not run.find(draft):
                run.read(0.002)
                assert time.perf_counter() - begun < 3, "a key was lost\n" + run.show()
            delays.append((time.perf_counter() - begun) * 1000)
            run.read(0.013)
        footprint = subprocess.check_output(["footprint", str(run.pid)], text=True)
        memory = re.search(r"Footprint: (\d+ \w+)", footprint)[1]
        delays.sort()
        at = lambda part: delays[min(len(delays) - 1, int(len(delays) * part))]
        return (f"{entries:6} entries, {rate:5} lines/s: key to screen {at(.5):5.1f} ms, 99% {at(.99):5.1f},"
                f" longest {delays[-1]:5.1f}; processor {idle:4.0%}; {memory} memory")
    finally:
        run.close()


if sys.argv[1] == "speed":
    for entries, rate in [(1000, 5), (10000, 5), (10000, 100), (10000, 1000), (50000, 100)]:
        print(speed(entries, rate), flush=True)
else:
    group, number = sys.argv[1], sys.argv[2:]
    if number:
        try:
            print("right:", tests[group][int(number[0])]())
        except Exception as error:
            sys.exit(f"WRONG: {type(error).__name__} {error}")
    else:
        # Each in a process of its own, because forking from a thread can hang.
        def one(number):
            return subprocess.run([sys.executable, __file__, group, str(number)],
                                  capture_output=True, text=True, timeout=60)
        with ThreadPoolExecutor(4) as pool:
            results = list(pool.map(one, range(len(tests[group]))))
        for result in results:
            print((result.stdout + result.stderr).strip())
        sys.exit(any(result.returncode for result in results))
