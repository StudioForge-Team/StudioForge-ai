import React from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import "./redesign.css";
import "./update-flow.css";
import "./popup-polish.css";
import "./motion.css";
import "./theme-premium.css";
import "./sponsor.css";
import "./theme-sponsor.css";
import { App } from "./App";

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
