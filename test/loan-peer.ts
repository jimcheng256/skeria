// The pipe lets a fixture suspend this socket owner at an exact barrier.
import { createConnection } from "node:net";
const path = process.argv[2];
if (!path) throw new Error("missing path");
const socket = createConnection(path);
process.stdin.pipe(socket);
socket.pipe(process.stdout);
