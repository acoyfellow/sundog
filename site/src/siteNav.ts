export type NavKey = "home" | "chat" | "bench" | "lab" | "brand"

export const SITE_VERSION = "v0.96"
export const PAGE_WIDTH = "max-w-[1200px]"
export const HEADER_CLASS = "sticky top-0 z-20 bg-[#efefe9]/95 backdrop-blur-sm border-b border-[#cfd2c9]"
export const HEADER_INNER_CLASS = `${PAGE_WIDTH} mx-auto px-4 sm:px-8 py-3.5 flex items-center justify-between gap-4`
export const NAV_CLASS = "flex items-center gap-3 sm:gap-5 font-mono text-xs text-[#52585e] shrink-0"

export const NAV_LINKS: ReadonlyArray<{ key: NavKey; href: string; label: string }> = [
  { key: "home", href: "/", label: "Overview" },
  { key: "chat", href: "/chat", label: "Chat" },
  { key: "bench", href: "/bench", label: "Bench" },
  { key: "lab", href: "/lab", label: "Lab" }
]

export const EXTERNAL_LINKS: ReadonlyArray<{ href: string; label: string; icon: string; size: string }> = [
  { href: "https://github.com/acoyfellow/sundog", label: "GitHub", icon: "/brand/github.svg", size: "w-[17px] h-[17px]" },
  { href: "https://huggingface.co/acoyfellow/sundog", label: "Hugging Face", icon: "/brand/huggingface.svg", size: "w-[19px] h-[19px]" }
]

export function navLinkClass(key: NavKey, active: NavKey): string {
  return key === active ? "text-[#171a1c] font-semibold" : "hover:text-[#171a1c] transition"
}

function node(tag: string, attrs: Record<string, string>, ...children: Array<Node | string>): HTMLElement {
  const n = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v)
  for (const c of children) n.append(c)
  return n
}

export function buildBrandLink(): HTMLElement {
  return node(
    "a",
    { href: "/", class: "flex items-center gap-2 shrink-0 hover:opacity-85 transition" },
    node("img", { src: "/brand/sundog-mark-animated.svg", alt: "Sundog mark", class: "h-5 w-auto shrink-0" }),
    node("span", { class: "font-semibold tracking-[-0.01em] text-[15px] text-[#171a1c]" }, "SUNDOG"),
    node("span", { class: "hidden sm:inline font-mono text-[11px] text-[#52585e] pl-2.5 border-l border-[#cfd2c9]" }, SITE_VERSION)
  )
}

export function buildSiteNav(active: NavKey, extraClass = ""): HTMLElement {
  const nav = node("nav", { class: `${NAV_CLASS} ${extraClass}`.trim() })
  for (const link of NAV_LINKS) {
    nav.append(node("a", { href: link.href, class: navLinkClass(link.key, active) }, link.label))
  }
  for (const ext of EXTERNAL_LINKS) {
    nav.append(
      node(
        "a",
        {
          href: ext.href,
          target: "_blank",
          rel: "noreferrer",
          "aria-label": ext.label,
          title: ext.label,
          class: "p-0.5 opacity-80 hover:opacity-100 transition shrink-0"
        },
        node("img", { src: ext.icon, alt: ext.label, class: `${ext.size} block` })
      )
    )
  }
  return nav
}

export function buildSiteHeader(active: NavKey): HTMLElement {
  return node("header", { class: HEADER_CLASS }, node("div", { class: HEADER_INNER_CLASS }, buildBrandLink(), buildSiteNav(active)))
}
