import fs from "node:fs";
import { evaluateTrigger } from "./trigger-evaluator.js";
import { evaluateRulePolicy } from "./policy-engine.js";

function parseArgs(argv) {
  const opts = {
    file: null,
    nowUnix: Math.floor(Date.now() / 1000),
    telemetry: {}
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--file" && argv[i + 1]) {
      opts.file = argv[++i];
    } else if (arg === "--now" && argv[i + 1]) {
      opts.nowUnix = Number(argv[++i]);
    } else if (arg === "--ref-price" && argv[i + 1]) {
      opts.telemetry.referencePrice = Number(argv[++i]);
    } else if (arg === "--price" && argv[i + 1]) {
      opts.telemetry.currentPrice = Number(argv[++i]);
    } else if (arg === "--peak-price" && argv[i + 1]) {
      opts.telemetry.peakPrice = Number(argv[++i]);
    } else if (arg === "--last-active" && argv[i + 1]) {
      opts.telemetry.lastActiveUnix = Number(argv[++i]);
    } else if (arg === "--drift-bps" && argv[i + 1]) {
      opts.telemetry.driftBps = Number(argv[++i]);
    } else if (arg === "--exploit-flag") {
      opts.telemetry.exploitFlagged = true;
    }
  }

  return opts;
}

function defaultPayload(nowUnix) {
  return {
    dryRun: true,
    runnerState: {
      killed: false,
      executionsToday: 0,
      lastExecutionUnix: 0
    },
    rule: {
      ruleId: "base-eth-drop-rebalance",
      enabled: true,
      chainId: 8453,
      settlement: { maxSlippageBps: 75 },
      trigger: { requestedAmountWei: "250000000000000000" },
      guardrails: {
        hardCapWei: "500000000000000000",
        cooldownSeconds: 300,
        maxExecutionsPerDay: 6
      },
      session: {
        authMode: "erc7579_session",
        delegationStandard: "erc7579",
        validAfterUnix: nowUnix - 60,
        validUntilUnix: nowUnix + 3600,
        allowedChains: [8453, 42161],
        allowedTargets: ["0x1111111111111111111111111111111111111111"],
        spendLimitWei: "1000000000000000000",
        spentInSessionWei: "0"
      },
      triggerSpec: {
        kind: "price_drop_pct",
        sourceChainId: 8453,
        thresholdValue: "6.0"
      },
      actionPlan: {
        mode: "cross_chain_pipeline",
        steps: [
          {
            stepId: "swap-1",
            type: "swap",
            chainId: 8453,
            targetAddress: "0x1111111111111111111111111111111111111111",
            maxSlippageBps: 50
          }
        ]
      }
    }
  };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const raw = opts.file
    ? JSON.parse(fs.readFileSync(opts.file, "utf8"))
    : defaultPayload(opts.nowUnix);

  const payload = {
    ...raw,
    dryRun: raw?.dryRun !== undefined ? Boolean(raw.dryRun) : true
  };

  const telemetry = {
    nowUnix: opts.nowUnix,
    ...(raw?.telemetry ?? {}),
    ...opts.telemetry
  };

  const triggerResult = evaluateTrigger(payload.rule ?? payload, telemetry);
  const policyResult = evaluateRulePolicy(payload, {
    nowUnix: opts.nowUnix,
    triggerMet: triggerResult.triggerMet
  });

  console.log(
    JSON.stringify(
      {
        trigger: triggerResult,
        policy: policyResult
      },
      null,
      2
    )
  );
}

main();
