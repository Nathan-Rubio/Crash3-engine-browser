"""A small client for DuckStation's GDB server (Settings > Advanced, or [Debug] in settings.ini). Attaching pauses the
game: the first command must be cmd('?'), and the game only runs inside cont()."""
import socket
import time


class Gdb:
    def __init__(self, port=2345, timeout=60):
        for _ in range(40):
            try:
                self.sock = socket.create_connection(("127.0.0.1", port), 2)
                break
            except OSError:
                time.sleep(0.5)
        else:
            raise SystemExit("no GDB server on port %d: is DuckStation running with it turned on?" % port)
        self.sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        self.sock.settimeout(timeout)
        self.buf = b""
        self.max = 0x1000  # bytes per memory read; bigger reads come back cut short

    def _send(self, text):
        d = text.encode()
        self.sock.sendall(b"$" + d + b"#%02x" % (sum(d) & 255))

    def _recv(self):
        while True:
            while b"#" not in self.buf or len(self.buf) < self.buf.index(b"#") + 3:
                r = self.sock.recv(1 << 20)
                if not r:
                    raise EOFError("DuckStation closed the connection")
                self.buf += r
            i, j = self.buf.find(b"$"), self.buf.index(b"#")
            packet, self.buf = self.buf[i + 1:j], self.buf[j + 3:]
            if i < 0 or i > j:
                continue
            self.sock.sendall(b"+")
            return packet.decode("latin1")

    def cmd(self, text):
        self._send(text)
        return self._recv()

    def cont(self):
        """Runs until the next breakpoint."""
        return self.cmd("c")

    def pause(self):
        self.sock.sendall(b"\x03")
        return self._recv()

    def read(self, addr, size):
        out = b""
        while size:
            n = min(size, self.max)
            r = self.cmd("m%x,%x" % (addr, n))
            if len(r) != 2 * n:
                raise ValueError("read of %x bytes at %08x failed: %s" % (n, addr, r[:20]))
            out += bytes.fromhex(r)
            addr, size = addr + n, size - n
        return out

    def r32(self, addr):
        return int.from_bytes(self.read(addr, 4), "little", signed=True)

    def u32(self, addr):
        return self.r32(addr) & 0xFFFFFFFF

    def write(self, addr, data):
        return self.cmd("M%x,%x:%s" % (addr, len(data), data.hex()))

    def w32(self, addr, value):
        return self.write(addr, (value & 0xFFFFFFFF).to_bytes(4, "little"))

    def breakpoint(self, addr):
        return self.cmd("Z0,%x,4" % addr)

    def clear(self, addr):
        return self.cmd("z0,%x,4" % addr)
