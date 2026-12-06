import "./styles.css"

const root = document.getElementById("root")
if (root) {
  const path = window.location.pathname
  if (path === "/chat" || path.startsWith("/chat/")) {
    void import("./ChatPage").then(({ mountChatPage }) => mountChatPage(root))
  } else if (path === "/bench" || path.startsWith("/bench/")) {
    void import("./BenchPage").then(({ mountBenchPage }) => mountBenchPage(root))
  } else {
    void import("./ShowcaseApp").then(({ mountShowcaseApp }) => mountShowcaseApp(root))
  }
}
