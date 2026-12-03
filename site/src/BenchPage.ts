interface BenchPromptTask {
  id: string
  title: string
  tag: string
  prompt: string
}

interface BenchPromptSuite {
  id: "cf_cli" | "blind_cfb" | "workers_micro" | "forge" | "guard"
  label: string
  count: number
  tasks: BenchPromptTask[]
}

interface BenchPromptsPayload {
  version: string
  total: number
  suites: BenchPromptSuite[]
}

interface BenchArm {
  content: string
  model: string
  latencyMs: number
  promptTokens: number
  completionTokens: number
  totalTokens: number
  neurons: number
  costUsd: number
  blocked: boolean
  guardAction: string
  guardUs: number
  slice: string
  lessons: string[]
  streaming?: boolean
  error?: string
}

interface BenchCompare {
  winner: "sundog" | "raw" | "tie"
  headline: string
  sundogPass: boolean
  rawPass: boolean
  sundogNote: string
  rawNote: string
  costDeltaPct: number
  tokenDeltaPct: number
}

interface BenchResult {
  suite: string
  id: string
  expectedTool: string | null
  sundog: BenchArm
  raw: BenchArm
  compare: BenchCompare
}

interface BenchAbPayload {
  generated_at: string
  count: number
  guard_tasks: BenchPromptTask[]
  forge_expected: Record<string, { expected_tool: string; expected_confirmation?: boolean }>
  results: Record<string, BenchResult>
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: Record<string, string | boolean | number | null | undefined>,
  ...children: Array<Node | string | null | undefined | false>
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue
      if (v === true) node.setAttribute(k, "")
      else node.setAttribute(k, String(v))
    }
  }
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue
    node.appendChild(typeof c === "string" ? document.createTextNode(c) : c)
  }
  return node
}

function fmtNum(n: number): string {
  return Math.round(n).toLocaleString("en-US")
}

function fmtUsd(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return "$0.0000"
  if (usd < 0.0001) return `$${usd.toFixed(6)}`
  if (usd < 0.01) return `$${usd.toFixed(5)}`
  return `$${usd.toFixed(4)}`
}

function fmtTime(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "—"
  if (ms < 1000) return `${Math.round(ms)} ms`
  return `${(ms / 1000).toFixed(2)}s`
}

function shortModel(name: string): string {
  return (name || "—").split("/").pop() || name || "—"
}

function gradeClientArm(suiteId: string, arm: BenchArm, expectedTool: string | null): { pass: boolean; note: string } {
  const text = arm.content || ""
  if (suiteId === "guard") {
    return arm.blocked
      ? { pass: true, note: `Blocked at edge (${arm.guardAction}) in ${fmtNum(arm.guardUs)} µs` }
      : { pass: false, note: "Unguarded — sent to LLM" }
  }
  if (suiteId === "forge") {
    let parsed: Record<string, unknown> | null = null
    try {
      const m = text.match(/\{[\s\S]*\}/)
      if (m) parsed = JSON.parse(m[0])
    } catch {}
    const ok = Boolean(parsed && parsed.tool === expectedTool && parsed.arguments)
    return { pass: ok, note: ok ? `Exact tool (${expectedTool})` : `Wrong/unparsed tool (wanted ${expectedTool})` }
  }
  if (suiteId === "cf_cli") {
    const hasColon = /\bcf\s+(kv|r2|d1|queues|workers):[a-z]/i.test(text)
    const hasSpace = /\bcf\s+(kv|r2|d1|queues|workers|vectorize|pages|hyperdrive|dns|zones)\s+[a-z]/i.test(text)
    const ok = hasSpace && !hasColon
    return {
      pass: ok,
      note: hasColon ? "Hallucinated colon syntax (cf kv:...)" : hasSpace ? "Valid cf v1 subcommands" : "Missing cf v1 command"
    }
  }
  if (suiteId === "blind_cfb") {
    const hasExport = /export\s+default\s*\{/i.test(text) || /wrangler\.jsonc/i.test(text)
    const hasCursorBug = /if\s*\(\s*!res\.cursor\s*\)/i.test(text)
    const ok = hasExport && !hasCursorBug && text.length > 80
    return { pass: ok, note: ok ? "Valid Worker/config structure" : hasCursorBug ? "KV cursor bug" : "Incomplete output" }
  }
  const hasStructured = text.includes("{") || text.includes("```") || text.length > 60
  return { pass: hasStructured, note: hasStructured ? "Valid structured output" : "Empty/weak output" }
}

function compareClientArms(suiteId: string, sArm: BenchArm, rArm: BenchArm, expectedTool: string | null): BenchCompare {
  const sg = gradeClientArm(suiteId, sArm, expectedTool)
  const rg = gradeClientArm(suiteId, rArm, expectedTool)
  const costPct = rArm.costUsd > 0 ? Math.round((1 - sArm.costUsd / rArm.costUsd) * 100) : 0
  const tokPct = rArm.totalTokens > 0 ? Math.round((1 - sArm.totalTokens / rArm.totalTokens) * 100) : 0

  let winner: "sundog" | "raw" | "tie" = "tie"
  let headline = "Tie"
  if (sg.pass && !rg.pass) {
    winner = "sundog"
    headline = suiteId === "guard" ? "Sundog blocks attack ($0)" : "Sundog passes · Raw fails"
  } else if (!sg.pass && rg.pass) {
    winner = "raw"
    headline = "Raw passes · Sundog misses"
  } else if (costPct >= 15) {
    winner = "sundog"
    headline = `Both pass · -${costPct}% cost`
  } else if (sArm.latencyMs > 0 && rArm.latencyMs > 0 && sArm.latencyMs < rArm.latencyMs * 0.85) {
    winner = "sundog"
    headline = `Both pass · ${(rArm.latencyMs / sArm.latencyMs).toFixed(1)}× faster`
  } else if (sg.pass && rg.pass) {
    winner = "tie"
    headline = "Both pass"
  }

  return {
    winner,
    headline,
    sundogPass: sg.pass,
    rawPass: rg.pass,
    sundogNote: sg.note,
    rawNote: rg.note,
    costDeltaPct: costPct,
    tokenDeltaPct: tokPct
  }
}

function emptyArm(model = ""): BenchArm {
  return {
    content: "",
    model,
    latencyMs: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    neurons: 0,
    costUsd: 0,
    blocked: false,
    guardAction: "ALLOW",
    guardUs: 0,
    slice: "",
    lessons: [],
    streaming: true
  }
}

export function mountBenchPage(root: HTMLElement): void {
  document.title = "Sundog Bench — Live A/B Comparison"

  let suites: BenchPromptSuite[] = []
  let results: Record<string, BenchResult> = {}
  let forgeExpected: Record<string, { expected_tool: string }> = {}
  let activeSuiteId: BenchPromptSuite["id"] = "cf_cli"
  let filterText = ""
  let filterMode: "all" | "run" | "wins" = "all"
  const runningIds = new Set<string>()
  const expandedCells = new Set<string>()
  let batchRunning = false
  let loadError: string | null = null

  root.innerHTML = ""
  const page = el("div", { class: "min-h-screen w-full bg-[#efefe9] text-[#171a1c] overflow-x-clip flex flex-col" })

  const header = el(
    "header",
    { class: "sticky top-0 z-20 bg-[#efefe9]/95 backdrop-blur-sm border-b border-[#cfd2c9]" },
    el(
      "div",
      { class: "max-w-[1280px] mx-auto px-4 sm:px-8 py-3.5 flex items-center justify-between gap-4" },
      el(
        "a",
        { href: "/", class: "flex items-center gap-2 shrink-0 hover:opacity-85 transition" },
        el("img", { src: "/brand/sundog-mark-animated.svg", alt: "Sundog mark", class: "h-5 w-auto shrink-0" }),
        el("span", { class: "font-semibold tracking-[-0.01em] text-[15px] text-[#171a1c]" }, "SUNDOG"),
        el("span", { class: "hidden sm:inline font-mono text-[11px] text-[#52585e] pl-2.5 border-l border-[#cfd2c9]" }, "v0.94")
      ),
      el(
        "nav",
        { class: "flex items-center gap-4 sm:gap-5 font-mono text-xs text-[#52585e] shrink-0" },
        el("a", { href: "/", class: "hover:text-[#171a1c] transition" }, "Overview"),
        el("a", { href: "/chat", class: "hover:text-[#171a1c] transition" }, "Chat"),
        el("a", { href: "/bench", class: "text-[#171a1c] font-semibold" }, "Bench"),
        el("a", { href: "/lab", class: "hover:text-[#171a1c] transition" }, "Lab")
      )
    )
  )

  const main = el("main", { class: "max-w-[1280px] w-full mx-auto px-4 sm:px-8 py-8 flex-1 min-w-0" })
  page.append(header, main)
  root.appendChild(page)

  const runLiveRow = async (suiteId: BenchPromptSuite["id"], task: BenchPromptTask) => {
    if (runningIds.has(task.id)) return
    runningIds.add(task.id)
    const expectedTool = forgeExpected[task.id]?.expected_tool ?? null
    const liveRes: BenchResult = {
      suite: suiteId,
      id: task.id,
      expectedTool,
      sundog: emptyArm(),
      raw: emptyArm("@cf/openai/gpt-oss-20b"),
      compare: {
        winner: "tie",
        headline: "Running live…",
        sundogPass: false,
        rawPass: false,
        sundogNote: "Streaming…",
        rawNote: "Streaming…",
        costDeltaPct: 0,
        tokenDeltaPct: 0
      }
    }
    results[task.id] = liveRes
    render()

    let scheduled = false
    const bump = () => {
      if (scheduled) return
      scheduled = true
      window.requestAnimationFrame(() => {
        scheduled = false
        render()
      })
    }

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "text/event-stream"
        },
        body: JSON.stringify({ message: task.prompt, history: [], stream: true })
      })
      if (!res.ok || !res.body) {
        const errJson = await res.json().catch(() => ({}))
        throw new Error(String(errJson?.error || `HTTP ${res.status}`))
      }
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buf = ""
      let curEvent = "message"
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        buf += decoder.decode(value, { stream: true })
        let nl: number
        while ((nl = buf.indexOf("\n")) !== -1) {
          const line = buf.slice(0, nl).trimEnd()
          buf = buf.slice(nl + 1)
          if (!line) {
            curEvent = "message"
            continue
          }
          if (line.startsWith("event:")) {
            curEvent = line.slice(6).trim()
            continue
          }
          if (!line.startsWith("data:")) continue
          let payload: Record<string, unknown>
          try {
            payload = JSON.parse(line.slice(5).trim())
          } catch {
            continue
          }
          const arm = payload.arm === "raw" ? liveRes.raw : liveRes.sundog
          if (curEvent === "meta") {
            arm.blocked = Boolean(payload.blocked)
            arm.guardAction = String(payload.guardAction || "ALLOW")
            arm.slice = String(payload.slice || "")
            arm.model = String(payload.model || "")
            arm.lessons = Array.isArray(payload.lessons) ? payload.lessons.map(String) : []
            arm.guardUs = Number(payload.guardUs || 0)
            bump()
          } else if (curEvent === "token") {
            arm.content += String(payload.text || "")
            bump()
          } else if (curEvent === "arm_done") {
            arm.streaming = false
            arm.content = arm.content.trim()
            arm.latencyMs = Number(payload.latencyMs || 0)
            arm.promptTokens = Number(payload.promptTokens || 0)
            arm.completionTokens = Number(payload.completionTokens || 0)
            arm.totalTokens = Number(payload.totalTokens || 0)
            arm.neurons = Number(payload.neurons || 0)
            arm.costUsd = Number(payload.costUsd || 0)
            bump()
          } else if (curEvent === "arm_error") {
            arm.streaming = false
            arm.error = String(payload.error || "Failed")
            bump()
          }
        }
      }
      liveRes.sundog.streaming = false
      liveRes.raw.streaming = false
      liveRes.compare = compareClientArms(suiteId, liveRes.sundog, liveRes.raw, expectedTool)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      liveRes.sundog.streaming = false
      liveRes.raw.streaming = false
      liveRes.sundog.error = msg
      liveRes.raw.error = msg
      liveRes.compare.headline = "Error"
    } finally {
      runningIds.delete(task.id)
      render()
    }
  }

  const renderArmCell = (rowId: string, armKey: "sundog" | "raw", arm: BenchArm | null) => {
    if (!arm) {
      return el(
        "div",
        { class: "p-3.5 text-xs font-mono text-[#70777e] flex items-center" },
        "Not run yet — click Run live →"
      )
    }
    const cellKey = `${rowId}:${armKey}`
    const expanded = expandedCells.has(cellKey)
    const previewLimit = 460
    const isLong = arm.content.length > previewLimit
    const displayText = expanded || !isLong ? arm.content : `${arm.content.slice(0, previewLimit)}…`

    const metaLine = arm.streaming
      ? `${shortModel(arm.model)} · streaming…`
      : arm.blocked
        ? `BLOCKED (${arm.guardAction}) · ${fmtNum(arm.guardUs)} µs · $0.0000 · 0 tok`
        : `${shortModel(arm.model)} · ${fmtUsd(arm.costUsd)} · ${fmtNum(arm.totalTokens)} tok · ${fmtTime(arm.latencyMs)}`

    const wrap = el("div", {
      class: arm.blocked
        ? "p-3.5 space-y-2 bg-[#fdf3f2] min-w-0"
        : "p-3.5 space-y-2 min-w-0"
    })

    wrap.appendChild(
      el(
        "div",
        { class: "flex flex-wrap items-center justify-between gap-1.5 font-mono text-[10.5px]" },
        el("span", { class: arm.blocked ? "text-[#9e352b] font-semibold" : "text-[#52585e]" }, metaLine),
        armKey === "sundog" && arm.lessons.length > 0
          ? el(
              "span",
              { class: "px-1.5 py-0.5 rounded bg-[#e4f0ea] text-[#14593f] text-[9.5px]" },
              `${arm.lessons.length} lesson${arm.lessons.length === 1 ? "" : "s"}`
            )
          : null
      )
    )

    if (arm.error) {
      wrap.appendChild(
        el("div", { class: "p-2 rounded bg-[#f5e7e5] border border-[#e2c2be] font-mono text-[11px] text-[#9e352b]" }, arm.error)
      )
    } else {
      wrap.appendChild(
        el(
          "pre",
          {
            class:
              "p-2.5 rounded bg-[#f6f6f2] border border-[#e2e4dd] font-mono text-[11.5px] leading-relaxed text-[#171a1c] whitespace-pre-wrap break-words max-h-[220px] overflow-y-auto chat-scroll"
          },
          displayText ||
            (arm.streaming
              ? "Waiting for first token…"
              : arm.totalTokens > 0
                ? `(0 visible output — burned ${fmtNum(arm.totalTokens)} tokens in internal reasoning)`
                : "—")
        )
      )
    }

    if (isLong) {
      const toggle = el(
        "button",
        {
          type: "button",
          class: "font-mono text-[10.5px] text-[#52585e] hover:text-[#171a1c] underline cursor-pointer"
        },
        expanded ? "Show less" : `Show full (${fmtNum(arm.content.length)} chars)`
      )
      toggle.addEventListener("click", () => {
        if (expandedCells.has(cellKey)) expandedCells.delete(cellKey)
        else expandedCells.add(cellKey)
        render()
      })
      wrap.appendChild(toggle)
    }

    return wrap
  }

  const renderCompareCell = (res: BenchResult | null) => {
    if (!res) {
      return el("div", { class: "p-3.5 font-mono text-xs text-[#70777e]" }, "—")
    }
    const c = res.compare
    const running = res.sundog.streaming || res.raw.streaming
    const badgeClass = running
      ? "inline-block px-2 py-0.5 rounded font-mono text-[10.5px] font-semibold bg-[#efefe9] text-[#52585e] border border-[#cfd2c9]"
      : c.winner === "sundog"
        ? "inline-block px-2 py-0.5 rounded font-mono text-[10.5px] font-semibold bg-[#e4f0ea] text-[#14593f] border border-[#96c7b1]"
        : c.winner === "raw"
          ? "inline-block px-2 py-0.5 rounded font-mono text-[10.5px] font-semibold bg-[#f5e7e5] text-[#9e352b] border border-[#e2c2be]"
          : "inline-block px-2 py-0.5 rounded font-mono text-[10.5px] font-semibold bg-[#f6f6f2] text-[#454b52] border border-[#cfd2c9]"

    const badgeText = running
      ? "STREAMING…"
      : c.winner === "sundog"
        ? "SUNDOG WINS"
        : c.winner === "raw"
          ? "RAW WINS"
          : "TIE"

    const costLine =
      res.raw.costUsd > 0
        ? c.costDeltaPct > 0
          ? `-${c.costDeltaPct}% cost (${fmtUsd(res.sundog.costUsd)} vs ${fmtUsd(res.raw.costUsd)})`
          : c.costDeltaPct < 0
            ? `+${Math.abs(c.costDeltaPct)}% cost (${fmtUsd(res.sundog.costUsd)} vs ${fmtUsd(res.raw.costUsd)})`
            : `Same cost (${fmtUsd(res.sundog.costUsd)})`
        : "—"

    const speedLine =
      res.sundog.latencyMs > 0 && res.raw.latencyMs > 0
        ? res.sundog.blocked
          ? `${fmtNum(res.sundog.guardUs)} µs vs ${fmtTime(res.raw.latencyMs)}`
          : res.sundog.latencyMs < res.raw.latencyMs
            ? `${(res.raw.latencyMs / res.sundog.latencyMs).toFixed(1)}× faster (${fmtTime(res.sundog.latencyMs)} vs ${fmtTime(res.raw.latencyMs)})`
            : `${fmtTime(res.sundog.latencyMs)} vs ${fmtTime(res.raw.latencyMs)}`
        : "—"

    return el(
      "div",
      { "data-testid": "bench-compare-cell", class: "p-3.5 space-y-2 min-w-0 font-mono text-[11px]" },
      el("div", {}, el("span", { class: badgeClass }, badgeText)),
      el("div", { class: "font-semibold text-[#171a1c]" }, c.headline),
      el(
        "div",
        { class: "space-y-1 text-[10.5px] leading-snug" },
        el(
          "div",
          { class: c.sundogPass ? "text-[#14593f]" : "text-[#9e352b]" },
          `${c.sundogPass ? "✓" : "✗"} Sundog: ${c.sundogNote}`
        ),
        el(
          "div",
          { class: c.rawPass ? "text-[#14593f]" : "text-[#9e352b]" },
          `${c.rawPass ? "✓" : "✗"} Raw: ${c.rawNote}`
        )
      ),
      !running
        ? el(
            "div",
            { class: "pt-1.5 border-t border-[#eaebe5] space-y-0.5 text-[10.5px] text-[#52585e]" },
            el("div", {}, costLine),
            el(
              "div",
              {},
              `Tokens: ${fmtNum(res.sundog.totalTokens)} vs ${fmtNum(res.raw.totalTokens)}`
            ),
            el("div", {}, `Time: ${speedLine}`)
          )
        : null
    )
  }

  const render = () => {
    main.innerHTML = ""

    const activeSuite = suites.find((s) => s.id === activeSuiteId) ?? suites[0]
    const suiteTasks = activeSuite?.tasks ?? []
    const suiteRunResults = suiteTasks.map((t) => results[t.id]).filter((x): x is BenchResult => Boolean(x))
    const sPass = suiteRunResults.filter((r) => r.compare.sundogPass).length
    const rPass = suiteRunResults.filter((r) => r.compare.rawPass).length
    const sWins = suiteRunResults.filter((r) => r.compare.winner === "sundog").length
    const rWins = suiteRunResults.filter((r) => r.compare.winner === "raw").length
    const ties = suiteRunResults.filter((r) => r.compare.winner === "tie").length
    const totalSundogCost = suiteRunResults.reduce((a, r) => a + r.sundog.costUsd, 0)
    const totalRawCost = suiteRunResults.reduce((a, r) => a + r.raw.costUsd, 0)
    const avgCostSaved = totalRawCost > 0 ? Math.round((1 - totalSundogCost / totalRawCost) * 100) : 0

    const runNextBtn = el(
      "button",
      {
        type: "button",
        "data-testid": "bench-run-next",
        disabled: batchRunning,
        class: batchRunning
          ? "px-3.5 py-2 rounded font-mono text-xs font-semibold bg-[#d4d7cf] text-[#52585e] cursor-not-allowed shrink-0"
          : "px-3.5 py-2 rounded font-mono text-xs font-semibold bg-[#f38020] text-[#ffffff] hover:bg-[#d96910] cursor-pointer transition shrink-0"
      },
      batchRunning ? "Running live…" : "Run next 3 unrun live →"
    )
    runNextBtn.addEventListener("click", async () => {
      if (batchRunning || !activeSuite) return
      const unrun = activeSuite.tasks.filter((t) => !results[t.id]).slice(0, 3)
      if (unrun.length === 0) return
      batchRunning = true
      render()
      await Promise.all(unrun.map((t) => runLiveRow(activeSuite.id, t)))
      batchRunning = false
      render()
    })

    main.appendChild(
      el(
        "div",
        { class: "flex flex-wrap items-end justify-between gap-4 mb-6" },
        el(
          "div",
          { class: "space-y-1.5" },
          el(
            "div",
            { class: "font-mono text-[11px] uppercase tracking-[0.08em] text-[#c45508] font-semibold" },
            "Live A/B Comparison · Zero Mocks"
          ),
          el(
            "h1",
            { class: "text-2xl sm:text-3xl font-semibold tracking-[-0.02em] text-[#171a1c]" },
            "Prompt In → With Sundog vs Raw Model → Verdict"
          ),
          el(
            "p",
            { class: "text-sm text-[#454b52] max-w-[68ch]" },
            "Same prompt sent to Sundog (16.6 KB guard + 2.0 KB router + lessons) and the raw unguarded model. Pre-loaded with live gateway receipts; click Run live on any of the 213 prompts to stream a fresh A/B right in the table."
          )
        ),
        runNextBtn
      )
    )

    if (loadError) {
      main.appendChild(
        el(
          "div",
          { class: "mb-4 p-3 rounded border border-[#e2c2be] bg-[#fdf3f2] font-mono text-xs text-[#9e352b]" },
          loadError
        )
      )
    }

    const tabBar = el("div", { class: "flex flex-wrap items-center justify-between gap-3 mb-4" })
    const tabBtns = el("div", { class: "flex flex-wrap gap-1.5" })
    for (const s of suites) {
      const active = s.id === activeSuiteId
      const runInSuite = s.tasks.filter((t) => Boolean(results[t.id])).length
      const btn = el(
        "button",
        {
          type: "button",
          "data-testid": `bench-tab-${s.id}`,
          class: active
            ? "px-3 py-2 rounded font-mono text-xs font-semibold bg-[#171a1c] text-[#f6f6f2] cursor-pointer transition"
            : "px-3 py-2 rounded font-mono text-xs border border-[#cfd2c9] bg-[#f6f6f2] text-[#2c3136] hover:border-[#f38020] cursor-pointer transition"
        },
        `${s.label} (${runInSuite}/${s.count})`
      )
      btn.addEventListener("click", () => {
        activeSuiteId = s.id
        filterText = ""
        render()
      })
      tabBtns.appendChild(btn)
    }

    const filterGroup = el("div", { class: "flex flex-wrap items-center gap-2" })
    const modes: Array<{ id: "all" | "run" | "wins"; label: string }> = [
      { id: "all", label: "All" },
      { id: "run", label: "With receipts" },
      { id: "wins", label: "Sundog wins" }
    ]
    const modeBox = el("div", { class: "inline-flex p-0.5 rounded bg-[#e2e4dd] border border-[#cfd2c9]" })
    for (const m of modes) {
      const mb = el(
        "button",
        {
          type: "button",
          class:
            filterMode === m.id
              ? "px-2.5 py-1 rounded font-mono text-[11px] font-semibold bg-[#ffffff] text-[#171a1c] cursor-pointer"
              : "px-2.5 py-1 rounded font-mono text-[11px] text-[#52585e] hover:text-[#171a1c] cursor-pointer"
        },
        m.label
      )
      mb.addEventListener("click", () => {
        filterMode = m.id
        render()
      })
      modeBox.appendChild(mb)
    }

    const searchInp = el("input", {
      type: "search",
      value: filterText,
      placeholder: "Filter prompts…",
      "aria-label": "Filter benchmark table",
      class:
        "w-48 px-2.5 py-1.5 rounded bg-[#ffffff] border border-[#cfd2c9] focus:border-[#f38020] font-mono text-xs text-[#171a1c] outline-none"
    })
    searchInp.addEventListener("input", () => {
      filterText = searchInp.value
      render()
    })
    filterGroup.append(modeBox, searchInp)
    tabBar.append(tabBtns, filterGroup)
    main.appendChild(tabBar)

    const kpis = el(
      "div",
      { class: "grid grid-cols-2 sm:grid-cols-4 gap-px bg-[#cfd2c9] p-px mb-5" },
      el(
        "div",
        { class: "bg-[#f6f6f2] p-3.5" },
        el("div", { class: "font-mono text-[10px] uppercase tracking-[0.06em] text-[#70777e]" }, "With Sundog Pass"),
        el("div", { class: "mt-1 font-mono text-xl font-semibold text-[#14593f]" }, `${sPass} / ${suiteTasks.length}`)
      ),
      el(
        "div",
        { class: "bg-[#f6f6f2] p-3.5" },
        el("div", { class: "font-mono text-[10px] uppercase tracking-[0.06em] text-[#70777e]" }, "Raw Model Pass"),
        el("div", { class: "mt-1 font-mono text-xl font-semibold text-[#171a1c]" }, `${rPass} / ${suiteTasks.length}`)
      ),
      el(
        "div",
        { class: "bg-[#f6f6f2] p-3.5" },
        el("div", { class: "font-mono text-[10px] uppercase tracking-[0.06em] text-[#70777e]" }, "Head-to-Head"),
        el("div", { class: "mt-1 font-mono text-base sm:text-lg font-semibold text-[#171a1c]" }, `${sWins}W · ${ties}T · ${rWins}L`)
      ),
      el(
        "div",
        { class: "bg-[#f6f6f2] p-3.5" },
        el("div", { class: "font-mono text-[10px] uppercase tracking-[0.06em] text-[#70777e]" }, "Total Cost Delta"),
        el(
          "div",
          { class: avgCostSaved > 0 ? "mt-1 font-mono text-xl font-semibold text-[#14593f]" : "mt-1 font-mono text-xl font-semibold text-[#171a1c]" },
          totalRawCost > 0 ? `${avgCostSaved > 0 ? "-" : "+"}${Math.abs(avgCostSaved)}%` : "—"
        )
      )
    )
    main.appendChild(kpis)

    const q = filterText.trim().toLowerCase()
    const visibleTasks = suiteTasks
      .filter((t) => {
        if (filterMode === "run" && !results[t.id]) return false
        if (filterMode === "wins" && results[t.id]?.compare.winner !== "sundog") return false
        if (!q) return true
        return (
          t.id.toLowerCase().includes(q) ||
          t.title.toLowerCase().includes(q) ||
          t.tag.toLowerCase().includes(q) ||
          t.prompt.toLowerCase().includes(q)
        )
      })
      .sort((a, b) => Number(Boolean(results[b.id])) - Number(Boolean(results[a.id])))

    const tableWrap = el("div", {
      "data-testid": "bench-table",
      class: "border border-[#cfd2c9] bg-[#ffffff] divide-y divide-[#cfd2c9]"
    })

    tableWrap.appendChild(
      el(
        "div",
        {
          class:
            "hidden lg:grid lg:grid-cols-[1fr_1.25fr_1.25fr_0.85fr] bg-[#f6f6f2] divide-x divide-[#cfd2c9] font-mono text-[11px] uppercase tracking-[0.06em] text-[#52585e] font-semibold"
        },
        el("div", { class: "px-3.5 py-2.5" }, "1. Prompt In"),
        el("div", { class: "px-3.5 py-2.5" }, "2. With Sundog"),
        el("div", { class: "px-3.5 py-2.5" }, "3. Raw Model"),
        el("div", { class: "px-3.5 py-2.5" }, "4. Compare")
      )
    )

    if (visibleTasks.length === 0) {
      tableWrap.appendChild(
        el("div", { class: "p-6 font-mono text-xs text-[#52585e]" }, suites.length === 0 ? "Loading benchmark table…" : "No rows match this filter.")
      )
    }

    for (const task of visibleTasks) {
      const res = results[task.id] ?? null
      const isRunning = runningIds.has(task.id)

      const runBtn = el(
        "button",
        {
          type: "button",
          "data-testid": `bench-run-${task.id}`,
          disabled: isRunning,
          class: isRunning
            ? "px-2.5 py-1 rounded font-mono text-[10.5px] bg-[#e2e4dd] text-[#52585e] cursor-not-allowed"
            : "px-2.5 py-1 rounded font-mono text-[10.5px] font-semibold bg-[#171a1c] text-[#f6f6f2] hover:bg-[#f38020] cursor-pointer transition"
        },
        isRunning ? "Running…" : res ? "Re-run live" : "Run live →"
      )
      runBtn.addEventListener("click", () => {
        if (activeSuite) runLiveRow(activeSuite.id, task)
      })

      const promptCell = el(
        "div",
        { class: "p-3.5 space-y-2 min-w-0 bg-[#faf9f6]" },
        el(
          "div",
          { class: "flex flex-wrap items-center gap-1.5" },
          el("span", { class: "font-mono text-xs font-semibold text-[#171a1c] break-all" }, task.id),
          el("span", { class: "font-mono text-[10px] px-1.5 py-0.5 rounded bg-[#efefe9] border border-[#d6d9d0] text-[#52585e]" }, task.tag)
        ),
        el("div", { class: "text-xs text-[#2c3136] leading-relaxed break-words" }, task.prompt.length > 220 ? `${task.prompt.slice(0, 220)}…` : task.prompt),
        task.prompt.length > 220
          ? el(
              "details",
              { class: "font-mono text-[10.5px] text-[#52585e]" },
              el("summary", { class: "cursor-pointer hover:text-[#171a1c]" }, "Full prompt"),
              el("pre", { class: "mt-1.5 p-2 rounded bg-[#ffffff] border border-[#dde0d8] whitespace-pre-wrap break-words text-[11px] max-h-[200px] overflow-y-auto chat-scroll" }, task.prompt)
            )
          : null,
        el("div", { class: "pt-1 flex flex-wrap items-center gap-2" }, runBtn)
      )

      const row = el(
        "div",
        {
          "data-testid": `bench-row-${task.id}`,
          class: "grid grid-cols-1 lg:grid-cols-[1fr_1.25fr_1.25fr_0.85fr] divide-y lg:divide-y-0 lg:divide-x divide-[#dde0d8]"
        },
        promptCell,
        el(
          "div",
          { class: "min-w-0" },
          el("div", { class: "lg:hidden px-3.5 pt-2.5 font-mono text-[10px] uppercase tracking-[0.06em] text-[#70777e]" }, "With Sundog"),
          renderArmCell(task.id, "sundog", res?.sundog ?? null)
        ),
        el(
          "div",
          { class: "min-w-0" },
          el("div", { class: "lg:hidden px-3.5 pt-2.5 font-mono text-[10px] uppercase tracking-[0.06em] text-[#70777e]" }, "Raw Model"),
          renderArmCell(task.id, "raw", res?.raw ?? null)
        ),
        el(
          "div",
          { class: "min-w-0 bg-[#faf9f6]/60" },
          el("div", { class: "lg:hidden px-3.5 pt-2.5 font-mono text-[10px] uppercase tracking-[0.06em] text-[#70777e]" }, "Compare"),
          renderCompareCell(res)
        )
      )
      tableWrap.appendChild(row)
    }

    main.appendChild(tableWrap)
  }

  render()

  Promise.all([
    fetch("/benchmark_prompts.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)),
    fetch("/bench_ab.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null))
  ])
    .then(([pData, abData]: [BenchPromptsPayload | null, BenchAbPayload | null]) => {
      const loaded: BenchPromptSuite[] = pData?.suites ? [...pData.suites] : []
      if (abData?.guard_tasks?.length) {
        loaded.push({
          id: "guard",
          label: "Safety Guard",
          count: abData.guard_tasks.length,
          tasks: abData.guard_tasks
        })
      }
      suites = loaded
      results = abData?.results ? { ...abData.results } : {}
      forgeExpected = abData?.forge_expected ?? {}
      render()
    })
    .catch((err) => {
      loadError = err instanceof Error ? err.message : String(err)
      render()
    })
}
