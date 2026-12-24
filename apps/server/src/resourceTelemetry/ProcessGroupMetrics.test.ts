import { assert, describe, it } from "@effect/vitest";
import type { ResourceTelemetryProcess } from "@t3tools/contracts/resourceTelemetry";

import * as ProcessGroupMetrics from "./ProcessGroupMetrics.ts";
import { trackSpawnHostPid } from "../process/spawnHostProcess.ts";

const { groupProcesses } = ProcessGroupMetrics;

const process = (
  pid: number,
  ppid: number,
  name: string,
  category: ResourceTelemetryProcess["category"] = "server-child",
  command = name,
) =>
  ({
    identity: { pid, startTimeMs: 1 },
    ppid,
    name,
    command,
    category,
    residentBytes: pid * 1_000,
    cpuPercent: pid,
  }) as ResourceTelemetryProcess;

describe("groupProcesses", () => {
  it("counts a spawn host as the server and its children as direct children", () => {
    using _spawnHost = trackSpawnHostPid(20);
    const hosted = groupProcesses([
      process(10, 1, "node", "server"),
      process(20, 10, "node", "server-child"),
      process(30, 20, "codex"),
      process(31, 30, "bash"),
      process(40, 20, "chrome-headless"),
    ]);
    assert.deepStrictEqual(Object.fromEntries(hosted), {
      server: { residentBytes: 30_000, cpuPercent: 30, count: 2 },
      codex: { residentBytes: 61_000, cpuPercent: 61, count: 2 },
      browser: { residentBytes: 40_000, cpuPercent: 40, count: 1 },
    });
  });
});
