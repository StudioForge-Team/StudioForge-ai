import React from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import "./redesign.css";
import "./update-flow.css";
import "./popup-polish.css";
import "./motion.css";
import "./theme-premium.css";
import "./sponsor.css";
import "./community.css";
import "./account.css";
import "./theme-sponsor.css";
import "./theme-leaderboard.css";
import "./theme-signature.css";
import "./theme-streak.css";
import "./streak.css";
import "./chat-mission.css";
import "./polish.css";
import { App } from "./App";

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
