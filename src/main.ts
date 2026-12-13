import { createApp } from "vue";
import "@vscode/codicons/dist/codicon.css";
import "./styles/tokens.css";
import App from "./App.vue";

performance.mark("sidebench:boot-start");
createApp(App).mount("#app");
requestAnimationFrame(() => {
  performance.mark("sidebench:first-paint");
});
