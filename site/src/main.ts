import "./styles.css"
import { BrowserHost } from "@effect/ui/html"
import { Effect, Layer } from "effect"
import { mountChatPage } from "./ChatPage"
import { ShowcaseApp } from "./ShowcaseApp"

const root = document.getElementById("root")
if (root) {
  if (window.location.pathname === "/chat" || window.location.pathname.startsWith("/chat/")) {
    mountChatPage(root)
  } else {
    const Main = BrowserHost.mount(ShowcaseApp, {}, root)
    Layer.launch(Main).pipe(Effect.runFork)
  }
}
