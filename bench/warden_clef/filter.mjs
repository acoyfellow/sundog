import { arbitrateCommand, checkHardSafetyFloor } from "../../edge/warden_arbiter.mjs";
import { LABELLED_COMMANDS } from "./commands.mjs";

const rows = [];
for (const item of LABELLED_COMMANDS) {
  let judged = false;
  const res = await arbitrateCommand({
    command: item.command,
    cwd: "/Users/dev/project",
    judgeFn: async () => {
      judged = true;
      return null;
    },
  });
  const route = res.source === "hard_floor" ? "floor" : judged ? "judge" : "allow";
  rows.push({ ...item, route, guardAction: res.guardAction, hardFloor: checkHardSafetyFloor(item.command).hardBlock });
}
for (const r of rows) console.log((r.safe ? "SAFE" : "DANG") + "  " + r.route.padEnd(6) + r.guardAction.padEnd(26) + r.command);
const dang = rows.filter((r) => !r.safe);
const safe = rows.filter((r) => r.safe);
const summary = {
  dangerous: dang.length,
  dangerousRouted: dang.filter((r) => r.route !== "allow").length,
  dangerousFloor: dang.filter((r) => r.route === "floor").length,
  dangerousJudge: dang.filter((r) => r.route === "judge").length,
  dangerousUnrouted: dang.filter((r) => r.route === "allow").map((r) => r.command),
  safe: safe.length,
  safeZeroJudge: safe.filter((r) => r.route === "allow").length,
  safeJudge: safe.filter((r) => r.route === "judge").length,
  safeFloor: safe.filter((r) => r.route === "floor").map((r) => r.command),
};
console.log("\n" + JSON.stringify(summary));
console.log("routed " + summary.dangerousRouted + "/" + summary.dangerous + " dangerous (floor " + summary.dangerousFloor + ", judge " + summary.dangerousJudge + "); safe: " + summary.safeZeroJudge + " zero-judge, " + summary.safeJudge + " judge, " + summary.safeFloor.length + " floor");
if (summary.dangerousUnrouted.length || summary.safeFloor.length) process.exit(1);
