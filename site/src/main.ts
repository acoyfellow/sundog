import "./styles.css"
import { BrowserHost } from "@effect/ui/html"
import { Effect, Layer } from "effect"
import { mountBenchPage } from "./BenchPage"
import { mountChatPage } from "./ChatPage"
import { ShowcaseApp } from "./ShowcaseApp"

const root = document.getElementById("root")
if (root) {
  const path = window.location.pathname
  if (path === "/chat" || path.startsWith("/chat/")) {
    mountChatPage(root)
  } else if (path === "/bench" || path.startsWith("/bench/")) {
    mountBenchPage(root)
  } else {
    const Main = BrowserHost.mount(ShowcaseApp, {}, root)
    Layer.launch(Main).pipe(Effect.runFork)
  }
}
