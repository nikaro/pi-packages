import { readFileSync } from "node:fs";
import { parse } from "smol-toml";
import type { PortSpec, ResourceSpec } from "smolmachines";

/** The OCI image the built-in default machine boots, built from the Dockerfile. */
export const DEFAULT_IMAGE = "git.karolak.fr/nicolas/pi-packages:3.0.7";

/**
 * The machine pi-container runs when no Smolfile is configured — the same
 * declaration shipped as the package's Smolfile, kept in sync with it by
 * test. The toolset lives in the OCI image built from the Dockerfile: init
 * commands re-run on every session start (one machine per session), so the
 * image is the only place they can be baked once.
 */
export const DEFAULT_SMOLFILE = `image = "${DEFAULT_IMAGE}"\nnet = true\n`;

/**
 * Smolfile loading. A Smolfile (TOML, see the smolvm docs) declares the whole
 * machine: image, resources, egress policy, mounts, ports and init commands —
 * the machine-level replacement for configuring a bare OCI image. pi-container
 * maps the keys it can honor onto the smolmachines MachineConfig and refuses
 * the ones it cannot: silently ignoring a restriction (an egress allow list, a
 * private-range block) would leave the sandbox more open than the file
 * declares.
 */

/** The machine-level settings a Smolfile contributes to the sandbox. */
interface SmolMachineSpec {
  /** OCI image; omitted means pi-container's default tooling image. */
  image?: string;
  /** Resource and egress settings for MachineConfig.resources. */
  resources: ResourceSpec;
  /** Guest environment variables merged into every exec. */
  guestEnv: Record<string, string>;
  /** Run every exec as this user (a passwd name or uid[:gid]). */
  user?: string;
  /** Host bind mounts in host:guest[:opts] syntax, host variables expanded. */
  mounts: string[];
  /** Host-to-guest TCP port forwards. */
  ports: PortSpec[];
  /** Commands run once as root on the machine's first start. */
  init: string[];
}

function emptySmolSpec(): SmolMachineSpec {
  return { resources: {}, guestEnv: {}, mounts: [], ports: [], init: [] };
}

function warn(file: string, message: string): void {
  console.error(`[pi-container] ${file}: ${message}`);
}

function typeWarning(file: string, key: string, expected: string): void {
  warn(file, `Smolfile key "${key}" must be ${expected}; ignoring`);
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function asPositiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}

function asBool(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function asStringArray(value: unknown): string[] | undefined {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string" && !!entry.trim())
    : undefined;
}

/**
 * Expand $VAR / ${VAR} the way the Smolfile spec describes for host paths
 * ($$ is a literal $; an unset variable expands to nothing, as in a shell).
 */
export function expandHostVars(value: string, env: NodeJS.ProcessEnv): string {
  return value.replace(
    /\$\$|\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g,
    (match, braced: string | undefined, bare: string | undefined) => {
      if (match === "$$") return "$";
      return env[(braced ?? bare) as string] ?? "";
    },
  );
}

/** Expand host variables in a volume's host part; the guest side passes through. */
function expandVolumeHost(mount: string, env: NodeJS.ProcessEnv): string {
  const separator = mount.indexOf(":");
  if (separator === -1) return mount;
  return `${expandHostVars(mount.slice(0, separator), env)}${mount.slice(separator)}`;
}

/**
 * Parse one port mapping: "8080" (host and guest), "8080:80", or an
 * equal-length one-to-one range ("5173-5180:5173-5180").
 */
function parsePort(file: string, value: string): PortSpec[] {
  if (/\/udp$/i.test(value)) {
    throw new Error(
      `${file}: UDP port mapping "${value}" is not supported; pi-container forwards TCP only`,
    );
  }
  const base = value.replace(/\/tcp$/i, "");
  const [hostPart, guestPart] = base.split(":");
  const bounds = (part: string | undefined, label: string): [number, number] => {
    if (part === undefined || part === "") {
      throw new Error(`${file}: invalid port mapping "${value}" (${label} side is empty)`);
    }
    const range = part.match(/^(\d+)-(\d+)$/);
    if (range) return [Number(range[1]), Number(range[2])];
    const port = Number(part);
    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
      throw new Error(`${file}: invalid port "${part}" in mapping "${value}"`);
    }
    return [port, port];
  };
  const host = bounds(hostPart, "host");
  const guest = guestPart === undefined ? host : bounds(guestPart, "guest");
  if (host[1] - host[0] !== guest[1] - guest[0]) {
    throw new Error(`${file}: port range lengths differ in "${value}"`);
  }
  const ports: PortSpec[] = [];
  for (let offset = 0; offset <= host[1] - host[0]; offset++) {
    ports.push({ host: host[0] + offset, guest: guest[0] + offset });
  }
  return ports;
}

/** Validate one scalar Smolfile key and assign it; warn and ignore on a bad value. */
type ScalarKey = (spec: SmolMachineSpec, value: unknown, file: string, key: string) => void;

function scalarKey<T>(
  parse: (value: unknown) => T | undefined,
  expected: string,
  set: (spec: SmolMachineSpec, value: T) => void,
): ScalarKey {
  return (spec, value, file, key) => {
    const parsed = parse(value);
    if (parsed === undefined) typeWarning(file, key, expected);
    else set(spec, parsed);
  };
}

function asEnum<const T extends string>(choices: readonly T[]): (value: unknown) => T | undefined {
  return (value) => {
    const entry = asString(value);
    return choices.find((choice) => choice === entry);
  };
}

const SCALAR_KEYS: Record<string, ScalarKey> = {
  image: scalarKey(asString, "a non-empty string", (spec, image) => {
    spec.image = image;
  }),
  cpus: scalarKey(asPositiveInt, "a positive integer", (spec, cpus) => {
    spec.resources.cpus = cpus;
  }),
  memory: scalarKey(asPositiveInt, "a positive integer (MiB)", (spec, memoryMb) => {
    spec.resources.memoryMb = memoryMb;
  }),
  storage: scalarKey(asPositiveInt, "a positive integer (GiB)", (spec, storageGb) => {
    spec.resources.storageGb = storageGb;
  }),
  overlay: scalarKey(asPositiveInt, "a positive integer (GiB)", (spec, overlayGb) => {
    spec.resources.overlayGb = overlayGb;
  }),
  net: scalarKey(asBool, "true or false", (spec, network) => {
    spec.resources.network = network;
  }),
  gpu: scalarKey(asBool, "true or false", (spec, gpu) => {
    spec.resources.gpu = gpu;
  }),
  gpu_vram: scalarKey(asPositiveInt, "a positive integer (MiB)", (spec, gpuVramMib) => {
    spec.resources.gpuVramMib = gpuVramMib;
  }),
  cuda: scalarKey(asBool, "true or false", (spec, cuda) => {
    spec.resources.cuda = cuda;
  }),
  net_backend: scalarKey(
    asEnum(["tsi", "virtio-net"]),
    '"tsi" or "virtio-net"',
    (spec, backend) => {
      spec.resources.networkBackend = backend;
    },
  ),
  disk_durability: scalarKey(
    asEnum(["full", "deferred"]),
    '"full" or "deferred"',
    (spec, durability) => {
      spec.resources.diskDurability = durability;
    },
  ),
  user: scalarKey(asString, "a non-empty string", (spec, user) => {
    spec.user = user;
  }),
};

function applyKey(
  spec: SmolMachineSpec,
  file: string,
  key: string,
  value: unknown,
  env: NodeJS.ProcessEnv,
): void {
  const scalar = SCALAR_KEYS[key];
  if (scalar) {
    scalar(spec, value, file, key);
    return;
  }
  switch (key) {
    case "env":
      return applyEnv(spec, file, value);
    case "volumes":
      return applyVolumes(spec, file, value, env);
    case "ports":
      return applyPorts(spec, file, value);
    case "init":
      return applyInit(spec, file, value);
    case "network":
      return applyNetwork(spec, file, value);
    default:
      warn(file, `ignoring Smolfile key "${key}" (not supported by pi-container)`);
  }
}

function applyEnv(spec: SmolMachineSpec, file: string, value: unknown): void {
  const entries = asStringArray(value);
  if (!entries) {
    typeWarning(file, "env", "an array of KEY=VALUE strings");
    return;
  }
  for (const entry of entries) {
    const equals = entry.indexOf("=");
    if (equals <= 0) {
      warn(file, `ignoring env entry "${entry}" (expected KEY=VALUE)`);
      continue;
    }
    spec.guestEnv[entry.slice(0, equals)] = entry.slice(equals + 1);
  }
}

function applyVolumes(
  spec: SmolMachineSpec,
  file: string,
  value: unknown,
  env: NodeJS.ProcessEnv,
): void {
  const volumes = asStringArray(value);
  if (!volumes) {
    typeWarning(file, "volumes", "an array of host:guest mount strings");
    return;
  }
  for (const volume of volumes) {
    const expanded = expandVolumeHost(volume, env);
    if (!expanded.includes(":")) {
      throw new Error(
        `${file}: volume "${volume}" has no host path; pi-container only supports host:guest bind mounts`,
      );
    }
    spec.mounts.push(expanded);
  }
}

function applyPorts(spec: SmolMachineSpec, file: string, value: unknown): void {
  const mappings = asStringArray(value);
  if (!mappings) {
    typeWarning(file, "ports", "an array of port mapping strings");
    return;
  }
  for (const mapping of mappings) spec.ports.push(...parsePort(file, mapping));
}

function applyInit(spec: SmolMachineSpec, file: string, value: unknown): void {
  const commands = asStringArray(value);
  if (commands) spec.init.push(...commands);
  else typeWarning(file, "init", "an array of shell commands");
}

function applyNetwork(spec: SmolMachineSpec, file: string, value: unknown): void {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    typeWarning(file, "network", "a table");
    return;
  }
  const resources = spec.resources;
  for (const [netKey, netValue] of Object.entries(value)) {
    if (netKey === "allow_hosts") {
      const hosts = asStringArray(netValue);
      if (hosts) resources.allowHosts = hosts;
      else typeWarning(file, `[network] ${netKey}`, "an array of hostnames");
    } else if (netKey === "allow_cidrs") {
      const cidrs = asStringArray(netValue);
      if (cidrs) resources.allowCidrs = cidrs;
      else typeWarning(file, `[network] ${netKey}`, "an array of CIDR ranges");
    } else {
      // A dropped restriction would leave the sandbox more open than the
      // Smolfile declares, so an unhonorable egress policy stops the boot.
      throw new Error(
        `${file}: [network] "${netKey}" cannot be honored by pi-container; ` +
          "only allow_hosts and allow_cidrs are supported",
      );
    }
  }
}

/**
 * Validate a Smolfile's TOML into a machine spec. Unknown keys warn and are
 * ignored (pi-container honors a subset of the format); a Smolfile whose
 * egress policy cannot be honored throws instead.
 */
export function parseSmolfile(
  content: string,
  source: string,
  env: NodeJS.ProcessEnv,
): SmolMachineSpec {
  let document: object;
  try {
    document = parse(content) as object;
  } catch (error) {
    throw new Error(
      `invalid TOML in ${source}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const spec = emptySmolSpec();
  for (const [key, value] of Object.entries(document)) {
    applyKey(spec, source, key, value, env);
  }
  return spec;
}

/** Read and validate a Smolfile into a machine spec. */
export function loadSmolfile(filePath: string, env: NodeJS.ProcessEnv): SmolMachineSpec {
  let raw: string;
  try {
    raw = readFileSync(filePath, "utf8");
  } catch (error) {
    throw new Error(
      `unable to read Smolfile ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return parseSmolfile(raw, filePath, env);
}
