"""A pretend terminal for trying programs automatically."""
import fcntl, os, pty, re, select, signal, struct, subprocess, tempfile, termios, time


class Run:
    """A program in a pretend terminal, and what is on its screen."""

    def __init__(self, program, *args, ready, columns=100, rows=30, env=None):
        self.master, self.slave = pty.openpty()
        self.size(columns, rows)
        os.set_blocking(self.master, False)
        # macOS closes the terminal with the process that leads its session. So
        # that is a shell, which also notes the settings before and after.
        self.notes = tempfile.NamedTemporaryFile("r+")
        script = 'trap "" INT; stty -g >"$0"; (trap - INT; exec "$@"); code=$?; stty -g >>"$0"; exit $code'
        self.process = subprocess.Popen(
            ["/bin/sh", "-c", script, self.notes.name, program, *map(str, args)], stdin=self.slave, stdout=self.slave,
            stderr=self.slave, start_new_session=True, env=env,
            preexec_fn=lambda: fcntl.ioctl(0, termios.TIOCSCTTY, 0))
        self.raw = b""
        self.screen = {}
        self.styled = {}  # The same rows, with their escape sequences
        self.parsed = 0
        self.wait(lambda: self.find(ready), "the first screen")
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
                self.styled[int(found[1])] = found[2]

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

    def drag(self, start, end):
        """Select with the mouse, from one (column, row) to another."""
        self.type("\x1b[<0;%d;%dM" % start)
        self.type("\x1b[<32;%d;%dM" % end)
        self.type("\x1b[<0;%d;%dm" % end)

    def highlighted(self, first):
        """The rows from `first` on with highlighted text. A cursor is blank."""
        return [row for row, text in sorted(self.styled.items()) if row >= first
                and any(part.strip() for part in re.findall(r"\x1b\[7m([^\x1b]*)", text))]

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
