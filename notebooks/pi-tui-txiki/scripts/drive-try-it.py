"""Runs dist/try-it in a pretend terminal. One argument: use, leave or speed."""
import fcntl, os, pty, re, select, signal, struct, subprocess, sys, tempfile, termios, time
from concurrent.futures import ThreadPoolExecutor

PROGRAM = os.path.join(os.path.dirname(__file__), "..", "dist", "try-it")


class Run:
    def __init__(self, *args, columns=100, rows=30):
        self.master, self.slave = pty.openpty()
        self.size(columns, rows)
        os.set_blocking(self.master, False)
        # macOS closes the terminal with the process that leads its session. So
        # that is a shell, which also notes the settings before and after.
        self.notes = tempfile.NamedTemporaryFile("r+")
        script = 'trap "" INT; stty -g >"$0"; (trap - INT; exec "$@"); code=$?; stty -g >>"$0"; exit $code'
        self.process = subprocess.Popen(
            ["/bin/sh", "-c", script, self.notes.name, PROGRAM, *map(str, args)], stdin=self.slave, stdout=self.slave,
            stderr=self.slave, start_new_session=True,
            preexec_fn=lambda: fcntl.ioctl(0, termios.TIOCSCTTY, 0))
        self.raw = b""
        self.screen = {}
        self.parsed = 0
        self.wait(lambda: self.find("/help for help"), "the first screen")
        # What a terminal with the Kitty keyboard protocol would answer.
        self.type("\x1b[?7u\x1b[?62c")

    @property
    def pid(self):
        return int(subprocess.check_output(["pgrep", "-P", str(self.process.pid)]))

    def size(self, columns, rows):
        fcntl.ioctl(self.master, termios.TIOCSWINSZ, struct.pack("HHHH", rows, columns, 0, 0))

    def type(self, text):
        data = text.encode()
        while data:
            # It may be waiting for us to read before it reads any more.
            self.read(0)
            if select.select([], [self.master], [], 0.01)[1]:
                data = data[os.write(self.master, data[:256]):]

    def read(self, seconds):
        end = time.perf_counter() + seconds
        while True:
            left = max(0, end - time.perf_counter())
            if not select.select([self.master], [], [], left)[0]:
                return
            self.raw += os.read(self.master, 65536)
            self.parse()
            if left == 0:
                return

    def parse(self):
        """Rows are always drawn whole, so this needs no real terminal."""
        end = self.raw.rfind(b"\x1b[?2026l", self.parsed)
        if end <= self.parsed:
            return
        new = self.raw[self.parsed:end].decode(errors="replace")
        self.parsed = end
        for part in re.split(r"(?=\x1b\[\d+;1H\x1b\[2K|\x1b\[2J)", new):
            if part.startswith("\x1b[2J"):
                self.screen = {}
            found = re.match(r"\x1b\[(\d+);1H\x1b\[2K(.*)", part, re.S)
            if found:
                text = re.sub(r"\x1b(\[[\d;?]*[A-Za-z]|\][^\x07]*\x07)", "", found[2])
                self.screen[int(found[1])] = text.rstrip()

    def find(self, text):
        return any(text in row for row in self.screen.values())

    def wait(self, test, what, seconds=10):
        end = time.time() + seconds
        while not test():
            self.read(0.005)
            if time.time() > end:
                raise AssertionError(f"no {what}\n" + self.show())

    def show(self):
        return "\n".join(f"{row:3} {self.screen[row]}" for row in sorted(self.screen))

    def left(self, seconds=5):
        """Wait until it ends, and check that the terminal is as before."""
        end = time.time() + seconds
        while self.process.poll() is None:
            self.read(0.01)
            assert time.time() < end, "it did not end"
        self.read(0.05)
        text = self.raw.decode(errors="replace")
        wrong = []
        modes = {}
        for number, on in re.findall(r"\x1b\[\?(\d+)([hl])", text):
            modes[number] = on
        for number, on in modes.items():
            if on != ("h" if number in ("7", "25") else "l"):
                wrong.append(f"mode {number} is {on}")
        if text.count("\x1b[>7u") != text.count("\x1b[<u"):
            wrong.append("the keyboard protocol")
        # Keys must be given back on the screen that they were taken on.
        if text.find("\x1b[<u") > text.rfind("\x1b[?1049l"):
            wrong.append("the keyboard protocol, after the screen")
        before, after = open(self.notes.name).read().split()
        if before != after:
            wrong.append("raw mode")
        assert not wrong, ", ".join(wrong)
        return self.process.returncode, text[text.rfind("\x1b[?1049l"):]

    def close(self):
        if self.process.poll() is None:
            os.killpg(self.process.pid, signal.SIGKILL)
        # First, because a process cannot end on macOS while nobody reads what
        # it wrote.
        os.close(self.slave)
        os.close(self.master)
        self.process.wait()

    def top(self):
        """The upper rows, without the end, where a scrollbar comes and goes."""
        return [(self.screen.get(row) or "")[:45].rstrip() for row in range(1, 20)]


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
    "use": [use_typing, use_scrolling, use_pasting, use_copying],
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
