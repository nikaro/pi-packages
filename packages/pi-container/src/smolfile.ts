import { readFileSync } from "node:fs";
import { parse } from "smol-toml";
import type { PortSpec, ResourceSpec } from "smolmachines";

/** The OCI image the built-in default machine boots, built from the Dockerfile. */
export const DEFAULT_IMAGE = "git.karolak.fr/nicolas/pi-packages:2.12.2";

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
export interface SmolMachineSpec {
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

function applyKey(
  spec: SmolMachineSpec,
  file: string,
  key: string,
  value: unknown,
  env: NodeJS.ProcessEnv,
): void {
  const resources = spec.resources;
  switch (key) {
    case "image": {
      const image = asString(value);
      if (image) spec.image = image;
      else typeWarning(file, key, "a non-empty string");
      return;
    }
    case "cpus": {
      const cpus = asPositiveInt(value);
      if (cpus !== undefined) resources.cpus = cpus;
      else typeWarning(file, key, "a positive integer");
      return;
    }
    case "memory": {
      const memoryMb = asPositiveInt(value);
      if (memoryMb !== undefined) resources.memoryMb = memoryMb;
      else typeWarning(file, key, "a positive integer (MiB)");
      return;
    }
    case "storage": {
      const storageGb = asPositiveInt(value);
      if (storageGb !== undefined) resources.storageGb = storageGb;
      else typeWarning(file, key, "a positive integer (GiB)");
      return;
    }
    case "overlay": {
      const overlayGb = asPositiveInt(value);
      if (overlayGb !== undefined) resources.overlayGb = overlayGb;
      else typeWarning(file, key, "a positive integer (GiB)");
      return;
    }
    case "net": {
      const network = asBool(value);
      if (network !== undefined) resources.network = network;
      else typeWarning(file, key, "true or false");
      return;
    }
    case "gpu": {
      const gpu = asBool(value);
      if (gpu !== undefined) resources.gpu = gpu;
      else typeWarning(file, key, "true or false");
      return;
    }
    case "gpu_vram": {
      const gpuVramMib = asPositiveInt(value);
      if (gpuVramMib !== undefined) resources.gpuVramMib = gpuVramMib;
      else typeWarning(file, key, "a positive integer (MiB)");
      return;
    }
    case "cuda": {
      const cuda = asBool(value);
      if (cuda !== undefined) resources.cuda = cuda;
      else typeWarning(file, key, "true or false");
      return;
    }
    case "net_backend": {
      const backend = asString(value);
      if (backend === "tsi" || backend === "virtio-net") resources.networkBackend = backend;
      else typeWarning(file, key, '"tsi" or "virtio-net"');
      return;
    }
    case "disk_durability": {
      const durability = asString(value);
      if (durability === "full" || durability === "deferred") resources.diskDurability = durability;
      else typeWarning(file, key, '"full" or "deferred"');
      return;
    }
    case "user": {
      const user = asString(value);
      if (user) spec.user = user;
      else typeWarning(file, key, "a non-empty string");
      return;
    }
    case "env": {
      const entries = asStringArray(value);
      if (!entries) {
        typeWarning(file, key, "an array of KEY=VALUE strings");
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
      return;
    }
    case "volumes": {
      const volumes = asStringArray(value);
      if (!volumes) {
        typeWarning(file, key, "an array of host:guest mount strings");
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
      return;
    }
    case "ports": {
      const mappings = asStringArray(value);
      if (!mappings) {
        typeWarning(file, key, "an array of port mapping strings");
        return;
      }
      for (const mapping of mappings) spec.ports.push(...parsePort(file, mapping));
      return;
    }
    case "init": {
      const commands = asStringArray(value);
      if (commands) spec.init.push(...commands);
      else typeWarning(file, key, "an array of shell commands");
      return;
    }
    case "network": {
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        typeWarning(file, key, "a table");
        return;
      }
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
      return;
    }
    default:
      warn(file, `ignoring Smolfile key "${key}" (not supported by pi-container)`);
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
