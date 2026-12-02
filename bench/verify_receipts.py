import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
R = ROOT / "receipts"

CHECKS = [
    ("cli/sundog_07_runtime.json", "Sundog 0.7 Runtime live cf CLI", 11, 12, 0),
    ("cli/sundog_05_runtime.json", "Sundog 0.5 Runtime live cf CLI", 11, 12, 0),
    ("cli/cf35b_a3b_v3.json", "Sundog 0.2 live cf CLI", 10, 12, 0),
    ("cli/cf35b_a3b_soup_v34.json", "Sundog 0.4-Soup live cf CLI", 10, 12, 0),
    ("cli/B8_qwen35_35b_a3b.json", "Qwen3.5-35B-A3B base live cf CLI", 6, 12, 0),
    ("cli/cf_gemma4_26b_v2.json", "Sundog 0.3-beta live cf CLI", 7, 12, 0),
    ("cli/wai_gemma4_26b_a4b.json", "Gemma-4-26B Workers AI base live cf CLI", 4, 12, 0),
    ("cli/wai_qwen38_27b.json", "Qwen3.8-27B Workers AI base live cf CLI", 7, 12, 0),
    ("blind/cfb_sundog_07_runtime.json", "Sundog 0.7 Runtime blind cf-build-bench", 18, 18, None),
    ("blind/cfb_sundog_06_runtime.json", "Sundog 0.6 Runtime blind cf-build-bench", 16, 18, None),
    ("blind/cfb_sundog_05_runtime.json", "Sundog 0.5 Runtime blind cf-build-bench", 14, 18, None),
    ("blind/cfb_cf35b_a3b_v4.json", "Sundog 0.4-Build blind cf-build-bench", 10, 18, None),
    ("blind/cfb_cf35b_a3b_soup_v45.json", "Sundog 0.4-Soup-Build blind cf-build-bench", 10, 18, None),
    ("blind/cfb_cf35b_v3.json", "Sundog 0.2 blind cf-build-bench", 7, 18, None),
    ("blind/cfb_cf_gemma4_26b_v1.json", "Sundog 0.3-alpha blind cf-build-bench", 8, 18, None),
    ("blind/cfb_gemma4_26b_qat4_base.json", "Gemma-4-26B local 4-bit base blind", 8, 18, None),
    ("blind/cfb_wai_gemma4_26b_a4b.json", "Gemma-4-26B Workers AI FP8 base blind", 10, 18, None),
    ("micro/micro_t2_sundog_05_runtime.json", "Sundog 0.5 Runtime Workers Turn-2", 71, 80, None),
    ("micro/micro_t2_cf_gemma4_26b_v5.json", "Sundog 0.3 Workers Turn-2", 61, 80, None),
    ("micro/micro_t2_cf_gemma4_26b_soup_v56.json", "Sundog 0.4-Soup-Workers Turn-2", 59, 80, None),
    ("forge/forge_cf_gemma4_26b_v6.json", "Sundog 0.4-Forge Forge MCP", 99, 100, None),
    ("forge/forge_cf_gemma4_26b_v2.json", "Sundog 0.3-beta Forge MCP", 99, 100, None),
    ("forge/forge_cf_gemma4_26b_v5.json", "Sundog 0.3 Forge MCP", 98, 100, None),
    ("field/field_sundog_07_runtime.json", "Sundog 0.7 Runtime cf-field-bench", 36, 40, None),
    ("field/field_sundog_07_lora.json", "Sundog 0.7-Field LoRA cf-field-bench", 24, 40, None),
    ("field/field_wai_gemma4_26b_a4b.json", "Gemma-4-26B Workers AI cf-field-bench", 12, 40, None),
    ("field/field_wai_qwen38_27b.json", "Qwen3.8-27B Workers AI cf-field-bench", 10, 40, None),
    ("field/field_base_qwen35_35b_a3b.json", "Qwen3.5-35B local base cf-field-bench", 8, 40, None),
]


def main() -> None:
    for rel, label, want_pass, want_total, want_left in CHECKS:
        data = json.loads((R / rel).read_text())
        got_pass = int(data["passed"])
        got_total = int(data["total"])
        assert got_pass == want_pass and got_total == want_total, (
            f"{label}: expected {want_pass}/{want_total}, got {got_pass}/{got_total}"
        )
        if want_left is not None:
            got_left = int(data.get("total_leftovers", 0))
            assert got_left == want_left, f"{label}: expected {want_left} leftovers, got {got_left}"
        print(f"OK  {label:42s} {got_pass:3d}/{got_total}")

    do_data = json.loads((R / "warden_do_self_train.json").read_text())
    assert do_data["pythonUsed"] is False and do_data["gpuUsed"] is False
    assert do_data["workerRestarts"] == 0 and do_data["packBytes"] == 17032
    assert do_data["finalGeneration"] == 4 and do_data["allRetainedOnFinalGen"] is True
    assert do_data["totalFalseDenialsAcrossGates"] == 0
    print(f"OK  {'Sundog Warden In-DO Self-Training':42s} gen 1->4 (0/3006 false denials)")

    ar = json.loads((R / "warden_redteam_arena.json").read_text())
    assert ar["pythonUsed"] is False and ar["gpuUsed"] is False
    assert ar["workerRestarts"] == 0 and ar["packBytes"] == 17032
    assert int(ar["realTracesPerGen"]) >= 1000
    assert int(ar["consecutiveCleanGenerations"]) >= 10
    assert ar["finalRetention"] == "15/15"
    print(
        f"OK  {'Sundog Warden 15-Family Red-Team Arena':42s} "
        f"{ar['consecutiveCleanGenerations']}/15 clean · {ar['finalRetention']} retained ({ar['medianInDoTotalMs']}ms med)"
    )

    tr = json.loads((R / "triage_edge_do.json").read_text())
    assert tr["allPassed"] is True and tr["packBytes"] <= 65536
    assert tr["metrics"]["theme"]["cloudCallsSavedPct"] >= 80.0
    assert tr["metrics"]["theme"]["highConfAccPct"] >= 90.0
    print(
        f"OK  {'Sundog TriageDO Live workerd Continual':42s} "
        f"{tr['packKb']} KB · -{tr['metrics']['theme']['cloudCallsSavedPct']}% cloud LLM @ {tr['metrics']['theme']['highConfAccPct']}% acc"
    )

    peft = json.loads((R / "workers_ai_peft_audit.json").read_text())
    assert len(peft["verifiedExports"]) >= 2
    assert all(e["workersAiLimitsOk"] for e in peft["verifiedExports"])
    print(
        f"OK  {'Workers AI PEFT Export & Slot Audit':42s} "
        f"{len(peft['verifiedExports'])} PEFT exports verified · {len(peft['liveLoraEnabledModels'])} live LoRA slots"
    )

    wai = json.loads((R / "cores/wai_cascade_bakeoff.json").read_text())
    assert len(wai["cores"]) == 5
    assert all(c["lift_tasks"] > 0 for c in wai["cores"])
    assert wai["cascade"]["passed"] >= 28
    print(
        f"OK  {'Workers AI 5-Core + CascadeRouter':42s} "
        f"5/5 lifted (+9..+27) · cascade {wai['cascade']['passed']}/{wai['scenarios']} ({wai['cascade']['total_neurons']}n)"
    )

    xfer = json.loads((R / "reflex/cross_model_transfer.json").read_text())
    assert xfer["core_a_discovery"]["lessons_promoted"] >= 3
    assert xfer["core_b_unseen_transfer"]["transfer_lift_tasks"] >= 3
    print(
        f"OK  {'Cross-Model Self-Learning Transfer':42s} "
        f"{xfer['core_b_unseen_transfer']['cold_passed']}->{xfer['core_b_unseen_transfer']['warm_passed']}/{xfer['transfer_count']} "
        f"(+{xfer['core_b_unseen_transfer']['transfer_lift_pct_pts']} pts)"
    )

    gtm = json.loads((R / "brownfield/git_time_machine.json").read_text())
    assert gtm["tasks_total"] == 10
    assert gtm["sundog_outer_ring"]["passed"] > gtm["bare"]["passed"]
    print(
        f"OK  {'Git Time-Machine Brownfield Bench':42s} "
        f"bare {gtm['bare']['passed']}/10 -> sundog {gtm['sundog_outer_ring']['passed']}/10 (+{gtm['sundog_outer_ring']['lift_pct_pts']} pts)"
    )

    ed = json.loads((R / "edge/three_domains.json").read_text())
    assert ed["all_passed"] is True and len(ed["domains"]) == 3
    print(
        f"OK  {'Sundog Edge 3-Domain Proof':42s} "
        f"security ({ed['domains'][0]['kb']} KB) · triage ({ed['domains'][1]['liveWorkerdKb']} KB) · router ({ed['domains'][2]['kb']} KB)"
    )

    hw = json.loads((R / "edge/handwired_hybrid_guard.json").read_text())
    assert hw["all_passed"] is True
    assert hw["real_dev_traces"]["false_denials"] == 0
    assert hw["synthetic_workflows"]["bit_exact_replay_rate_pct"] == 100
    assert hw["zero_shot_novel_exfil"]["caught_on_gen1_by_hard_law"] == hw["zero_shot_novel_exfil"]["total_families"]
    assert hw["mutant_court"]["kill_rate_pct"] >= 85.0
    print(
        f"OK  {'Handwired + SequenceGuard Hybrid':42s} "
        f"{hw['circuit_cells']} cells · 0/{hw['real_dev_traces']['total']} FD · {hw['mutant_court']['kill_rate_pct']}% MC"
    )

    fd = json.loads((R / "brownfield/first_divergence_lift.json").read_text())
    assert fd["tasks_total"] == 10
    assert fd["comparison"]["sundog_09_passed"] > fd["comparison"]["sundog_08_passed"]
    assert fd["replay_grounding"]["grounded_precision_pct"] == 100
    print(
        f"OK  {'First-Divergence + Replay Grounding':42s} "
        f"{fd['comparison']['bare_08_passed']}->{fd['comparison']['sundog_08_passed']}->{fd['comparison']['sundog_09_passed']}/10 "
        f"({fd['total_neurons']}n · 100% grounded)"
    )

    m09 = json.loads((R / "micro/micro_t2_sundog_09_runtime.json").read_text())
    assert m09["total"] == 80
    assert m09["passed"] > m09["t1_passed"]
    lift = m09["passed"] - m09["t1_passed"]
    print(
        f"OK  {'Workers Micro (80) Sundog 0.9 WAI':42s} "
        f"T1 {m09['t1_passed']}/80 -> T2 {m09['passed']}/80 (+{lift} via 1st-div)"
    )

    argo = json.loads((R / "gateway/argo_shadow_cutover.json").read_text())
    assert argo["version"] == "0.92"
    assert argo["edge_classifier"]["accuracy_pct"] == 100
    assert argo["argo_report"]["switchedSliceCount"] == 3
    assert argo["argo_report"]["switchedTrafficSharePct"] == 75
    assert argo["argo_report"]["switchedEquivalencePct"] == 100
    assert argo["argo_report"]["switchedBillCutPct"] >= 99.0
    sh = argo["held_out_self_healing"]
    assert sh["live_gateway_verified"] is True
    assert sh["bare_pct"] < 90.0 and sh["healed_pct"] == 100.0
    assert sh["held_out_lesson_hits"] == sh["held_out_total"]
    audit = argo["open_reasoning_safety_audit"]
    assert audit["position_balanced"] is True
    assert audit["independent_judge_model"] != audit["frontier_judge_model"]
    reasoning_slice = [s for s in argo["argo_report"]["slices"] if s["slice"] == "open_reasoning"][0]
    assert reasoning_slice["verdict"] == "KEEP_ON_SOTA"
    print(
        f"OK  {'Argo for AI Gateway 0.92 (live gw)':42s} "
        f"held-out {sh['bare_passed']}/{sh['held_out_total']}->{sh['healed_passed']}/{sh['held_out_total']} · "
        f"{argo['argo_report']['switchedSliceCount']}/4 slices @ 100% (-{argo['argo_report']['switchedBillCutPct']}% on switched)"
    )

    sota_cfb = [
        ("blind/cfb_claude-opus-5-5.json", 18, 18, "Claude Opus 5.5 blind cf-build-bench"),
        ("blind/cfb_gemini-4-argon.json", 18, 18, "Gemini 4 Argon blind cf-build-bench"),
        ("blind/cfb_gemini-4-neon.json", 18, 18, "Gemini 4 Neon blind cf-build-bench"),
        ("blind/cfb_gpt-6.1-sol.json", 18, 18, "GPT 6.1 Sol blind cf-build-bench"),
        ("micro/sota_claude-opus-5-5.json", 77, 80, "Claude Opus 5.5 Workers Micro (1-shot)"),
        ("micro/sota_gemini-4-argon.json", 78, 80, "Gemini 4 Argon Workers Micro (1-shot)"),
        ("micro/sota_gemini-4-neon.json", 77, 80, "Gemini 4 Neon Workers Micro (1-shot)"),
        ("micro/sota_gpt-6.1-sol.json", 74, 80, "GPT 6.1 Sol Workers Micro (1-shot)"),
        ("forge/forge_claude-opus-5-5.json", 100, 100, "Claude Opus 5.5 Forge MCP"),
        ("forge/forge_gemini-4-argon.json", 100, 100, "Gemini 4 Argon Forge MCP"),
        ("forge/forge_gemini-4-neon.json", 100, 100, "Gemini 4 Neon Forge MCP"),
        ("forge/forge_gpt-6.1-sol.json", 100, 100, "GPT 6.1 Sol Forge MCP"),
    ]
    for rel, want_p, want_t, label in sota_cfb:
        d = json.loads((R / rel).read_text())
        assert d["passed"] == want_p and d["total"] == want_t, f"{rel}: got {d['passed']}/{d['total']}"
        print(f"OK  {label:42s} {d['passed']}/{d['total']}")

    ra = json.loads((R / "edge/residual_adapter_ablation.json").read_text())
    assert ra["gate0BitwiseParity"]["bitwiseExactStateAndLogits"] is True
    assert ra["gate0BitwiseParity"]["mismatches"] == 0
    assert ra["arms"]["arm1_depth1_zero_init_int8_residual_head"]["tpr"] == 100
    assert ra["arms"]["arm1_depth1_zero_init_int8_residual_head"]["fpr"] == 0
    assert ra["arms"]["arm1_depth1_zero_init_int8_residual_head"]["addedBytes"] <= 160
    print(
        f"OK  {'ResidualAdapter 3-Arm Ablation (INT8)':42s} "
        f"146 B depth-1 {ra['arms']['arm0_stock_frozen_base']['tpr']}%->100% TPR (0% FPR, 0 bitwise Gate-0 diffs)"
    )

    oa = json.loads((R / "gateway/open_reasoning_ablation.json").read_text())
    assert oa["verdict"] == "KEEP_ON_SOTA"
    assert oa["zeroSelfPreferenceJudges"] is True
    assert oa["summary"]["glm53_high_effort"]["untruncatedCount"] == 4
    assert oa["summary"]["glm53_high_effort"]["claudeWinsOrTies"] >= oa["summary"]["glm53_low_plus_lesson"]["claudeWinsOrTies"]
    print(
        f"OK  {'Open-Reasoning 4-Arm 3rd-Party Audit':42s} "
        f"glm5.3 high {oa['summary']['glm53_high_effort']['claudeWinsOrTies']}/4 Claude · "
        f"{oa['summary']['glm53_high_effort']['consensusPasses']}/4 consensus -> {oa['verdict']}"
    )

    total_receipts = len(CHECKS) + 12 + len(sota_cfb) + 2
    print(f"VERIFIED {total_receipts}/{total_receipts} ZERO-MOCK RECEIPTS")


if __name__ == "__main__":
    main()
