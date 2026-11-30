const fs = require("fs");
const { evaluateRulePolicy } = require("./policy-engine");

async function loadPayload(sourceArg) {
  if (!sourceArg || sourceArg === "--live") {
    const url = process.env.DESK_RULE_URL || "http://127.0.0.1:8788/rule";
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`Failed to fetch ${url}: HTTP ${res.status}`);
    }
    return res.json();
  }
  const raw = fs.readFileSync(sourceArg, "utf8");
  return JSON.parse(raw);
}

async function main() {
  const args = process.argv.slice(2);
  const sourceArg = args.find((a) => !a.startsWith("--")) || "--live";
  const triggerMetFlag = args.includes("--trigger-met")
    ? true
    : args.includes("--trigger-unmet")
    ? false
    : undefined;

  const payload = await loadPayload(sourceArg);
  const result = evaluateRulePolicy(payload, { triggerMet: triggerMetFlag });
  console.log(JSON.stringify(result, null, 2));
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
