import "./styles.css"
import { BrowserHost } from "@effect/ui/html"
import { Effect, Layer } from "effect"
import { ShowcaseApp } from "./ShowcaseApp"

const root = document.getElementById("root")
if (root) {
  const Main = BrowserHost.mount(ShowcaseApp, {}, root)
  Layer.launch(Main).pipe(Effect.runFork)
}
