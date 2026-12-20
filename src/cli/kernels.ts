import { endpointFor } from "../kernel/endpoint.ts";
import { withDeadline } from "../runtime/deadline.ts";
import { messageOf } from "../runtime/errors.ts";
import { systemFiles } from "../runtime/files.ts";
import type { Locations } from "../runtime/locations.ts";
import type { Status } from "../service/messages.ts";
import { KernelClient } from "./kernel-client.ts";

const answerMilliseconds = 2_000;

/** Connect to a running kernel. */
export async function connect(name: string, locations: Locations) {
  const client = await KernelClient.connect(
    endpointFor(name, locations).socket,
  );
  if (client === undefined) throw new Error(`"${name}" is not running`);
  return client;
}

export async function statusOf(client: KernelClient): Promise<Status> {
  await client.request("status");
  return (await client.expect("status")).status;
}

export interface RunningKernel {
  readonly name: string;
  readonly client: KernelClient;
  /** Absent if it did not answer. `problem` then says why. */
  readonly status?: Status;
  readonly problem?: string;
}

/** Every running kernel, by name. The caller closes the clients. */
export async function inspectAll(
  locations: Locations,
): Promise<RunningKernel[]> {
  const names = (await kernelNames(locations)).sort();
  const found = await Promise.all(
    names.map((name) => inspect(name, locations)),
  );
  return found.filter((kernel) => kernel !== undefined);
}

/** False once the connection has ended, when the kernel is about to stop. */
export const isInUse = ({ status }: RunningKernel) =>
  status === undefined || !["idle", "closed"].includes(status.connection.name);

/** Returns undefined if no kernel with this name is running. */
async function inspect(
  name: string,
  locations: Locations,
): Promise<RunningKernel | undefined> {
  const client = await KernelClient.connect(
    endpointFor(name, locations).socket,
  );
  if (client === undefined) return undefined;
  try {
    const status = await withDeadline(
      statusOf(client),
      answerMilliseconds,
      "its answer",
    );
    return { name, client, status };
  } catch (error) {
    return { name, client, problem: `no status: ${messageOf(error)}` };
  }
}

/** One line about a kernel, for people. */
export function describeKernel({
  name,
  status,
  problem,
}: RunningKernel): string {
  if (status === undefined) return `${name}  ${problem ?? ""}`;
  const { host, port, connection, clients } = status;
  // Whoever asked is a client, too.
  const others = clients - 1;
  return `${name}  ${host}:${port}  ${connection.name}, ${others} ${others === 1 ? "client" : "clients"}`;
}

/** The names of kernels that may be running. A crash leaves its name behind. */
async function kernelNames({ runtime }: Locations): Promise<string[]> {
  const files = await systemFiles.list(runtime);
  return files.flatMap((file) =>
    file.endsWith(".sock") ? [file.slice(0, -".sock".length)] : [],
  );
}
