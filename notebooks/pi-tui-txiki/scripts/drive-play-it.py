"""Runs dist/play-it on a real ske session, with a game of its own.

Needs ../../dist/ske: run `npm run build` in the repository first. Everything
is in a temporary folder, and no existing session is touched.
"""
import json, os, pathlib, re, shutil, signal, socket, subprocess, sys, tempfile, threading, time
from concurrent.futures import ThreadPoolExecutor

import pretend

HERE = pathlib.Path(__file__).resolve().parent
PROGRAM = HERE.parent / "dist" / "play-it"
SKE = HERE.parents[2] / "dist" / "ske"
ECHO_ON, ECHO_OFF = b"\xff\xfb\x01", b"\xff\xfc\x01"


class World:
    """A game, and a ske session that is connected to it."""

    def __init__(self):
        self.root = tempfile.mkdtemp(prefix="ske-play-", dir="/tmp")
        self.env = {"PATH": "/usr/bin:/bin", "HOME": self.root, "TJS_HOME": self.root + "/tjs",
                    "XDG_DATA_HOME": self.root + "/data", "XDG_STATE_HOME": self.root + "/state"}
        self.server = socket.create_server(("127.0.0.1", 0))
        self.received = b""
        self.runs = []
        self.pid = json.loads(self.ske("start", "demo", "127.0.0.1", self.server.getsockname()[1], "--json"))["pid"]
        self.game, _ = self.server.accept()
        threading.Thread(target=self.listen, daemon=True).start()

    def listen(self):
        try:
            while data := self.game.recv(65536):
                self.received += data
        except OSError:
            pass

    def ske(self, *args):
        return subprocess.run([SKE, *map(str, args)], env=self.env, check=True, timeout=20,
                              capture_output=True, text=True).stdout

    def play(self, *args, ready="in control"):
        run = pretend.Run(PROGRAM, "demo", *args, ready=ready, env=self.env)
        self.runs.append(run)
        return run

    def send(self, data):
        self.game.sendall(data.encode() if isinstance(data, str) else data)

    def lines(self):
        """The commands that the game received, without Telnet's options."""
        data = re.sub(rb"\xff\xfa.*?\xff\xf0|\xff[\xfb-\xfe].", b"", self.received, flags=re.S)
        return data.decode().split("\r\n")[:-1]

    def expect(self, run, lines):
        run.wait(lambda: self.lines() == lines, f"{lines} at the game, but {self.lines()}", 5)

    def close(self):
        for run in self.runs:
            run.close()
        self.game.close()
        self.server.close()
        try:
            os.kill(self.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        shutil.rmtree(self.root, ignore_errors=True)


def showing(world):
    world.send("\x1b[32mGreen\x1b[0m and \x1b[1;38;2;255;135;0morange\x1b[0m 市場\r\n\x1b[1;31mHP 10\x1b[0m > ")
    run = world.play()
    run.wait(lambda: run.find("HP 10 >"), "the unfinished line")
    row = next(n for n, text in run.screen.items() if text.startswith("Green"))
    assert "\x1b[32mGreen" in run.styled[row], run.styled[row]
    assert "\x1b[1;38;2;255;135;0morange" in run.styled[row], run.styled[row]
    assert "\x1b[1;31mHP 10" in run.styled[row + 1], run.styled[row + 1]
    world.send("and more")
    run.wait(lambda: run.find("HP 10 > and more"), "more of it")
    world.send(" done\r\nNext")
    run.wait(lambda: run.find("Next"), "the next line")
    assert sum("HP 10" in text for text in run.screen.values()) == 1, "the line is there twice\n" + run.show()
    return "colors, and an unfinished line that is finished in place"


def sending(world):
    run = world.play()
    run.type("look\r")
    world.expect(run, ["look"])
    run.wait(lambda: run.find("> look"), "the command")
    run.type("\r")
    world.expect(run, ["look", ""])
    run.type("\x1b[200~north\neast\x1b[201~\r")
    world.expect(run, ["look", "", "north", "east"])
    return "sending commands, an empty line and two pasted ones"


def hiding(world):
    run = world.play()
    run.type("half a command")
    run.wait(lambda: run.find("half a command"), "the draft")
    row = next(row for row, text in run.screen.items() if text.startswith("half a command"))
    run.drag((1, row), (6, row))
    run.wait(lambda: run.highlighted(row) == [row], "a selection")
    world.send(b"Password: " + ECHO_ON)
    run.wait(lambda: run.find("hidden:"), "hidden input")
    run.wait(lambda: run.highlighted(row - 1) == [], "an end of the selection")
    seen = len(run.raw)
    run.type("s3cretX\x7f\r")
    world.expect(run, ["s3cret"])
    run.wait(lambda: run.find("> (hidden)"), "the hidden command")
    world.send(ECHO_OFF + b"\r\nWelcome\r\n")
    run.wait(lambda: run.find("Welcome") and run.find("half a command"), "the draft again")
    run.type("\x1b[A")
    run.read(0.2)
    assert b"s3cret" not in run.raw, "the password was shown"
    # Another client that comes while it is hidden learns that, too.
    world.send(b"Again: " + ECHO_ON)
    run.wait(lambda: run.find("hidden:"), "hidden input again")
    late = world.play(ready="hidden:")
    assert late.find("watching"), late.show()
    return "hiding a password, keeping the draft, and joining while it is hidden"


def sharing(world):
    run = world.play()
    run.type("my draft")
    run.wait(lambda: run.find("my draft"), "the draft")
    world.ske("send", "demo", "stolen", "--take")
    run.wait(lambda: run.find("another client took control"), "the loss")
    run.type("\r")
    run.wait(lambda: run.find("nothing was sent"), "a refusal")
    assert run.find("my draft"), "the draft is gone"
    world.expect(run, ["stolen"])
    run.type("\x14")
    run.wait(lambda: run.find("in control"), "control")
    run.type("\r")
    world.expect(run, ["stolen", "my draft"])
    other = world.play(ready="another client has control")
    run.type("\x14")
    run.wait(lambda: run.find("watching"), "giving it back")
    world.ske("send", "demo", "free")
    world.expect(run, ["stolen", "my draft", "free"])
    other.wait(lambda: other.find("> free"), "the same output")
    return "losing control, keeping the draft, and taking and giving it back"


def ending(world):
    run = world.play()
    world.send("Goodbye.\r\nunfin")
    run.wait(lambda: run.find("unfin"), "the last line")
    world.game.shutdown(socket.SHUT_RDWR)
    run.wait(lambda: run.find("ended, ctrl+c leaves"), "the end")
    assert run.find("-- closed"), run.show()
    run.type("late\r")
    run.wait(lambda: run.find("nothing was sent"), "a refusal")
    run.type("\x03")
    run.type("\x03")
    code, _ = run.left()
    assert code == 0, code
    return "the end of the session, and leaving"


def losing(world):
    run = world.play()
    os.kill(world.pid, signal.SIGKILL)
    run.wait(lambda: run.find("stopped answering"), "the loss")
    run.type("\x03")
    assert run.left()[0] == 0
    return "a ske that is killed"


def flooding(world):
    run = world.play("5000")
    text = "".join(f"{n} \x1b[3{n % 8}mthe road runs north\x1b[0m between walls\r\n" for n in range(1, 20001))
    started = time.time()
    threading.Thread(target=world.send, args=(text,), daemon=True).start()
    slowest, draft = 0, ""
    while not run.find("20000 the road"):
        # The draft has to stay on one line of the composer.
        if len(draft) < 80:
            draft += "QZXJKVWB"[len(draft) * 5 % 8]
            begun = time.perf_counter()
            run.type(draft[-1])
            run.wait(lambda: run.find(draft), "a key")
            slowest = max(slowest, time.perf_counter() - begun)
        run.read(0.01)
        assert time.time() - started < 40, "too slow\n" + run.show()
    took = time.time() - started
    late = world.play("5000", ready="20000 the road")
    late.type("\x1b[5~")
    late.wait(lambda: late.find("scrolled back"), "scrolling")
    return f"20,000 lines at once in {took:.1f} s, with {len(draft)} keys typed, the slowest in {slowest * 1000:.0f} ms"


def practice(world):
    """The example game of the repository, on a free port."""
    game = subprocess.Popen(["node", HERE.parents[2] / "examples" / "practice-game.ts", "0"],
                            stdout=subprocess.PIPE, text=True)
    pid = None
    try:
        port = re.search(r"port (\d+)", game.stdout.readline())[1]
        pid = json.loads(world.ske("start", "practice", "127.0.0.1", port, "--json"))["pid"]
        run = pretend.Run(PROGRAM, "practice", ready="Name:", env=world.env)
        world.runs.append(run)
        run.wait(lambda: run.find("in control"), "control")
        run.type("Robin\r")
        run.wait(lambda: run.find("hidden:"), "the password")
        run.type("s3cret\r")
        run.wait(lambda: run.find("Hello, Robin."), "the greeting")
        run.type("north\r")
        run.wait(lambda: run.find("North Road"), "the next room")
        run.type("quit\r")
        run.wait(lambda: run.find("ended, ctrl+c leaves"), "the end")
        assert b"s3cret" not in run.raw, "the password was shown"
        return "the practice game, from its login to the end"
    finally:
        game.kill()
        if pid is not None:
            try:
                os.kill(pid, signal.SIGKILL)
            except ProcessLookupError:
                pass


tests = [showing, sending, hiding, sharing, ending, losing, flooding, practice]
if len(sys.argv) > 1:
    world = World()
    try:
        print("right:", tests[int(sys.argv[1])](world))
    except Exception as error:
        sys.exit(f"WRONG: {tests[int(sys.argv[1])].__name__}: {type(error).__name__} {error}")
    finally:
        world.close()
else:
    one = lambda number: subprocess.run([sys.executable, __file__, str(number)],
                                        capture_output=True, text=True, timeout=90)
    with ThreadPoolExecutor(4) as pool:
        results = list(pool.map(one, range(len(tests))))
    for result in results:
        print((result.stdout + result.stderr).strip())
    sys.exit(any(result.returncode for result in results))
